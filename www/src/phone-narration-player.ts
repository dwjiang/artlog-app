import HlsPlayer, { Events } from "hls.js";

import type { PageNarration } from "../server/narration.ts";

// On sync ticks and the phone's renewals the page seeks back to its position only past this drift, so buffering hiccups
// and report delivery jitter don't cause audible skips; a report that plays, pauses or changes rate lines it up closer.
const DRIFT_SECONDS = 1;
const REPORT_DRIFT_SECONDS = 0.2;
const CHECK_MS = 2000;

export function followPhone(audio: HTMLAudioElement, apiRoot: string) {
  let target: PageNarration = null;
  let receivedAt = 0;
  let src: string | undefined;
  let hls: HlsPlayer | undefined;
  let objectUrl: string | undefined;
  let pending: AbortController | undefined;

  const sync = (drift: number) => {
    if (!target) return;
    const sinceReport = performance.now() - receivedAt;
    const lease = target.leaseMs ?? Number.POSITIVE_INFINITY;
    if (target.src !== src) {
      if (sinceReport < lease) void load(target).catch(() => undefined);
      else if (hls) unload();
      return;
    }
    if (audio.readyState < audio.HAVE_METADATA) return;
    // A phone that stops renewing a playing report has stopped or stalled, so the page holds where the lease ran out.
    const playing = target.playing && sinceReport < lease;
    const elapsed = target.playing ? (Math.min(sinceReport, lease) / 1000) * target.rate : 0;
    audio.playbackRate = target.rate;
    if (Math.abs(audio.currentTime - (target.position + elapsed)) > drift) {
      audio.currentTime = target.position + elapsed;
    }
    if (playing && audio.paused) void audio.play().catch(() => undefined);
    if (!playing && !audio.paused) audio.pause();
  };

  const unload = () => {
    pending?.abort();
    pending = undefined;
    hls?.destroy();
    hls = undefined;
    if (objectUrl) URL.revokeObjectURL(objectUrl);
    objectUrl = undefined;
    audio.removeAttribute("src");
    audio.load();
  };

  const load = async ({ src: next, live, position }: NonNullable<PageNarration>) => {
    unload();
    src = next;
    const url = `${apiRoot}/${next}`;
    // oxlint-disable-next-line import/no-named-as-default-member -- hls.js types declare only the default export.
    if (live && HlsPlayer.isSupported()) {
      const player = new HlsPlayer({ startPosition: position });
      hls = player;
      // hls.js stops loading after a fatal error; forgetting the source lets the next report or sync tick reload it.
      player.on(Events.ERROR, (_event, { fatal }) => {
        if (fatal && hls === player) src = undefined;
      });
      player.loadSource(url);
      player.attachMedia(audio);
    } else if (live) {
      // Without hls.js the browser plays the stream itself, and it gives up on a failed source too.
      pending = new AbortController();
      audio.addEventListener("error", () => (src = undefined), { signal: pending.signal });
      audio.src = url;
    } else {
      // A whole file can seek anywhere; this origin serves it without byte ranges.
      const request = new AbortController();
      pending = request;
      const blob = await fetch(url, { signal: request.signal })
        .then((response) => (response.ok ? response.blob() : undefined))
        .catch(() => undefined);
      if (request.signal.aborted) return;
      pending = undefined;
      if (!blob) {
        // A later report or sync tick retries without needing the phone to select a different narration.
        src = undefined;
        return;
      }
      objectUrl = URL.createObjectURL(blob);
      audio.src = objectUrl;
    }
  };

  const onLoaded = () => sync(REPORT_DRIFT_SECONDS);
  audio.addEventListener("loadedmetadata", onLoaded);
  const timer = setInterval(() => sync(DRIFT_SECONDS), CHECK_MS);
  return {
    follow(next: PageNarration) {
      const renewal =
        target !== null
        && next !== null
        && next.src === target.src
        && next.playing === target.playing
        && next.rate === target.rate;
      target = next;
      receivedAt = performance.now();
      if (!next) {
        src = undefined;
        unload();
      }
      sync(renewal ? DRIFT_SECONDS : REPORT_DRIFT_SECONDS);
    },
    stop() {
      clearInterval(timer);
      audio.removeEventListener("loadedmetadata", onLoaded);
      src = undefined;
      unload();
    },
  };
}
