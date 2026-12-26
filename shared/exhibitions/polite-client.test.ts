import { claimHostSlot, politeClient, politeFailureDiagnostics, PoliteResponseTooLargeError } from "./polite-client";

describe("host request slots", () => {
  it("claims a free slot that holds the host for a second, or for its longer crawl delay", () => {
    expect(claimHostSlot(undefined, 5_000, 0)).toEqual({ nextAt: 6_000 });
    expect(claimHostSlot(4_000, 5_000, 2_000)).toEqual({ nextAt: 7_000 });
  });

  it("refuses a busy slot with the wait left instead of reserving a later one", () => {
    expect(claimHostSlot(6_000, 5_000, 1_000)).toEqual({ retryAfter: 1_000 });
  });

  it("asks a shared host table again after each wait before fetching", async () => {
    const answers = [1_500, 700, 0];
    const waits: number[] = [];
    const fetched: string[] = [];
    const { follow } = politeClient({
      userAgent: "artlog-bot/test",
      sleep: async (ms) => {
        waits.push(ms);
      },
      reserveHost: async () => answers.shift() ?? 0,
      fetchImpl: async (url) => {
        fetched.push(url);
        return new Response("", { status: 404 });
      },
    });

    await follow(new URL("https://museum.example/exhibitions"), "text/html", 1024, () => true);

    expect(waits).toEqual([1_500, 700]);
    expect(fetched).toEqual(["https://museum.example/robots.txt", "https://museum.example/exhibitions"]);
  });
});

it("obeys the first rules of a robots.txt far longer than crawlers need to read", async () => {
  const rules = `User-agent: *\nDisallow: /private\n${"# padding\n".repeat(100_000)}Disallow: /show\n`;
  const { follow } = politeClient({
    userAgent: "artlog-bot/test",
    sleep: async () => {},
    reserveHost: async () => 0,
    fetchImpl: async (url) => new Response(url.endsWith("/robots.txt") ? rules : "page"),
  });
  const read = (path: string) => follow(new URL(path, "https://museum.example"), "text/html", 1024, () => true);

  expect(await read("/private")).toEqual({ reason: "robots" });
  expect(await read("/show")).toHaveProperty("response");
});

it("ignores the rule a long robots.txt is cut off in, since its start would forbid more", async () => {
  const start = "User-agent: *\nDisallow: /members\n";
  const cut = "\nDisallow: /";
  const rules = `${start}${"#".repeat(500 * 1024 - start.length - cut.length)}${cut}private\n`;
  const { follow } = politeClient({
    userAgent: "artlog-bot/test",
    sleep: async () => {},
    reserveHost: async () => 0,
    fetchImpl: async (url) => new Response(url.endsWith("/robots.txt") ? rules : "page"),
  });
  const read = (path: string) => follow(new URL(path, "https://museum.example"), "text/html", 1024, () => true);

  expect(await read("/members")).toEqual({ reason: "robots" });
  expect(await read("/show")).toHaveProperty("response");
});

describe("requests that take too long", () => {
  /** Answers after an hour, unless the request is given up first. */
  const late = (signal: AbortSignal) =>
    new Promise<Response>((resolve, reject) => {
      setTimeout(() => resolve(new Response("page")), 3_600_000);
      signal.addEventListener("abort", () => reject(signal.reason));
    });
  /** Answers at once with a body that sends a byte every `everyMs` and never ends. */
  const unending = (signal: AbortSignal, everyMs: number) =>
    new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(new Uint8Array(1));
          const timer = setInterval(() => controller.enqueue(new Uint8Array(1)), everyMs);
          signal.addEventListener("abort", () => {
            clearInterval(timer);
            controller.error(signal.reason);
          });
        },
      }),
    );
  const slowSites: [string, (signal: AbortSignal) => Response | Promise<Response>][] = [
    ["answers too late", late],
    ["stops halfway", (signal) => unending(signal, 3_600_000)],
    ["trickles", (signal) => unending(signal, 500)],
  ];

  beforeEach(() => jest.useFakeTimers({ doNotFake: ["queueMicrotask", "nextTick", "setImmediate"] }));
  afterEach(() => {
    jest.useRealTimers();
    jest.restoreAllMocks();
  });

  // Convex's runtime ends the whole action when a request is aborted a second time, which Node ignores.
  it.each(slowSites)("gives up once on a page that %s", async (_, answer) => {
    const abort = jest.spyOn(AbortController.prototype, "abort");
    const { follow } = politeClient({
      userAgent: "artlog-bot/test",
      reserveHost: async () => 0,
      fetchImpl: async (url, { signal }) =>
        url.endsWith("/robots.txt") ? new Response("", { status: 404 }) : answer(signal!),
    });

    const read = follow(new URL("https://museum.example/show"), "text/html", 1024, () => true).catch(
      (error: unknown) => error,
    );
    await jest.advanceTimersByTimeAsync(15_000);

    const error = await read;
    expect(error).toMatchObject({ name: "AbortError" });
    expect(politeFailureDiagnostics(error)).toEqual({
      transportStage: _ === "answers too late" ? "headers" : "body",
      timedOut: true,
    });
    expect(abort.mock.contexts).toHaveLength(new Set(abort.mock.contexts).size);
  });

  it.each(slowSites)("treats a robots.txt that %s as unreadable", async (_, answer) => {
    const abort = jest.spyOn(AbortController.prototype, "abort");
    const { follow } = politeClient({
      userAgent: "artlog-bot/test",
      reserveHost: async () => 0,
      fetchImpl: async (_url, { signal }) => answer(signal!),
    });

    const read = follow(new URL("https://museum.example/show"), "text/html", 1024, () => true);
    await jest.advanceTimersByTimeAsync(15_000);

    expect(await read).toEqual({ reason: "robots_unavailable" });
    expect(abort.mock.contexts).toHaveLength(1);
  });
});

describe("response bodies", () => {
  /** A site whose every page is `chunks` chunks of 100 bytes with no declared length, counting those it sent. */
  function streamed(chunks: number) {
    let sent = 0;
    const { follow } = politeClient({
      userAgent: "artlog-bot/test",
      sleep: async () => {},
      reserveHost: async () => 0,
      fetchImpl: async (url) => {
        if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
        const body = new ReadableStream<Uint8Array>({
          pull(controller) {
            if (sent === chunks) return controller.close();
            sent += 1;
            controller.enqueue(new Uint8Array(100).fill(sent));
          },
        });
        return new Response(body);
      },
    });
    const read = (maxBytes: number, keepBytes?: number) =>
      follow(new URL("https://museum.example/show"), "text/html", maxBytes, () => true, keepBytes);
    return { read, sent: () => sent };
  }

  it("stops reading a body that declares no length once it is too large", async () => {
    const { read, sent } = streamed(1000);

    await expect(read(250)).rejects.toThrow(PoliteResponseTooLargeError);
    expect(sent()).toBeLessThan(10);
  });

  it("returns the whole body, or only its first bytes when asked", async () => {
    expect(await streamed(3).read(300)).toMatchObject({
      response: { body: new Uint8Array(300).map((_, index) => 1 + Math.floor(index / 100)) },
    });
    expect(await streamed(3).read(300, 150)).toMatchObject({
      response: { body: new Uint8Array(150).map((_, index) => 1 + Math.floor(index / 100)) },
    });
    await expect(streamed(4).read(300, 150)).rejects.toThrow(PoliteResponseTooLargeError);
  });
});

it("preserves thrown values without reading or adding properties, and distinguishes cleanup from timeout", async () => {
  const hidden = Object.freeze(
    Object.defineProperty(new TypeError("private_error"), "cause", {
      get() {
        throw new Error("must not read cause");
      },
    }),
  );
  const opaque = new Proxy(
    {},
    {
      get() {
        throw new Error("must not inspect thrown object");
      },
    },
  );
  for (const error of [hidden, opaque, "private_string", null, undefined, 7]) {
    const { follow } = politeClient({
      userAgent: "artlog-bot/test",
      reserveHost: async () => 0,
      fetchImpl: async (url) => {
        if (url.endsWith("/robots.txt")) return new Response("", { status: 404 });
        throw error;
      },
    });
    const before = Object.getOwnPropertyDescriptors(hidden);
    await expect(follow(new URL("https://museum.example/show"), "text/html", 1024, () => true)).rejects.toBe(error);
    expect(politeFailureDiagnostics(error)).toEqual(
      error === hidden || error === opaque ? { transportStage: "headers", timedOut: false } : undefined,
    );
    expect(Object.getOwnPropertyDescriptors(hidden)).toEqual(before);
  }
});
