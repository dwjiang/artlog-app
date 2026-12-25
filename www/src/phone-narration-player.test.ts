import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import HlsPlayer, { ErrorDetails, ErrorTypes, Events, type ErrorData } from "hls.js";

import { followPhone } from "./phone-narration-player.ts";

const narration = { src: "sessions/phone/narration/render.mp3", live: false, playing: true, position: 12, rate: 1.5 };
const settle = () => new Promise<void>((resolve) => setImmediate(resolve));
const audioResponse = () => new Response(new Uint8Array([0xff, 0xfb]), { headers: { "Content-Type": "audio/mpeg" } });

function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ["setInterval"] });
  const audio = Object.assign(new EventTarget(), {
    HAVE_METADATA: 1,
    readyState: 0,
    src: "",
    currentTime: 0,
    playbackRate: 1,
    paused: true,
    removeAttribute() {
      this.src = "";
    },
    load() {
      this.readyState = 0;
      this.paused = true;
    },
    async play() {
      this.paused = false;
    },
    pause() {
      this.paused = true;
    },
  });
  const phone = followPhone(audio as unknown as HTMLAudioElement, "/demo/api");
  t.after(() => phone.stop());
  return { audio, phone };
}

for (const failure of ["HTTP error", "network rejection", "interrupted response"] as const) {
  await test(`retries a cached narration after ${failure} without another phone report`, async (t) => {
    const { audio, phone } = setup(t);
    let requests = 0;
    t.mock.method(globalThis, "fetch", async () => {
      if (++requests > 1) return audioResponse();
      if (failure === "HTTP error") return new Response(null, { status: 503 });
      if (failure === "network rejection") throw new TypeError("Failed to fetch");
      const response = audioResponse();
      t.mock.method(response, "blob", async () => {
        throw new TypeError("Connection closed");
      });
      return response;
    });

    phone.follow(narration);
    await settle();
    assert.equal(requests, 1);
    assert.equal(audio.src, "");

    t.mock.timers.tick(2000);
    await settle();
    assert.equal(requests, 2);
    assert.match(audio.src, /^blob:/);
    audio.readyState = audio.HAVE_METADATA;
    audio.dispatchEvent(new Event("loadedmetadata"));
    assert.equal(audio.paused, false);
    assert.equal(audio.playbackRate, narration.rate);
    assert.ok(audio.currentTime >= narration.position);
  });
}

await test("pause and play can retry immediately without duplicating an active download", async (t) => {
  const { audio, phone } = setup(t);
  let complete!: (response: Response) => void;
  let requests = 0;
  t.mock.method(globalThis, "fetch", () => {
    if (++requests === 1) return Promise.resolve(new Response(null, { status: 500 }));
    return new Promise<Response>((resolve) => {
      complete = resolve;
    });
  });

  phone.follow(narration);
  await settle();
  phone.follow({ ...narration, playing: false });
  phone.follow(narration);
  t.mock.timers.tick(6000);
  assert.equal(requests, 2);
  complete(audioResponse());
  await settle();
  assert.match(audio.src, /^blob:/);
});

await test("a failed obsolete download cannot reset the newer narration", async (t) => {
  const { audio, phone } = setup(t);
  const pending: { resolve: (response: Response) => void; signal: AbortSignal | undefined }[] = [];
  t.mock.method(
    globalThis,
    "fetch",
    (_url: string, options?: RequestInit) =>
      new Promise<Response>((resolve) => pending.push({ resolve, signal: options?.signal ?? undefined })),
  );

  phone.follow(narration);
  phone.follow({ ...narration, src: "sessions/phone/narration/new.mp3" });
  assert.equal(pending[0].signal?.aborted, true);
  pending[0].resolve(new Response(null, { status: 500 }));
  await settle();
  t.mock.timers.tick(2000);
  assert.equal(pending.length, 2);
  pending[1].resolve(audioResponse());
  await settle();
  assert.match(audio.src, /^blob:/);
});

await test("stopping cancels the download and prevents late playback or retries", async (t) => {
  const { audio, phone } = setup(t);
  let complete!: (response: Response) => void;
  let signal: AbortSignal | undefined;
  const request = t.mock.method(globalThis, "fetch", (_url: string, options?: RequestInit) => {
    signal = options?.signal ?? undefined;
    return new Promise<Response>((resolve) => {
      complete = resolve;
    });
  });

  phone.follow(narration);
  phone.stop();
  assert.equal(signal?.aborted, true);
  complete(audioResponse());
  await settle();
  t.mock.timers.tick(6000);
  assert.equal(request.mock.callCount(), 1);
  assert.equal(audio.src, "");
  assert.equal(audio.paused, true);
});

await test("reloads a live narration once hls.js gives up on it", async (t) => {
  const { phone } = setup(t);
  t.mock.method(HlsPlayer, "isSupported", () => true);
  const players: HlsPlayer[] = [];
  t.mock.method(HlsPlayer.prototype, "loadSource", function (this: HlsPlayer) {
    players.push(this);
  });
  t.mock.method(HlsPlayer.prototype, "attachMedia", () => undefined);
  const fail = (fatal: boolean) =>
    players.at(-1)?.trigger(Events.ERROR, {
      type: ErrorTypes.NETWORK_ERROR,
      details: ErrorDetails.MANIFEST_LOAD_ERROR,
      fatal,
      error: new Error("404"),
    } as ErrorData);

  let now = 0;
  t.mock.method(performance, "now", () => now);
  const report = { ...narration, src: "narration/playlist?artworkId=a1&render=r1", live: true, leaseMs: 8000 };
  phone.follow(report);
  fail(false);
  t.mock.timers.tick(2000);
  assert.equal(players.length, 1);

  fail(true);
  t.mock.timers.tick(2000);
  assert.equal(players.length, 2);
  t.mock.timers.tick(2000);
  assert.equal(players.length, 2);

  fail(true);
  now = report.leaseMs;
  t.mock.timers.tick(6000);
  assert.equal(players.length, 2);
  phone.follow(report);
  assert.equal(players.length, 3);
});

await test("reloads a live narration the browser plays itself after its request fails", async (t) => {
  const { audio, phone } = setup(t);
  t.mock.method(HlsPlayer, "isSupported", () => false);
  // Each load empties the element once before setting the source.
  const loads = t.mock.method(audio, "load");
  const report = { ...narration, src: "narration/playlist?artworkId=a1&render=r1", live: true };

  phone.follow(report);
  t.mock.timers.tick(2000);
  assert.equal(loads.mock.callCount(), 1);

  audio.dispatchEvent(new Event("error"));
  t.mock.timers.tick(2000);
  assert.equal(loads.mock.callCount(), 2);
  assert.equal(audio.src, `/demo/api/${report.src}`);
  audio.readyState = audio.HAVE_METADATA;
  audio.dispatchEvent(new Event("loadedmetadata"));
  assert.equal(audio.paused, false);
  assert.ok(audio.currentTime >= narration.position);

  t.mock.method(globalThis, "fetch", async () => audioResponse());
  phone.follow(narration);
  await settle();
  audio.dispatchEvent(new Event("error"));
  t.mock.timers.tick(2000);
  assert.equal(loads.mock.callCount(), 3);
});

async function playLoaded(t: TestContext, report: typeof narration & { leaseMs?: number }) {
  const { audio, phone } = setup(t);
  const clock = { now: 0 };
  t.mock.method(performance, "now", () => clock.now);
  t.mock.method(globalThis, "fetch", async () => audioResponse());
  phone.follow(report);
  await settle();
  audio.readyState = audio.HAVE_METADATA;
  audio.dispatchEvent(new Event("loadedmetadata"));
  assert.equal(audio.paused, false);
  return { audio, phone, clock };
}

await test("holds a narration the phone stops renewing where its lease ran out, until the next report", async (t) => {
  const { audio, phone, clock } = await playLoaded(t, { ...narration, leaseMs: 8000 });

  clock.now = 6000;
  t.mock.timers.tick(2000);
  assert.equal(audio.paused, false);

  clock.now = 9000;
  t.mock.timers.tick(2000);
  assert.equal(audio.paused, true);
  assert.equal(audio.currentTime, narration.position + 8 * narration.rate);

  phone.follow({ ...narration, position: 30, leaseMs: 8000 });
  assert.equal(audio.paused, false);
  assert.equal(audio.currentTime, 30);
});

await test("keeps playing a narration from a phone that reports only changes", async (t) => {
  const { audio, clock } = await playLoaded(t, narration);

  clock.now = 60_000;
  t.mock.timers.tick(2000);
  assert.equal(audio.paused, false);
  assert.equal(audio.currentTime, narration.position + 60 * narration.rate);
});

await test("leaves a small lag alone when the phone renews its report, but follows the phone's seeks", async (t) => {
  const { audio, phone, clock } = await playLoaded(t, { ...narration, leaseMs: 8000 });

  clock.now = 3000;
  audio.currentTime = 16;
  phone.follow({ ...narration, position: 16.5, leaseMs: 8000 });
  assert.equal(audio.currentTime, 16);
  assert.equal(audio.paused, false);

  phone.follow({ ...narration, position: 31.5, leaseMs: 8000 });
  assert.equal(audio.currentTime, 31.5);
});

for (const [change, report] of [
  ["pause", { playing: false }],
  ["rate change", { rate: 1 }],
] as const) {
  await test(`lines up a small lag when the phone reports a ${change}`, async (t) => {
    const { audio, phone, clock } = await playLoaded(t, { ...narration, leaseMs: 8000 });

    clock.now = 3000;
    audio.currentTime = 16;
    phone.follow({ ...narration, position: 16.5, leaseMs: 8000, ...report });
    assert.equal(audio.currentTime, 16.5);
  });
}
