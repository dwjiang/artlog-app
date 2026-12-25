import { listKeptPhotos } from "@/db/repos/kept-photos";
import { getSetting, setSetting } from "@/db/repos/settings";
import { reportError } from "@/lib/observability";

import { cleanupCameraTempFiles } from "./camera-temp";
import { keepStoredPhotos, type KeptPhoto } from "./kept-photos";

const EXISTING_ORIGINALS = "existing-photo-originals";
let running: Promise<void> | undefined;

async function maintainPhotos(): Promise<void> {
  cleanupCameraTempFiles();
  try {
    const saved = listKeptPhotos();
    // Earlier versions listed the originals already on this iPhone once. Reading the folder again would also find
    // scans the person has not saved, which must keep their originals.
    const stored = await getSetting(EXISTING_ORIGINALS);
    const existing = stored ? (JSON.parse(stored) as KeptPhoto[]) : [];
    const photos = new Map([...existing, ...saved].map((photo) => [photo.path, photo]));
    const held = await keepStoredPhotos([...photos.values()]);
    // A listed original leaves the list once kept or gone, so later passes revisit only those still held.
    const remaining = existing.filter((photo) => held.has(photo.path));
    if (remaining.length < existing.length) await setSetting(EXISTING_ORIGINALS, JSON.stringify(remaining));
  } catch (error) {
    reportError(error, "photos.startup_maintenance", { level: "warning" });
  }
}

export function maintainStoredPhotos(): Promise<void> {
  running ??= maintainPhotos().finally(() => {
    running = undefined;
  });
  return running;
}
