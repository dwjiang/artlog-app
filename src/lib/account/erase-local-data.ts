import { Directory, File, Paths } from "expo-file-system";

import { deleteAllLocalData } from "@/db/repos/local-data";
import { forgetDeviceIdentity } from "@/lib/device-identity";
import { cropCacheDirectory } from "@/lib/files/camera-temp";
import { PHOTO_FOLDERS } from "@/lib/files/photo-folders";
import { clearImageCaches } from "@/lib/image-cache";
import { startNewInstallation } from "@/lib/installation-storage";

import { initializeOwner } from "./owner-store";

/** Museum packages that earlier builds downloaded. */
const MUSEUM_PACKAGES_FOLDER = "museum-downloads";

const listeners = new Set<(error: unknown) => void>();

export function onEraseFailure(listener: (error: unknown) => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

// A rolled-back SQLite transaction also restores the previous journal owner's setting.
function pendingEraseFile() {
  return new File(Paths.document, "erase-pending");
}

export function hasPendingErase(): boolean {
  return pendingEraseFile().exists;
}

/** Leaves this iPhone as a fresh install would: no journal, photos, museum packages, preferences or device identity. */
export async function eraseLocalData(): Promise<void> {
  // Retire the old installation before wiping its journal. A failure in one store must not spare the others.
  const failures: unknown[] = [];
  async function erase(step: () => void | Promise<void>) {
    try {
      await step();
    } catch (error) {
      failures.push(error);
    }
  }
  const pending = pendingEraseFile();
  await erase(() => {
    if (!pending.exists) pending.writeSync("1");
  });
  await erase(forgetDeviceIdentity);
  const beforeRotation = failures.length;
  await erase(() => initializeOwner(startNewInstallation()));
  await erase(deleteAllLocalData);
  const folders = [...Object.values(PHOTO_FOLDERS), MUSEUM_PACKAGES_FOLDER].map(
    (folder) => new Directory(Paths.document, folder),
  );
  for (const directory of [...folders, cropCacheDirectory()]) {
    await erase(() => {
      if (directory.exists) directory.delete();
    });
  }
  await erase(clearImageCaches);
  // Rotation makes the old Keychain entries unreachable even if removal failed.
  if (failures.length === beforeRotation) {
    await erase(() => {
      if (pending.exists) pending.delete();
    });
  }
  if (failures.length === 0) return;
  const error = failures.length === 1 ? failures[0] : new AggregateError(failures, "Could not erase all local data");
  if (failures.length > beforeRotation) {
    for (const listener of listeners) listener(error);
  }
  throw error;
}
