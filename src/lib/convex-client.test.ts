import type { ConvexReactClient } from "convex/react";
import { makeFunctionReference } from "convex/server";

const mockReportError = jest.fn();
jest.mock("./observability", () => ({
  addBreadcrumb: jest.fn(),
  reportError: (...args: unknown[]) => mockReportError(...args),
}));
jest.mock("expo-network", () => ({
  addNetworkStateListener: () => ({ remove: () => {} }),
  getNetworkStateAsync: async () => ({ isConnected: true, isInternetReachable: true }),
}));

const wallClock = 1_791_012_926_000;
// React Native's performance.now() on an iPhone that has been awake for about 24 days since boot.
const bootUptime = 2_111_794_942;
const zeroTimestamp = "AAAAAAAAAAA=";
const roundTrip = 100;
const originalWebSocket = globalThis.WebSocket;
let convex: ConvexReactClient | undefined;
let phoneClockAhead: number;
let sockets: number;
let sent: { type: string; value?: string }[];

const serverNow = () => Date.now() - phoneClockAhead;

type Version = { querySet: number; identity: number; ts: string };

// Answers like the Convex sync worker: the clock skew is the Connect stamp minus the server's clock, and a token past
// its expiry on that clock is rejected.
class FakeSyncSocket {
  onopen?: () => void;
  onmessage?: (event: { data: string }) => void;
  onclose?: (event: { code: number; reason: string }) => void;
  private version: Version = { querySet: 0, identity: 0, ts: zeroTimestamp };
  private clockSkew?: number;
  private ping?: ReturnType<typeof setInterval>;

  constructor() {
    sockets++;
    // TCP, TLS and the WebSocket upgrade.
    setTimeout(() => {
      this.onopen?.();
      this.ping = setInterval(() => this.reply({ type: "Ping" }), 30_000);
    }, 3 * roundTrip);
  }

  addEventListener() {
    // This server fixture exercises Convex's protocol handlers, not diagnostic listeners.
  }

  send(data: string) {
    const message = JSON.parse(data) as {
      type: string;
      clientTs: number;
      baseVersion: number;
      newVersion: number;
      value?: string;
    };
    sent.push({ type: message.type, value: message.value });
    if (message.type === "Connect") this.clockSkew = message.clientTs - serverNow();
    if (message.type === "Authenticate") {
      const { baseVersion } = message;
      if (accepted(message.value)) this.transition({ identity: baseVersion + 1 });
      else this.reply({ type: "AuthError", error: "Token expired", baseVersion, authUpdateAttempted: true });
    }
    if (message.type === "ModifyQuerySet") this.transition({ querySet: message.newVersion });
  }

  close() {
    clearInterval(this.ping);
    this.onclose?.({ code: 1000, reason: "" });
  }

  private transition(change: Partial<Version>) {
    const startVersion = this.version;
    this.version = { ...startVersion, ...change };
    this.reply({
      type: "Transition",
      startVersion,
      endVersion: this.version,
      modifications: [],
      clientClockSkew: this.clockSkew,
    });
  }

  private reply(message: object) {
    setTimeout(() => this.onmessage?.({ data: JSON.stringify(message) }), roundTrip);
  }
}

function jwt(issuedAt: number, lifetimeSeconds: number): string {
  const encode = (value: object) => Buffer.from(JSON.stringify(value)).toString("base64url");
  return `${encode({ alg: "RS256" })}.${encode({ iat: issuedAt, exp: issuedAt + lifetimeSeconds })}.signature`;
}

function accepted(token: string | undefined): boolean {
  const payload = token?.split(".")[1];
  if (!payload) return false;
  const { exp } = JSON.parse(Buffer.from(payload, "base64url").toString()) as { exp: number };
  return exp * 1_000 > serverNow();
}

const token = (issuedAt: number) => jwt(Math.floor(issuedAt / 1_000), 3_600);
const expired = token(wallClock - 2 * 3_600_000);
const authenticated = () => sent.filter(({ type }) => type === "Authenticate").map(({ value }) => value);

type FetchToken = (args: { forceRefreshToken: boolean }) => Promise<string | null>;

// Signs in with a saved token on a socket that is already open, as the app does at launch.
async function launch(saved: string, refresh?: () => Promise<string | null>) {
  convex!.connectionState();
  await jest.advanceTimersByTimeAsync(4 * roundTrip);
  const fresh = token(serverNow());
  const started = Date.now();
  let confirmedAfter: number | undefined;
  const fetchToken = jest.fn<ReturnType<FetchToken>, Parameters<FetchToken>>(async ({ forceRefreshToken }) =>
    forceRefreshToken ? (refresh ? refresh() : fresh) : saved,
  );
  const onChange = jest.fn((isAuthenticated: boolean) => {
    if (isAuthenticated) confirmedAfter ??= (Date.now() - started) / roundTrip;
  });
  convex!.setAuth(fetchToken, onChange);
  await jest.advanceTimersByTimeAsync(10 * roundTrip);
  const refreshes = () => fetchToken.mock.calls.filter(([{ forceRefreshToken }]) => forceRefreshToken).length;
  return { fresh, onChange, refreshes, roundTrips: confirmedAfter };
}

beforeEach(() => {
  phoneClockAhead = 0;
  sockets = 0;
  sent = [];
  mockReportError.mockReset();
  jest.useFakeTimers({ now: wallClock, doNotFake: ["performance"] });
  jest.spyOn(performance, "now").mockImplementation(() => bootUptime + Date.now() - wallClock);
  globalThis.WebSocket = FakeSyncSocket as unknown as typeof WebSocket;
  jest.isolateModules(() => {
    convex = jest.requireActual<typeof import("./convex-client")>("./convex-client").convex;
  });
});

afterEach(async () => {
  await convex?.close();
  convex = undefined;
  globalThis.WebSocket = originalWebSocket;
  jest.useRealTimers();
  jest.restoreAllMocks();
});

it("keeps a confirmed cached token at launch and refreshes it before it expires on a long-running phone", async () => {
  const saved = token(wallClock - 30 * 60_000);
  const { onChange, refreshes, roundTrips } = await launch(saved);
  expect(onChange).toHaveBeenLastCalledWith(true);
  expect(authenticated()).toEqual([saved]);
  expect(refreshes()).toBe(0);
  expect(roundTrips).toBe(1);

  await jest.advanceTimersByTimeAsync(29 * 60_000);
  expect(refreshes()).toBe(0);
  await jest.advanceTimersByTimeAsync(58_000);
  expect(refreshes()).toBe(1);
});

it("refreshes an expired saved token before sending it, without a rejection or a second socket", async () => {
  const { fresh, onChange, refreshes, roundTrips } = await launch(expired);
  expect(onChange.mock.calls).toEqual([[true]]);
  expect(authenticated()).toEqual([fresh]);
  expect({ sockets, refreshes: refreshes(), roundTrips }).toEqual({ sockets: 1, refreshes: 1, roundTrips: 1 });
});

it("falls back to the server's rejection when the early refresh fails", async () => {
  const renewed = token(wallClock);
  const refresh = jest.fn(async () => renewed).mockRejectedValueOnce(new TypeError("Network request failed"));
  const { onChange } = await launch(expired, refresh);
  expect(authenticated()).toEqual([expired, renewed]);
  expect(onChange.mock.calls).toEqual([[true]]);
});

it("reports a refresh that never answers, which the open socket hides from the connection watch", async () => {
  await launch(expired, () => new Promise(() => {}));
  await jest.advanceTimersByTimeAsync(30_000 - 10 * roundTrip - 1);
  expect(convex!.connectionState().isWebSocketConnected).toBe(true);
  expect(mockReportError).not.toHaveBeenCalled();
  await jest.advanceTimersByTimeAsync(1);
  expect(mockReportError.mock.calls).toEqual([
    [expect.objectContaining({ name: "StallError" }), "auth.early_refresh_stalled", expect.anything()],
  ]);
});

it("reports signed out and keeps the socket usable when the session has ended", async () => {
  const { onChange } = await launch(expired, async () => null);
  expect(onChange.mock.calls).toEqual([[false]]);
  expect(authenticated().filter(Boolean)).toEqual([]);
  void convex!.action(makeFunctionReference<"action">("auth:signIn"), {});
  await jest.advanceTimersByTimeAsync(roundTrip);
  expect(sent.at(-1)?.type).toBe("Action");
});

it("leaves a token it cannot read to the server", async () => {
  const { fresh, onChange, refreshes } = await launch("unreadable");
  expect(authenticated()).toEqual(["unreadable", fresh]);
  expect(refreshes()).toBe(1);
  expect(onChange.mock.calls).toEqual([[true]]);
});

it("refreshes once when the phone's clock is far ahead", async () => {
  phoneClockAhead = 5 * 3_600_000;
  const { fresh, onChange, refreshes } = await launch(token(serverNow() - 30 * 60_000));
  expect(authenticated()).toEqual([fresh]);
  expect(refreshes()).toBe(1);
  expect(onChange.mock.calls).toEqual([[true]]);
});

it("recovers through the server's rejection when the phone's clock is behind", async () => {
  phoneClockAhead = -2 * 3_600_000;
  const saved = token(wallClock - 30 * 60_000);
  const { fresh, onChange, refreshes } = await launch(saved);
  expect(authenticated()).toEqual([saved, fresh]);
  expect(refreshes()).toBe(1);
  expect(onChange.mock.calls).toEqual([[true]]);
});
