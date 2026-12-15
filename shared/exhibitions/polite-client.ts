import robotsParser from "robots-parser";

type Robot = ReturnType<typeof robotsParser>;
export type Fetch = (url: string, init: RequestInit) => Promise<Response>;
export type Fetched = { status: number; headers: Headers; body: Uint8Array };
export type Followed =
  | { url: URL; response: Fetched }
  | { reason: "robots" | "robots_unavailable" | "redirect_elsewhere" | "too_many_redirects" };

export class PoliteResponseTooLargeError extends Error {
  constructor() {
    super("Response too large");
  }
}

const ROBOT = "artlog-bot";
const HOST_GAP_MS = 1000;
const TIMEOUT_MS = 15_000;
const MAX_ROBOTS_BYTES = 3 * 1024 * 1024;
const MAX_REDIRECTS = 3;

/**
 * Claims a host's request slot at `now`, or says how long until the current slot frees. A busy host never hands out a
 * future slot, so a reader that stops waiting leaves no reservation behind.
 */
export function claimHostSlot(
  nextAt: number | undefined,
  now: number,
  gapMs: number,
): { nextAt: number } | { retryAfter: number } {
  const retryAfter = (nextAt ?? 0) - now;
  return retryAfter > 0 ? { retryAfter } : { nextAt: now + Math.max(HOST_GAP_MS, gapMs) };
}

/**
 * Fetches as artlog-bot under RFC 9309: a robots.txt that is missing (4xx) or served as an HTML page has no rules; one
 * that cannot be read (429, 5xx, network) blocks the site. Requests to a host are at least a second apart, longer when
 * its robots.txt asks; sites asking for more than `maxCrawlDelayS` between requests are skipped rather than waited on.
 */
export function politeClient({
  userAgent,
  fetchImpl = fetch,
  sleep = (ms: number) => new Promise<void>((done) => setTimeout(done, ms)),
  now = () => Date.now(),
  maxCrawlDelayS = 120,
  reserveHost,
}: {
  userAgent: string;
  fetchImpl?: Fetch;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  maxCrawlDelayS?: number;
  /** Claims a host slot shared across clients through `claimHostSlot`, resolving to 0 or the wait before retrying. */
  reserveHost?: (host: string, gapMs: number) => Promise<number>;
}) {
  const robots = new Map<string, Promise<Robot | undefined>>();
  const slots = new Map<string, number>();
  const reserve =
    reserveHost
    ?? (async (host: string, gapMs: number) => {
      const slot = claimHostSlot(slots.get(host), now(), gapMs);
      if ("retryAfter" in slot) return slot.retryAfter;
      slots.set(host, slot.nextAt);
      return 0;
    });

  async function get(url: URL, accept: string, maxBytes: number, gapMs = HOST_GAP_MS): Promise<Fetched> {
    for (;;) {
      const retryAfter = await reserve(url.host, gapMs);
      if (retryAfter <= 0) break;
      await sleep(retryAfter);
    }
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), TIMEOUT_MS);
    try {
      const response = await fetchImpl(url.href, {
        redirect: "manual",
        headers: { "User-Agent": userAgent, Accept: accept },
        signal: controller.signal,
      });
      const declared = Number(response.headers.get("content-length"));
      if (declared > maxBytes) throw new PoliteResponseTooLargeError();
      const body = new Uint8Array(await response.arrayBuffer());
      if (body.byteLength > maxBytes) throw new PoliteResponseTooLargeError();
      return { status: response.status, headers: response.headers, body };
    } finally {
      clearTimeout(timer);
    }
  }

  async function readRobots(origin: URL): Promise<Robot | undefined> {
    const url = new URL("/robots.txt", origin);
    try {
      let current = url;
      let response = await get(url, "text/plain", MAX_ROBOTS_BYTES);
      for (let hop = 0; hop < MAX_REDIRECTS && response.status >= 300 && response.status < 400; hop++) {
        const location = response.headers.get("location");
        if (!location) break;
        current = new URL(location, current);
        response = await get(current, "text/plain", MAX_ROBOTS_BYTES);
      }
      if (response.status >= 200 && response.status < 300) {
        const html = response.headers.get("content-type")?.includes("text/html");
        return robotsParser(url.href, html ? "" : new TextDecoder().decode(response.body));
      }
      if (response.status >= 400 && response.status < 500 && response.status !== 429) return robotsParser(url.href, "");
    } catch {
      // RFC 9309 treats an unreadable policy as disallowing the whole origin. It stays cached for the rest of this
      // client rather than being asked again of a failing server; a later client reads it again.
    }
    return undefined;
  }

  /** The pause a host asks for, or why artlog-bot cannot fetch `url` on this attempt. */
  async function permission(url: URL): Promise<number | "robots" | "robots_unavailable"> {
    if (!robots.has(url.origin)) robots.set(url.origin, readRobots(url));
    const rules = await robots.get(url.origin)!;
    if (!rules) return "robots_unavailable";
    if (rules.isAllowed(url.href, ROBOT) === false) return "robots";
    const delay = rules.getCrawlDelay(ROBOT) ?? 0;
    return delay > maxCrawlDelayS ? "robots" : Math.max(HOST_GAP_MS, delay * 1000);
  }

  /** Follows redirects that `keep` accepts, checking robots.txt before every hop. */
  async function follow(start: URL, accept: string, maxBytes: number, keep: (url: URL) => boolean): Promise<Followed> {
    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const gapMs = await permission(url);
      if (typeof gapMs !== "number") return { reason: gapMs };
      const response = await get(url, accept, maxBytes, gapMs);
      if (response.status < 300 || response.status >= 400) return { url, response };
      const location = response.headers.get("location");
      const next = location ? new URL(location, url) : undefined;
      if (!next || next.protocol !== "https:" || !keep(next)) return { reason: "redirect_elsewhere" };
      url = next;
    }
    return { reason: "too_many_redirects" };
  }

  return { follow };
}

const site = (url: URL) => url.hostname.toLowerCase().replace(/^www\./, "");

export const sameSite = (url: URL, home: URL) => site(url) === site(home) || site(url).endsWith(`.${site(home)}`);
