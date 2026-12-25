import gzip
import logging
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from itertools import pairwise

import httpx
import pytest

from pipeline.polite_http import (
    BandwidthLimiter,
    PoliteClient,
    RetryLater,
    RobotsDisallowed,
    parse_retry_after,
)

UA = "artlog-bot/0.1 (+https://example.org)"


class FakeClock:
    def __init__(self):
        self.now = 1000.0
        self.sleeps: list[float] = []

    def __call__(self) -> float:
        return self.now

    def sleep(self, seconds: float) -> None:
        self.sleeps.append(seconds)
        self.now += seconds


def client(handler, *, clock=None, **kwargs) -> PoliteClient:
    clock = clock or FakeClock()
    return PoliteClient(
        user_agent=UA,
        transport=httpx.MockTransport(handler),
        clock=clock,
        sleep=clock.sleep,
        **kwargs,
    )


def robots_then(text: str, page):
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path == "/robots.txt":
            return httpx.Response(200, text=text)
        return page(request)

    return handler


def test_spaces_requests_to_one_host_by_the_configured_rate():
    calls = []
    clock = FakeClock()
    c = client(
        robots_then("User-agent: *\nAllow: /\n", lambda r: calls.append(r) or httpx.Response(200)),
        clock=clock,
        per_host_rps=2.0,
    )
    for path in ("/a", "/b", "/c"):
        c.get(f"https://museum.example{path}")
    # robots.txt plus three pages, each 0.5 s apart on the same host
    assert len(calls) == 3
    assert clock.sleeps == pytest.approx([0.5, 0.5, 0.5])


def test_form_posts_share_the_host_spacing_robots_and_session_cookie():
    calls = []
    clock = FakeClock()

    def page(request):
        calls.append(request)
        if request.method == "POST":
            return httpx.Response(302, headers={"Location": "/results"})
        return httpx.Response(200, headers={"Set-Cookie": "session=1"})

    c = client(
        robots_then("User-agent: *\nDisallow: /private\n", page), clock=clock, per_host_rps=2.0
    )
    c.get("https://museum.example/search")
    response = c.post("https://museum.example/search", data={"room": "Great Gallery"})
    assert response.status_code == 302 and response.headers["Location"] == "/results"
    assert calls[1].content == b"room=Great+Gallery"
    assert calls[1].headers["Cookie"] == "session=1"
    assert clock.sleeps == pytest.approx([0.5, 0.5])
    with pytest.raises(RobotsDisallowed):
        c.post("https://museum.example/private", data={})


def test_other_hosts_are_not_delayed():
    clock = FakeClock()
    c = client(robots_then("User-agent: *\nAllow: /\n", lambda r: httpx.Response(200)), clock=clock)
    c.get("https://a.example/x")
    c.get("https://b.example/x")
    assert clock.sleeps == pytest.approx([1.0, 1.0])


def test_robots_disallow_is_honoured_and_crawl_delay_widens_the_interval():
    clock = FakeClock()
    c = client(
        robots_then(
            "User-agent: artlog-bot\nDisallow: /private/\nCrawl-delay: 5\n",
            lambda r: httpx.Response(200),
        ),
        clock=clock,
    )
    with pytest.raises(RobotsDisallowed):
        c.get("https://museum.example/private/x")
    c.get("https://museum.example/public")
    c.get("https://museum.example/public2")
    assert clock.sleeps[-1] == pytest.approx(5.0)


def test_robots_server_error_disallows_everything_until_refetched():
    status = {"code": 503}
    clock = FakeClock()
    c = client(
        lambda r: httpx.Response(status["code"], text="User-agent: *\nAllow: /\n"),
        clock=clock,
        robots_ttl=60,
    )
    with pytest.raises(RobotsDisallowed):
        c.get("https://museum.example/x")
    status["code"] = 200
    with pytest.raises(RobotsDisallowed):
        c.get("https://museum.example/x")
    clock.now += 61
    assert c.get("https://museum.example/x").status_code == 200


def test_missing_robots_allows_and_html_or_forbidden_robots_disallow():
    def handler(request: httpx.Request) -> httpx.Response:
        if request.url.path != "/robots.txt":
            return httpx.Response(200)
        return {
            "missing.example": httpx.Response(404),
            "html.example": httpx.Response(200, text="<!DOCTYPE html><html>challenge</html>"),
            "blocked.example": httpx.Response(403, text="User-agent: *\nAllow: /\n"),
        }[request.url.host]

    c = client(handler)
    assert c.get("https://missing.example/x").status_code == 200
    with pytest.raises(RobotsDisallowed):
        c.get("https://html.example/x")
    with pytest.raises(RobotsDisallowed):
        c.get("https://blocked.example/x")


def test_retry_after_is_waited_out_then_the_request_is_retried():
    attempts = []

    def page(request: httpx.Request) -> httpx.Response:
        attempts.append(request)
        if len(attempts) == 1:
            return httpx.Response(429, headers={"Retry-After": "7"})
        return httpx.Response(200, text="ok")

    clock = FakeClock()
    c = client(robots_then("User-agent: *\nAllow: /\n", page), clock=clock)
    response = c.get("https://museum.example/x")
    assert response.text == "ok" and len(attempts) == 2
    assert 7.0 in clock.sleeps


def test_gives_up_after_max_retries_and_returns_the_last_response():
    clock = FakeClock()
    attempts = []

    def handler(request):
        attempts.append(clock())
        return httpx.Response(503)

    c = client(handler, clock=clock, robots=False, max_retries=2)
    assert c.get("https://museum.example/x").status_code == 503
    assert attempts == [1000, 1001, 1003]


@pytest.mark.parametrize(
    "error_type", [httpx.RemoteProtocolError, httpx.ConnectError, httpx.ReadTimeout]
)
def test_network_failures_retry_with_backoff_and_log_recovery(error_type, caplog):
    clock = FakeClock()
    attempts = []

    def handler(request):
        attempts.append(clock())
        if len(attempts) <= 5:
            raise error_type("server disconnected", request=request)
        return httpx.Response(200, text="recovered")

    caplog.set_level(logging.INFO)
    with client(handler, robots=False, clock=clock) as c:
        assert c.get("https://museum.example/x").text == "recovered"

    assert len(attempts) == 6
    for delay, expected in zip(clock.sleeps, [2, 4, 8, 16, 32], strict=True):
        assert expected * 0.8 <= delay <= expected * 1.2
    assert "retrying 5/5" in caplog.text
    assert "https://museum.example/x recovered after 5 network retries" in caplog.text


def test_persistent_disconnect_exhausts_five_retries_and_reports_the_error(caplog):
    attempts = []

    def handler(request):
        attempts.append(request)
        raise httpx.RemoteProtocolError("server disconnected", request=request)

    with (
        client(handler, robots=False) as c,
        pytest.raises(httpx.RemoteProtocolError, match="server disconnected"),
    ):
        c.get("https://museum.example/x")

    assert len(attempts) == 6
    assert "https://museum.example/x failed after 5 network retries" in caplog.text


def test_network_retries_still_observe_rate_limits_and_server_cooldowns():
    clock = FakeClock()
    attempts = []

    def handler(request):
        attempts.append(clock())
        if len(attempts) == 1:
            raise httpx.ReadError("connection reset", request=request)
        if len(attempts) == 2:
            return httpx.Response(429, headers={"Retry-After": "30"})
        return httpx.Response(200)

    with client(handler, robots=False, clock=clock, per_host_rps=0.1) as c:
        assert c.get("https://museum.example/x").status_code == 200

    assert attempts == pytest.approx([1000, 1010, 1040])


def test_local_protocol_errors_are_not_retried():
    attempts = []

    def handler(request):
        attempts.append(request)
        raise httpx.LocalProtocolError("invalid request", request=request)

    with client(handler, robots=False) as c, pytest.raises(httpx.LocalProtocolError):
        c.get("https://museum.example/x")

    assert len(attempts) == 1


def test_user_agent_is_sent():
    seen = []
    c = client(lambda r: seen.append(r.headers["User-Agent"]) or httpx.Response(200), robots=False)
    c.get("https://museum.example/x")
    assert seen == [UA]


def test_parse_retry_after_accepts_seconds_and_http_dates():
    assert parse_retry_after("12", 0.0) == 12.0
    assert parse_retry_after(None, 0.0) is None
    assert parse_retry_after("Thu, 01 Jan 1970 00:00:30 GMT", 10.0) == pytest.approx(20.0)
    assert parse_retry_after("garbage", 0.0) is None


@pytest.mark.parametrize(
    "start,target",
    [
        ("https://museum.example", "https://museum.example"),
        ("https://museum.example", "https://other.example"),
        ("http://museum.example", "https://museum.example"),
        ("https://museum.example", "http://museum.example"),
    ],
)
def test_redirects_obey_the_robots_of_the_destination_scheme_and_host(start, target):
    visited = []

    def handler(request):
        visited.append(str(request.url))
        if request.url.path == "/public":
            return httpx.Response(302, headers={"Location": f"{target}/private/x"})
        if visited[-1] == f"{target}/robots.txt":
            return httpx.Response(200, text="User-agent: *\nDisallow: /private/\n")
        return httpx.Response(404)

    with client(handler) as c, pytest.raises(RobotsDisallowed):
        c.get(f"{start}/public")
    assert f"{target}/robots.txt" in visited
    assert f"{target}/private/x" not in visited


def test_each_scheme_keeps_its_crawl_delay_after_both_policies_are_cached():
    clock = FakeClock()
    visited = []

    def handler(request):
        visited.append((str(request.url), clock()))
        delay = 5 if request.url.scheme == "http" else 10
        return httpx.Response(200, text=f"User-agent: *\nCrawl-delay: {delay}\n")

    with client(handler, clock=clock) as c:
        for scheme in ("http", "https", "http", "http", "https", "https"):
            c.get(f"{scheme}://museum.example/page")
    pages = [(url, at) for url, at in visited if url.endswith("/page")]
    assert pages == [
        ("http://museum.example/page", 1005.0),
        ("https://museum.example/page", 1020.0),
        ("http://museum.example/page", 1030.0),
        ("http://museum.example/page", 1035.0),
        ("https://museum.example/page", 1040.0),
        ("https://museum.example/page", 1050.0),
    ]


def test_redirect_hops_are_spaced_and_keep_response_history():
    clock = FakeClock()
    visited = []

    def handler(request):
        visited.append((request.url.path, clock()))
        if request.url.path == "/start":
            return httpx.Response(302, headers={"Location": "/painting"})
        return httpx.Response(200)

    with client(handler, clock=clock, robots=False) as c:
        response = c.get("https://museum.example/start")
    assert visited == [("/start", 1000.0), ("/painting", 1001.0)]
    assert response.url.path == "/painting"
    assert [r.status_code for r in response.history] == [302]


def test_redirect_loops_have_a_finite_limit():
    visited = []

    def handler(request):
        visited.append(request)
        return httpx.Response(302, headers={"Location": "/loop"})

    with client(handler, robots=False) as c, pytest.raises(httpx.TooManyRedirects):
        c.get("https://museum.example/loop")
    assert len(visited) <= 21


def test_robots_redirects_are_rate_limited_and_the_result_applies_to_the_original_host():
    clock = FakeClock()
    visited = []

    def handler(request):
        visited.append((request.url.path, clock()))
        if request.url.path == "/robots.txt":
            return httpx.Response(302, headers={"Location": "/policy.txt"})
        return httpx.Response(200, text="User-agent: *\nDisallow: /private/\n")

    with client(handler, clock=clock) as c, pytest.raises(RobotsDisallowed):
        c.get("https://museum.example/private/x")
    assert visited == [("/robots.txt", 1000.0), ("/policy.txt", 1001.0)]


@pytest.mark.parametrize("max_retries", [0, 3])
@pytest.mark.parametrize("status", [429, 503])
def test_long_retry_after_defers_the_host_without_blocking_other_hosts(max_retries, status):
    clock = FakeClock()
    seen = []

    def handler(request):
        seen.append((request.url.host, clock()))
        if len(seen) == 1:
            return httpx.Response(status, headers={"Retry-After": "3600"})
        return httpx.Response(200)

    with client(handler, clock=clock, robots=False, max_retries=max_retries) as c:
        with pytest.raises(RetryLater) as raised:
            c.get("https://museum.example/a")
        assert raised.value.retry_after == 3600
        assert raised.value.status_code == status
        assert clock.sleeps == []
        with pytest.raises(RetryLater) as deferred:
            c.get("https://museum.example/b")
        assert deferred.value.status_code == status
        assert c.get("https://other.example/x").status_code == 200
        clock.now += 3600
        assert c.get("https://museum.example/b").status_code == 200
    assert seen == [
        ("museum.example", 1000.0),
        ("other.example", 1000.0),
        ("museum.example", 4600.0),
    ]


def test_retry_after_on_the_last_attempt_still_delays_the_next_request():
    clock = FakeClock()
    seen = []

    def handler(request):
        seen.append(clock())
        if len(seen) == 1:
            return httpx.Response(503, headers={"Retry-After": "7"})
        return httpx.Response(200)

    with client(handler, clock=clock, robots=False, max_retries=0) as c:
        assert c.get("https://museum.example/a").status_code == 503
        assert c.get("https://museum.example/b").status_code == 200
    assert seen == [1000.0, 1007.0]


def test_new_and_refreshed_crawl_delay_applies_to_the_first_page():
    clock = FakeClock()
    seen = []
    delay = 30

    def handler(request):
        seen.append((request.url.path, clock()))
        return httpx.Response(200, text=f"User-agent: *\nCrawl-delay: {delay}\n")

    with client(handler, clock=clock, robots_ttl=60) as c:
        c.get("https://museum.example/a")
        clock.now += 61
        delay = 45
        c.get("https://museum.example/b")
    assert seen == [
        ("/robots.txt", 1000.0),
        ("/a", 1030.0),
        ("/robots.txt", 1091.0),
        ("/b", 1136.0),
    ]


def test_threads_sharing_a_client_keep_the_host_spacing():
    sent: list[float] = []
    lock = threading.Lock()

    def handler(request: httpx.Request) -> httpx.Response:
        with lock:
            sent.append(time.monotonic())
        return httpx.Response(200)

    period = 0.02
    c = PoliteClient(
        user_agent=UA,
        per_host_rps=1 / period,
        robots=False,
        transport=httpx.MockTransport(handler),
    )
    with ThreadPoolExecutor(2) as pool:
        list(pool.map(lambda i: c.get(f"https://museum.example/{i}"), range(10)))
    times = sorted(sent)
    assert len(times) == 10
    # Reservations keep concurrent threads on the shared schedule.
    # Sleep overshoot on one thread can shave a few ms off a gap.
    assert times[-1] - times[0] >= 9 * period
    assert min(b - a for a, b in pairwise(times)) >= period / 2


@pytest.mark.parametrize("retry_after", [10, 180])
def test_waiting_worker_observes_a_new_host_cooldown(retry_after):
    clock = FakeClock()
    first_started = threading.Event()
    second_sleeping = threading.Event()
    first_finished = threading.Event()
    sent = []

    def sleep(seconds):
        second_sleeping.set()
        assert first_finished.wait(5)
        clock.sleep(seconds)

    def handler(request):
        sent.append((request.url.path, clock()))
        if request.url.path == "/first":
            first_started.set()
            assert second_sleeping.wait(5)
            return httpx.Response(429, headers={"Retry-After": str(retry_after)})
        return httpx.Response(200)

    with PoliteClient(
        user_agent=UA,
        robots=False,
        per_host_rps=4,
        max_retries=0,
        clock=clock,
        sleep=sleep,
        transport=httpx.MockTransport(handler),
    ) as c:

        def first():
            try:
                c.get("https://museum.example/first")
            except RetryLater:
                pass
            finally:
                first_finished.set()

        with ThreadPoolExecutor(2) as pool:
            a = pool.submit(first)
            assert first_started.wait(5)
            b = pool.submit(c.get, "https://museum.example/second")
            a.result(timeout=5)
            if retry_after > c.max_retry_after:
                with pytest.raises(RetryLater):
                    b.result(timeout=5)
            else:
                assert b.result(timeout=5).status_code == 200

    if retry_after <= c.max_retry_after:
        assert sent == [("/first", 1000.0), ("/second", 1000.0 + retry_after)]
    else:
        assert sent == [("/first", 1000.0)]


def test_cooldown_is_published_before_reading_the_error_body():
    reading = threading.Event()
    release = threading.Event()
    requests = []

    class Body(httpx.SyncByteStream):
        def __iter__(self):
            reading.set()
            assert release.wait(5)
            yield b"busy"

    def handler(request):
        requests.append(request.url.path)
        return httpx.Response(429, headers={"Retry-After": "180"}, stream=Body())

    with client(handler, robots=False, max_retries=0) as c, ThreadPoolExecutor(1) as pool:
        first = pool.submit(c.get, "https://media.example/first")
        assert reading.wait(5)
        try:
            with pytest.raises(RetryLater):
                c.get("https://media.example/second")
        finally:
            release.set()
        with pytest.raises(RetryLater):
            first.result(timeout=5)

    assert requests == ["/first"]


def test_bandwidth_budget_is_shared_by_simultaneous_response_streams():
    chunk = b"x" * (64 * 1024)
    budget = 200000
    window = 0.05
    started = threading.Barrier(2)
    received = []
    closed = []
    lock = threading.Lock()

    class Body(httpx.SyncByteStream):
        def __iter__(self):
            started.wait(timeout=5)
            for _ in range(4):
                with lock:
                    received.append((time.monotonic(), len(chunk)))
                yield chunk

        def close(self):
            closed.append(True)

    limiter = BandwidthLimiter(budget * 8 / 1e6 / window, window=window)
    with (
        PoliteClient(
            user_agent=UA,
            robots=False,
            per_host_rps=10000,
            transport=httpx.MockTransport(lambda r: httpx.Response(200, stream=Body())),
        ) as c,
        ThreadPoolExecutor(2) as pool,
    ):
        responses = list(
            pool.map(
                lambda i: c.get(f"https://media.example/{i}", limiter=limiter),
                range(2),
            )
        )

    assert [response.content for response in responses] == [chunk * 4, chunk * 4]
    assert len(closed) == 2
    for now, _ in received:
        assert sum(size for at, size in received if now - window < at <= now) <= budget


def test_stream_budget_counts_redirects_retries_and_compressed_bytes():
    clock = FakeClock()
    chunk = b"x" * (64 * 1024)
    received = []
    closed = []
    replies = iter(
        [
            (302, {"Location": "/image"}, chunk),
            (503, {"Retry-After": "0"}, chunk),
            (200, {"Content-Encoding": "gzip"}, gzip.compress(b"painting" * 10000)),
        ]
    )

    class Body(httpx.SyncByteStream):
        def __init__(self, data):
            self.data = data

        def __iter__(self):
            received.append((clock(), len(self.data)))
            yield self.data

        def close(self):
            closed.append(True)

    def handler(request):
        status, headers, data = next(replies)
        return httpx.Response(status, headers=headers, stream=Body(data))

    budget = 100000
    limiter = BandwidthLimiter(budget * 8 / 1e6 / 10, clock=clock, sleep=clock.sleep)
    with client(handler, clock=clock, robots=False) as c:
        response = c.get("https://media.example/start", limiter=limiter)

    assert response.content == b"painting" * 10000
    assert response.url.path == "/image"
    assert [r.status_code for r in response.history] == [302]
    assert len(closed) == 3
    for now, _ in received:
        assert sum(size for at, size in received if now - 10 < at <= now) <= budget


@pytest.mark.parametrize("buffered", [True, False])
@pytest.mark.parametrize("title", ["Painting – study".encode(), b"Peinture \xe9tude"])
def test_bandwidth_limited_responses_preserve_non_ascii_and_repeated_headers(buffered, title):
    headers = [
        (b"content-disposition", title),
        (b"set-cookie", b"first=1"),
        (b"set-cookie", b"second=2"),
    ]

    def handler(request):
        body = {"content": b"painting"} if buffered else {"stream": httpx.ByteStream(b"painting")}
        return httpx.Response(200, headers=headers, **body)

    clock = FakeClock()
    limiter = BandwidthLimiter(0.08, clock=clock, sleep=clock.sleep)
    with client(handler, clock=clock, robots=False) as c:
        response = c.get("https://media.example/painting", limiter=limiter)

    assert response.content == b"painting"
    assert (b"content-disposition", title) in response.headers.raw
    assert response.headers.get_list("set-cookie") == ["first=1", "second=2"]


def test_stream_failure_releases_its_reservation_and_closes_the_response():
    clock = FakeClock()
    closed = []
    calls = 0

    class BrokenBody(httpx.SyncByteStream):
        def __iter__(self):
            raise httpx.ReadError("connection reset")
            yield b""  # pragma: no cover

        def close(self):
            closed.append(True)

    def handler(request):
        nonlocal calls
        calls += 1
        if calls == 1:
            return httpx.Response(200, stream=BrokenBody())
        return httpx.Response(200, stream=httpx.ByteStream(b"ok"))

    limiter = BandwidthLimiter(0.08, clock=clock, sleep=clock.sleep)
    with client(handler, clock=clock, robots=False) as c:
        assert c.get("https://media.example/broken", limiter=limiter).content == b"ok"
        assert calls == 2
        assert closed == [True]


@pytest.mark.parametrize("mbps,window", [(0, 10), (-1, 10), (1, 0), (0.01, 1)])
def test_bandwidth_budget_must_allow_a_positive_read(mbps, window):
    with pytest.raises(ValueError):
        BandwidthLimiter(mbps, window=window)
