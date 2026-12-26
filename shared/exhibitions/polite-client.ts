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

type FailureDiagnostics = { transportStage: "headers" | "body"; timedOut: boolean };
// Keep telemetry off the thrown value, including frozen errors and errors with private getters.
const failures = new WeakMap<object, FailureDiagnostics>();
const isObject = (value: unknown): value is object =>
  (typeof value === "object" && value !== null) || typeof value === "function";

export function politeFailureDiagnostics(error: unknown): FailureDiagnostics | undefined {
  const diagnostics = isObject(error) ? failures.get(error) : undefined;
  return diagnostics && { ...diagnostics };
}

const ROBOT = "artlog-bot";
const HOST_GAP_MS = 1000;
const TIMEOUT_MS = 15_000;
const MAX_ROBOTS_BYTES = 3 * 1024 * 1024;
// RFC 9309 has crawlers read at least the first 500 KiB of rules; parsed rules take several times their size in memory.
const ROBOTS_RULES_BYTES = 500 * 1024;
const MAX_REDIRECTS = 3;

/**
 * Reads the body chunk by chunk, since one that declares no length could otherwise fill the reader's memory. Fails past
 * `maxBytes`, and returns only the first `keepBytes`.
 */
async function readBody(response: Response, maxBytes: number, keepBytes: number): Promise<Uint8Array> {
  const reader = response.body?.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  let kept = 0;
  if (Number(response.headers.get("content-length")) > maxBytes) throw new PoliteResponseTooLargeError();
  for (let read = await reader?.read(); read && !read.done; read = await reader?.read()) {
    size += read.value.byteLength;
    if (size > maxBytes) throw new PoliteResponseTooLargeError();
    if (kept === keepBytes) continue;
    const chunk = read.value.subarray(0, keepBytes - kept);
    chunks.push(chunk);
    kept += chunk.byteLength;
  }
  const body = new Uint8Array(kept);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return body;
}

/** The rules of a robots.txt, without the one its first `ROBOTS_RULES_BYTES` cut short: its start would forbid more. */
function wholeRules(body: Uint8Array): string {
  const rules = new TextDecoder().decode(body);
  if (body.byteLength < ROBOTS_RULES_BYTES) return rules;
  return rules.slice(0, Math.max(rules.lastIndexOf("\n"), rules.lastIndexOf("\r")) + 1);
}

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
  maxCrawlDelayS = 120,
  reserveHost,
}: {
  userAgent: string;
  fetchImpl?: Fetch;
  sleep?: (ms: number) => Promise<void>;
  maxCrawlDelayS?: number;
  /** Claims a host slot shared across clients through `claimHostSlot`, resolving to 0 or the wait before retrying. */
  reserveHost: (host: string, gapMs: number) => Promise<number>;
}) {
  const robots = new Map<string, Promise<Robot | undefined>>();

  async function get(
    url: URL,
    accept: string,
    maxBytes: number,
    gapMs = HOST_GAP_MS,
    keepBytes = maxBytes,
  ): Promise<Fetched> {
    for (;;) {
      const retryAfter = await reserveHost(url.host, gapMs);
      if (retryAfter <= 0) break;
      await sleep(retryAfter);
    }
    const controller = new AbortController();
    let timedOut = false;
    let transportStage: "headers" | "body" = "headers";
    const timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
    }, TIMEOUT_MS);
    try {
      const response = await fetchImpl(url.href, {
        redirect: "manual",
        headers: { "User-Agent": userAgent, Accept: accept },
        signal: controller.signal,
      });
      transportStage = "body";
      const body = await readBody(response, maxBytes, keepBytes);
      return { status: response.status, headers: response.headers, body };
    } catch (error) {
      if (isObject(error)) failures.set(error, { transportStage, timedOut });
      // Ends the download of a body left unread. A timeout has already done so, and a second abort makes Convex's runtime
      // stop the whole action.
      if (!controller.signal.aborted) controller.abort();
      throw error;
    } finally {
      clearTimeout(timer);
    }
  }

  async function readRobots(origin: URL): Promise<Robot | undefined> {
    const url = new URL("/robots.txt", origin);
    try {
      let current = url;
      let response = await get(url, "text/plain", MAX_ROBOTS_BYTES, HOST_GAP_MS, ROBOTS_RULES_BYTES);
      for (let hop = 0; hop < MAX_REDIRECTS && response.status >= 300 && response.status < 400; hop++) {
        const location = response.headers.get("location");
        if (!location) break;
        current = new URL(location, current);
        response = await get(current, "text/plain", MAX_ROBOTS_BYTES, HOST_GAP_MS, ROBOTS_RULES_BYTES);
      }
      if (response.status >= 200 && response.status < 300) {
        const html = response.headers.get("content-type")?.includes("text/html");
        return robotsParser(url.href, html ? "" : wholeRules(response.body));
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

  /**
   * Follows redirects that `keep` accepts, checking robots.txt before every hop. The response's body is its first
   * `keepBytes`, however much of the `maxBytes` it may have it uses.
   */
  async function follow(
    start: URL,
    accept: string,
    maxBytes: number,
    keep: (url: URL) => boolean,
    keepBytes?: number,
  ): Promise<Followed> {
    let url = start;
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      const gapMs = await permission(url);
      if (typeof gapMs !== "number") return { reason: gapMs };
      const response = await get(url, accept, maxBytes, gapMs, keepBytes);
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
