import type { CapturePayload } from "@/lib/capture/stages";
import { reportError } from "@/lib/observability";
import { whenIdle } from "@/lib/when-idle";
import { rankEntries, recognizeEntries } from "@/shared/offline/recognition";
import type { MuseumEntry, RankedEntry } from "@/shared/offline/types";
import { hasEnoughOrbFeatures } from "@/shared/orb/verify";

import type { LocalPackage } from "./model";
import { decodeEntry, museumDownloads, readEntries } from "./storage";

const FRAME_MS = 1000 / 60;

export type OfflineCapture = Pick<
  CapturePayload,
  "vector" | "descriptors" | "keypoints" | "alternates" | "modelVersion" | "venueId"
>
  & Partial<Pick<CapturePayload, "contentBounds">>;

export async function identifyOffline(payload: OfflineCapture) {
  await museumDownloads.hydrate();
  const alternates = payload.alternates?.filter(hasEnoughOrbFeatures);
  const vectors = [payload.vector, ...(alternates ?? []).map((alternate) => alternate.vector)];
  let candidates: RankedEntry[] = [];
  for (const row of Object.values(museumDownloads.getSnapshot().downloads)) {
    const pack = row.active;
    if (!pack || pack.manifest.modelVersion !== payload.modelVersion) continue;
    // A package file truncated by a kill mid-write passes the hydration existence check, so skipping
    // the museum here keeps one damaged download from hiding every other museum on this phone.
    candidates = await rankPackage(vectors, pack, candidates).catch((error: unknown) => {
      reportError(error, "capture.offline_package_unreadable", {
        level: "warning",
        data: { chunk_count: pack.manifest.chunks.length },
      });
      return candidates;
    });
  }
  const pause = pauses();
  const shortlist: MuseumEntry[] = [];
  for (const entry of candidates) {
    await pause();
    try {
      shortlist.push(decodeEntry(entry));
    } catch (error) {
      reportError(error, "capture.offline_reference_unreadable", { level: "warning" });
      // Going on without this work could make a wrong one look certain, because its closest rival would be missing.
      return;
    }
  }
  return recognizeEntries({ ...payload, alternates }, shortlist, pause);
}

async function rankPackage(vectors: number[][], pack: LocalPackage, previous: RankedEntry[]): Promise<RankedEntry[]> {
  let candidates = previous;
  for (let index = 0; index < pack.manifest.chunks.length; index++) {
    // Reading leaves the JS thread, which is the pause that lets camera and result transitions through.
    candidates = rankEntries(vectors, await readEntries(pack, index), candidates);
  }
  return candidates;
}

/**
 * Lets taps, timers and animation frames through once the JS thread has been held for a frame. A timer is what waits for
 * them: React Native runs tasks queued by JavaScript, such as idle callbacks, back to back before it looks at the clock.
 * It fires on the next frame, so pausing sooner would add idle time to every step.
 */
function pauses() {
  let resumedAt = performance.now();
  return async () => {
    if (performance.now() - resumedAt < FRAME_MS) return;
    await whenIdle();
    resumedAt = performance.now();
  };
}
