import { randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { getNetworkStateAsync } from "expo-network";
import { fetch } from "expo/fetch";

import { removeFileIfExists } from "@/lib/files/remove-file";
import { OfflineError } from "@/lib/network-error";
import { isOffline } from "@/lib/network-state";
import { reportError } from "@/lib/observability";
import { GUIDE_SECTIONS, validateGuide } from "@/shared/audio/guide";

import type { FactChip, GuideSentence } from "../../../convex/lib/validators";
import type { ListeningTrack } from "./narration";
import { reportWhenOnline } from "./narration-diagnostics";
import type { NarrationPreparationStage } from "./narration-preparation";

type Rendered = { uri: string; sentences: GuideSentence[]; renderId: string; live: boolean };
type Research = { facts: FactChip[]; researchUpdatedAt?: number };
type Guide = Rendered & Research;
type OnStage = (stage: NarrationPreparationStage) => void;
type Artwork = { artworkId: ListeningTrack["work"]["artworkId"] };
type Generate = (artwork: Artwork) => Promise<Guide>;
/** The finished guide, or null; unlike `Generate` it never pays for one. */
type Finished = (artwork: Artwork) => Promise<Guide | null>;
// `download` starts once the server has named a finished file, and never rejects; `due` fires at the guide's turn.
type UpNext = {
  artworkId: string;
  request: AbortController;
  due: AbortController;
  download?: Promise<Guide | undefined>;
};

// A finished guide is about 1 MB, which museum cellular can take minutes to deliver; only silence means a stall.
const DOWNLOAD_IDLE_MS = 30_000;
// With a listener waiting, a download started ahead that went silent is soon worth replacing with a fresh one.
const DUE_IDLE_MS = 5_000;
const DOWNLOAD_LIMIT_MS = 3 * 60_000;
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

async function download(uri: string, cancel: AbortSignal, due?: AbortSignal): Promise<Uint8Array> {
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
    idle = setTimeout(expire("idle"), heard + (due?.aborted ? DUE_IDLE_MS : DOWNLOAD_IDLE_MS) - Date.now());
  };
  watch();
  due?.addEventListener("abort", watch);
  const limit = setTimeout(expire("limit"), DOWNLOAD_LIMIT_MS);
  const progressed = () => {
    heard = Date.now();
    watch();
  };
  let length = 0;
  let expected: number | null = null;
  try {
    const response = await fetch(uri, { signal: transfer.signal });
    // The declared length only sizes a timeout report, so a response without headers still downloads.
    const declared = Number(response.headers?.get("content-length"));
    expected = Number.isFinite(declared) && declared > 0 ? declared : null;
    const reader = response.ok ? response.body?.getReader() : undefined;
    if (!reader) throw new Error(`Narration download failed with HTTP ${response.status}`);
    const chunks: Uint8Array[] = [];
    for (;;) {
      progressed();
      const { done, value } = await reader.read().catch((cause: unknown) => {
        // Only a lost connection stops the bytes of an accepted answer. iOS words it in the phone's language.
        throw new Error("Network request failed", { cause });
      });
      if (done) break;
      chunks.push(value);
      length += value.byteLength;
    }
    const bytes = new Uint8Array(length);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } catch (error) {
    if (cancel.aborted) throw new Error("Narration cancelled.");
    if (timedOut) {
      throw new DownloadTimeoutError(
        timedOut,
        Math.round(length / 1024),
        expected === null ? null : Math.round(expected / 1024),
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

// Turns the server's answer into a guide the phone can play, downloading a finished one unless it is stored.
async function receive(
  guide: Guide,
  cancel: AbortSignal,
  { onStage, due }: { onStage?: OnStage; due?: AbortSignal } = {},
): Promise<Guide> {
  const sentences = guideScript(guide.sentences);
  if (!sentences) throw new Error("Narration transcript is invalid.");
  // Speech still being generated plays from its playlist; a later play downloads the finished file.
  if (guide.live) return { ...guide, sentences };
  const { facts, researchUpdatedAt, renderId } = guide;
  const local = storedGuide(renderId, facts);
  if (local) return { ...local, facts, researchUpdatedAt };
  onStage?.("downloading");
  const bytes = await download(guide.uri, cancel, due);
  if (cancel.aborted) throw new Error("Narration cancelled.");
  if (bytes.length === 0) throw new Error("Narration audio is empty.");
  const uri = await saveEntry(renderId, bytes, sentences);
  if (cancel.aborted) throw new Error("Narration cancelled.");
  return { uri, sentences, renderId, live: false, facts, researchUpdatedAt };
}

export function createNarrationRenderer(generate: Generate, finished: Finished) {
  let pending: AbortController | undefined;
  let next: UpNext | undefined;
  return {
    cancel() {
      pending?.abort();
    },
    invalidate(renderId: string) {
      const { audio, transcript } = cacheEntry(renderId);
      removeFileIfExists(audio);
      removeFileIfExists(transcript);
    },
    // Downloads the guide up next if the server has it finished, so it starts as the current one ends. Each work is
    // tried once, because the player asks on every position report; after a failure its own play fetches it as usual.
    prepare(track?: ListeningTrack) {
      const artworkId = track?.work.artworkId;
      if (next?.artworkId === artworkId) return;
      next?.request.abort();
      next = undefined;
      if (!track || !artworkId) return;
      const request = new AbortController();
      const work: UpNext = { artworkId, request, due: new AbortController() };
      next = work;
      if (track.work.renderId && storedGuide(track.work.renderId, track.work.facts)) return;
      const failed = (error: unknown) => {
        if (!request.signal.aborted) reportPreparationError(error, artworkId, "ahead");
        return undefined;
      };
      void finished({ artworkId })
        .then((guide) => {
          if (!guide || request.signal.aborted) return;
          cacheDirectory().create({ intermediates: true, idempotent: true });
          work.download = receive(guide, request.signal, { due: work.due.signal }).catch(failed);
        })
        .catch(failed);
    },
    async render(track: ListeningTrack, onStage?: OnStage): Promise<Rendered & Partial<Research>> {
      const prepared = next?.artworkId === track.work.artworkId && next.download ? next : undefined;
      if (!prepared) next?.request.abort();
      next = undefined;
      pending?.abort();
      const request = prepared?.request ?? new AbortController();
      pending = request;
      cacheDirectory().create({ intermediates: true, idempotent: true });
      const known = track.work.renderId ? storedGuide(track.work.renderId, track.work.facts) : undefined;
      if (known) return known;
      if (prepared) {
        onStage?.("downloading");
        prepared.due.abort();
        const guide = await prepared.download;
        if (request.signal.aborted) throw new Error("Narration cancelled.");
        // iOS can empty the cache during a long pause.
        if (guide && storedEntry(guide.renderId)) return guide;
      }
      // Convex queues an action until it reconnects, which would leave the guide preparing indefinitely.
      if (await offline()) throw new OfflineError();
      if (request.signal.aborted) throw new Error("Narration cancelled.");
      onStage?.("generating");
      // A first play researches the work, so the guide's facts come from the render rather than the track.
      const guide = await generate({ artworkId: track.work.artworkId });
      if (request.signal.aborted) throw new Error("Narration cancelled.");
      return receive(guide, request.signal, { onStage });
    },
  };
}
