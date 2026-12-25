import { Directory, Paths } from "expo-file-system";

import { reportError } from "@/lib/observability";

import { PHOTO_FOLDERS } from "./photo-folders";

export type StoredFiles = (path: string) => boolean;

/**
 * Reads the names of all stored photos at once, which costs far less than a check per file. Only a yes is certain: a
 * folder that cannot be read answers no for everything in it, so confirm a no before acting on it.
 */
export function readStoredFiles(): StoredFiles {
  const folders = new Map<string, Set<string>>(
    Object.values(PHOTO_FOLDERS).map((folder) => [folder, fileNames(folder)] as const),
  );
  return (path) => {
    const slash = path.lastIndexOf("/");
    return folders.get(path.slice(0, slash))?.has(path.slice(slash + 1)) ?? false;
  };
}

function fileNames(folder: string): Set<string> {
  try {
    const directory = new Directory(Paths.document, folder);
    // A folder appears with its first photo.
    if (!directory.exists) return new Set();
    // list() also builds a File for each photo, and an async listing waits its turn behind other native modules.
    const files = directory.listAsRecords().filter(({ isDirectory }) => !isDirectory);
    return new Set(files.map(({ uri }) => decodeURIComponent(uri.slice(uri.lastIndexOf("/") + 1))));
  } catch (error) {
    reportError(error, "photos.read_folder", { level: "warning" });
    return new Set();
  }
}
