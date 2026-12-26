import { listKeptPhotos } from "@/db/repos/kept-photos";
import { reportError } from "@/lib/observability";

import { cleanupCameraTempFiles } from "./camera-temp";
import { keepStoredPhotos } from "./kept-photos";

let running: Promise<void> | undefined;

async function maintainPhotos(): Promise<void> {
  cleanupCameraTempFiles();
  try {
    await keepStoredPhotos(listKeptPhotos());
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
