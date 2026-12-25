import { Paths } from "expo-file-system";
// The current API lists a folder only by also building an object or reading the size of every file in it.
import { readDirectoryAsync } from "expo-file-system/legacy";

import { reportError } from "@/lib/observability";

import { PHOTO_FOLDERS } from "./photo-folders";
import { captureFileUri } from "./photos";

export type StoredFiles = (path: string) => boolean;

/**
 * Reads the names of all stored photos at once, which costs far less than a check per file. Only a yes is certain: a
 * folder that cannot be read answers no for everything in it, so confirm a no before acting on it.
 */
export async function readStoredFiles(): Promise<StoredFiles> {
  const folders = new Map<string, Set<string>>(
    await Promise.all(Object.values(PHOTO_FOLDERS).map(async (folder) => [folder, await fileNames(folder)] as const)),
  );
  return (path) => {
    const slash = path.lastIndexOf("/");
    return folders.get(path.slice(0, slash))?.has(path.slice(slash + 1)) ?? false;
  };
}

async function fileNames(folder: string): Promise<Set<string>> {
  try {
    const uri = captureFileUri(folder);
    // A folder appears with its first photo.
    return new Set(Paths.info(uri).exists ? await readDirectoryAsync(uri) : []);
  } catch (error) {
    reportError(error, "photos.read_folder", { level: "warning" });
    return new Set();
  }
}
