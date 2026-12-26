import { randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { getNetworkStateAsync } from "expo-network";
import { fetch } from "expo/fetch";

import { isFeatureOff } from "@/lib/feature-switch";
import { removeFileIfExists } from "@/lib/files/remove-file";
import { isJudgesDemo } from "@/lib/judges-demo";
import { isNetworkError, OfflineError } from "@/lib/network-error";
import { isOffline } from "@/lib/network-state";
import { reportError } from "@/lib/observability";
import { GUIDE_SECTIONS, validateGuide } from "@/shared/audio/guide";

import type { FactChip, GuideSentence } from "../../../convex/lib/validators";
import { ArrivingGuide, type ListeningFrom } from "./arriving-guide";
import type { ListeningTrack } from "./narration";
import { reportWhenOnline } from "./narration-diagnostics";
import type { NarrationPreparationStage } from "./narration-preparation";

type Rendered = {
  uri: string;
  sentences: GuideSentence[];
  renderId: string;
  live: boolean;
  /** Set while the file at `uri` is still downloading: what has come so far, to play meanwhile. */
  arriving?: ArrivingGuide;
};
type Research = { facts: FactChip[]; researchUpdatedAt?: number };
type Guide = Rendered & Research;
type OnStage = (stage: NarrationPreparationStage) => void;
type Artwork = { artworkId: ListeningTrack["work"]["artworkId"] };
type Generate = (artwork: Artwork) => Promise<Guide>;
/** The finished guide, or null; unlike `Generate` it never pays for one. */
type Finished = (artwork: Artwork) => Promise<Guide | null>;
/** A guide on its way to the phone; `arriving` if it can be heard before it is saved. */
type Incoming = { guide: Guide; saved: Promise<Guide>; arriving?: ArrivingGuide };
// `incoming` is set once the server has named a finished file; `due` fires at the guide's turn.
type UpNext = { artworkId: string; request: AbortController; due: AbortController; incoming?: Incoming };

// A finished guide is about 1 MB, which museum cellular can take minutes to deliver; only silence means a stall.
const DOWNLOAD_IDLE_MS = 30_000;
// Of a guide being heard, or one started ahead whose turn has come, a silent download is soon worth replacing.
const DUE_IDLE_MS = 5_000;
const DOWNLOAD_LIMIT_MS = 3 * 60_000;
const RECONNECT_MS = 1_000;
const SECTIONS: ReadonlySet<unknown> = new Set(GUIDE_SECTIONS);

function cacheDirectory() {
  return new Directory(Paths.cache, "narration");
}

// Files are named by the server's render id, so a re-rendered narration never collides with the old one.
function cacheEntry(renderId: string) {
  const directory = cacheDirectory();
  return { audio: new File(directory, `${renderId}.mp3`), transcript: new File(directory, `${renderId}.json`) };
}

// Playback needs the transcript as well as the audio, so a guide without one is not counted as cached.
function storedEntry(renderId: string) {
  const entry = cacheEntry(renderId);
  return entry.audio.exists && entry.audio.size > 0 && entry.transcript.exists ? entry : undefined;
}

export async function cachedNarrationUri(renderId: string) {
  return storedEntry(renderId)?.audio.uri;
}

// A save cut short by the app being closed leaves its partial file behind.
function removePartialFiles(directory: Directory) {
  try {
    for (const file of directory.list()) {
      if (file instanceof File && file.name.endsWith(".partial")) removeFileIfExists(file);
    }
  } catch (error) {
    reportError(error, "narration.cache", { level: "warning" });
  }
}

// The transcript is written before the audio moves into place, so stored audio always has the script it speaks.
async function saveEntry(renderId: string, bytes: Uint8Array, sentences: GuideSentence[]) {
  const directory = cacheDirectory();
  const { audio, transcript } = cacheEntry(renderId);
  removePartialFiles(directory);
  const partial = new File(directory, `${renderId}-${randomUUID()}.partial`);
  try {
    partial.writeSync(bytes);
    transcript.writeSync(JSON.stringify(sentences));
    removeFileIfExists(audio);
    await partial.move(audio);
    return audio.uri;
  } finally {
    if (partial.uri !== audio.uri) removeFileIfExists(partial);
  }
}

// The server enforces the script's content rules, which can change after this build ships; the app only
// needs lines it can show and follow.
function guideScript(value: unknown): GuideSentence[] | null {
  return Array.isArray(value)
    && value.length > 0
    && value.every(
      (line) =>
        typeof line?.sentence === "string"
        && Array.isArray(line.factIds)
        && line.factIds.every((id: unknown) => typeof id === "string")
        && SECTIONS.has(line.section),
    )
    ? value
    : null;
}

async function offline() {
  try {
    return isOffline(await getNetworkStateAsync());
  } catch {
    return false; // An unknown connection is left to the request itself.
  }
}

/** Keeps the network-failure message the listener sees, plus what an event needs to tell a stalled server apart. */
export class DownloadTimeoutError extends Error {
  constructor(
    readonly timeout: "idle" | "limit",
    readonly receivedKb: number,
    readonly expectedKb: number | null,
  ) {
    super("Network request timed out");
    this.name = "DownloadTimeoutError";
  }
}

export function reportPreparationError(error: unknown, artworkId: string, stage?: NarrationPreparationStage | "ahead") {
  // A timed-out download reads as a dropped connection to the listener, but online it means a stalled server.
  if (error instanceof DownloadTimeoutError) {
    void reportWhenOnline("Narration download timed out", "narration.prepare", {
      artworkId,
      stage,
      timeout: error.timeout,
      received_kb: error.receivedKb,
      expected_kb: error.expectedKb,
    });
  } else {
    reportError(error, "narration.prepare", { data: { artworkId, stage } });
  }
}

// Adds what is still missing of the guide. `misses` counts the attempts before this one that brought nothing.
async function download(uri: string, guide: ArrivingGuide, cancel: AbortSignal, misses: number, due?: AbortSignal) {
  if (cancel.aborted) throw new Error("Narration cancelled.");
  if (guide.complete) return;
  const transfer = new AbortController();
  let timedOut: "idle" | "limit" | undefined;
  const expire = (reason: "idle" | "limit") => () => {
    timedOut = reason;
    transfer.abort();
  };
  const stop = () => transfer.abort();
  cancel.addEventListener("abort", stop);
  let heard = Date.now();
  let idle: ReturnType<typeof setTimeout> | undefined;
  const watch = () => {
    clearTimeout(idle);
    // A weak signal can need longer than that to connect at all, so each miss doubles the wait.
    const patience = guide.heard || due?.aborted ? DUE_IDLE_MS * 2 ** misses : DOWNLOAD_IDLE_MS;
    idle = setTimeout(expire("idle"), heard + Math.min(patience, DOWNLOAD_IDLE_MS) - Date.now());
  };
  watch();
  due?.addEventListener("abort", watch);
  const limit = setTimeout(expire("limit"), DOWNLOAD_LIMIT_MS);
  const progressed = () => {
    heard = Date.now();
    watch();
  };
  try {
    const ask = (start: number) =>
      fetch(uri, { signal: transfer.signal, headers: start > 0 ? { Range: `bytes=${start}-` } : undefined });
    let response = await ask(guide.received);
    const range = response.status === 206 ? response.headers?.get("content-range") : undefined;
    const resumed = range?.startsWith(`bytes ${guide.received}-`) === true;
    // A part from anywhere else would leave a hole in the guide, so the whole file is asked for instead.
    if (response.status === 206 && !resumed) {
      response.body?.cancel().catch(() => {});
      response = await ask(0);
    }
    const reader = response.ok ? response.body?.getReader() : undefined;
    if (!reader) throw new Error(`Narration download failed with HTTP ${response.status}`);
    // A response without a declared length still downloads, but plays only once it is saved.
    const declared = Number(response.headers?.get("content-length"));
    if (!resumed && Number.isFinite(declared) && declared > 0) guide.length = declared;
    // A server that ignores the range sends the file from its start again.
    let repeated = resumed ? 0 : guide.received;
    guide.failure = undefined;
    for (;;) {
      progressed();
      const { done, value } = await reader.read().catch((cause: unknown) => {
        // Only a lost connection stops the bytes of an accepted answer. iOS words it in the phone's language.
        throw new Error("Network request failed", { cause });
      });
      if (cancel.aborted) throw new Error("Narration cancelled.");
      if (done) break;
      const fresh = value.subarray(Math.min(repeated, value.byteLength));
      repeated -= value.byteLength - fresh.byteLength;
      if (fresh.byteLength > 0) guide.add(fresh);
    }
    if (guide.length !== undefined && !guide.complete) throw new Error("The network connection was lost.");
  } catch (error) {
    if (cancel.aborted) throw new Error("Narration cancelled.");
    if (timedOut) {
      throw new DownloadTimeoutError(
        timedOut,
        Math.round(guide.received / 1024),
        guide.length === undefined ? null : Math.round(guide.length / 1024),
      );
    }
    throw error;
  } finally {
    clearTimeout(idle);
    clearTimeout(limit);
    cancel.removeEventListener("abort", stop);
    due?.removeEventListener("abort", watch);
  }
}

// Until there is sound, a failure is the listener's to retry. After that the download carries on from where it
// stopped, so a gap in the signal goes unheard if the audio already here outlasts it.
async function downloadAll(uri: string, guide: ArrivingGuide, cancel: AbortSignal, due?: AbortSignal) {
  let misses = 0;
  let waited = 0;
  for (;;) {
    const before = guide.received;
    const startedAt = Date.now();
    try {
      return await download(uri, guide, cancel, misses, due);
    } catch (error) {
      if (cancel.aborted) throw error;
      guide.failure = error;
      const took = Date.now() - startedAt;
      // An attempt waits for the reply and then for bytes. One that took longer slept, as iOS makes the app do once
      // the sound has run out, and after that the connection gets its full time again.
      const slept = took > 2 * DOWNLOAD_IDLE_MS + 5_000;
      if (guide.received > before || slept) {
        misses = 0;
        waited = 0;
      } else {
        waited += took;
      }
      if (!guide.heard || waited >= DOWNLOAD_LIMIT_MS) throw error;
    }
    const pause = RECONNECT_MS * Math.min(2 ** misses++, 4);
    waited += pause;
    await new Promise((resolve) => setTimeout(resolve, pause));
  }
}

function storedGuide(renderId: string, facts: FactChip[]): Rendered | undefined {
  const factIds = new Set(facts.map((fact) => fact.id));
  const entry = storedEntry(renderId);
  if (!entry) return undefined;
  try {
    const saved: unknown = JSON.parse(entry.transcript.textSync());
    // The render id names one script, so its saved opening is checked as written rather than against the
    // track's, which goes stale when the work's title or date is corrected after it was queued.
    const opening = Array.isArray(saved) ? saved[0]?.sentence : undefined;
    const sentences = typeof opening === "string" ? validateGuide(saved, factIds, opening) : null;
    return sentences ? { uri: entry.audio.uri, sentences, renderId, live: false } : undefined;
  } catch {
    return undefined; /* A missing or damaged transcript is downloaded with its audio again. */
  }
}

export function createNarrationRenderer(generate: Generate, finished: Finished) {
  let pending: AbortController | undefined;
  let next: UpNext | undefined;
  // The latest guide to arrive that is not saved: if it stopped early, its next download asks only for the rest.
  let unsaved: ArrivingGuide | undefined;

  // Turns the server's answer into a guide the phone can play, downloading a finished one unless it is stored.
  function receive(
    answer: Guide,
    artworkId: string,
    cancel: AbortSignal,
    { onStage, due }: { onStage?: OnStage; due?: AbortSignal } = {},
  ): Incoming {
    const sentences = guideScript(answer.sentences);
    if (!sentences) throw new Error("Narration transcript is invalid.");
    const { facts, researchUpdatedAt, renderId } = answer;
    // Speech still being generated plays from its playlist; a later play downloads the finished file.
    const ready = answer.live ? { ...answer, sentences } : storedGuide(renderId, facts);
    if (ready) {
      const guide = { ...ready, facts, researchUpdatedAt };
      return { guide, saved: Promise.resolve(guide) };
    }
    onStage?.("downloading");
    // The demo page plays along from the saved file, so there too the guide is heard only once all of it is here.
    const streamed = !isJudgesDemo() && !isFeatureOff("guideStreaming");
    const arriving = new ArrivingGuide(renderId, streamed ? unsaved : undefined);
    if (streamed) unsaved = arriving;
    const guide = { uri: cacheEntry(renderId).audio.uri, sentences, renderId, live: false, facts, researchUpdatedAt };
    const save = async () => {
      try {
        await downloadAll(answer.uri, arriving, cancel, due);
        if (arriving.received === 0) throw new Error("Narration audio is empty.");
        await saveEntry(renderId, arriving.bytes(), sentences);
        if (unsaved === arriving) unsaved = undefined;
        if (cancel.aborted) throw new Error("Narration cancelled.");
        return guide;
      } catch (error) {
        // Nobody is waiting for a guide that is up next or already playing, so its failure is reported here.
        const stage = arriving.heard ? "downloading" : due ? "ahead" : undefined;
        // A play that ends first, as after 15 s of silence, cancels the download. What kept the rest from coming is
        // still reported if the server refused it, but not if the signal was lost.
        const kept = isNetworkError(arriving.failure) ? undefined : arriving.failure;
        const failure = cancel.aborted ? kept : error;
        if (stage && failure) reportPreparationError(failure, artworkId, stage);
        throw error;
      } finally {
        arriving.end();
      }
    };
    return { guide, saved: save(), arriving: streamed ? arriving : undefined };
  }

  // The guide as soon as it can be heard to its end: while it is still arriving, or once it is saved.
  function playable({ guide, saved, arriving }: Incoming, from: ListeningFrom): Promise<Guide> {
    if (!arriving) return saved;
    return Promise.race([saved, arriving.playable(from).then(() => ({ ...guide, arriving }))]);
  }

  return {
    cancel() {
      pending?.abort();
    },
    invalidate(renderId: string) {
      const { audio, transcript } = cacheEntry(renderId);
      removeFileIfExists(audio);
      removeFileIfExists(transcript);
      if (unsaved?.renderId === renderId) unsaved = undefined;
    },
    // Downloads the guide up next if the server has it finished, so it starts as the current one ends. Each work is
    // tried once, because the player asks on every position report; after a failure its own play fetches it as usual.
    prepare(track?: ListeningTrack) {
      const artworkId = track?.work.artworkId;
      if (next?.artworkId === artworkId) return;
      next?.request.abort();
      next = undefined;
      // The guide being heard has the connection to itself until it has all arrived.
      if (!track || !artworkId || unsaved?.heard) return;
      const request = new AbortController();
      const work: UpNext = { artworkId, request, due: new AbortController() };
      next = work;
      if (track.work.renderId && storedGuide(track.work.renderId, track.work.facts)) return;
      void finished({ artworkId })
        .then((guide) => {
          if (!guide || request.signal.aborted) return;
          cacheDirectory().create({ intermediates: true, idempotent: true });
          work.incoming = receive(guide, artworkId, request.signal, { due: work.due.signal });
          work.incoming.saved.catch(() => {}); // Already reported; its own play fetches it as usual.
        })
        .catch((error: unknown) => {
          if (!request.signal.aborted) reportPreparationError(error, artworkId, "ahead");
        });
    },
    async render(
      track: ListeningTrack,
      onStage?: OnStage,
      from: ListeningFrom = { position: 0, rate: 1 },
    ): Promise<Rendered & Partial<Research>> {
      const { artworkId } = track.work;
      const prepared = next?.artworkId === artworkId && next.incoming ? next : undefined;
      if (!prepared) next?.request.abort();
      next = undefined;
      pending?.abort();
      const request = prepared?.request ?? new AbortController();
      pending = request;
      cacheDirectory().create({ intermediates: true, idempotent: true });
      const known = track.work.renderId ? storedGuide(track.work.renderId, track.work.facts) : undefined;
      if (known) return known;
      if (prepared?.incoming) {
        onStage?.("downloading");
        prepared.due.abort();
        const guide = await playable(prepared.incoming, from).catch(() => undefined);
        if (request.signal.aborted) throw new Error("Narration cancelled.");
        // iOS can empty the cache during a long pause.
        if (guide && (guide.arriving || storedEntry(guide.renderId))) return guide;
      }
      // Convex queues an action until it reconnects, which would leave the guide preparing indefinitely.
      if (await offline()) throw new OfflineError();
      if (request.signal.aborted) throw new Error("Narration cancelled.");
      onStage?.("generating");
      // A first play researches the work, so the guide's facts come from the render rather than the track.
      const guide = await generate({ artworkId });
      if (request.signal.aborted) throw new Error("Narration cancelled.");
      return playable(receive(guide, artworkId, request.signal, { onStage }), from);
    },
  };
}
