import { File, Paths } from "expo-file-system";

export const originalFile = (uri: string) => new File(`${uri}.original`);

let queue: Promise<unknown> = Promise.resolve();

// Serialize startup recovery, saves and receipt cleanup so the same original cannot be exported or replaced concurrently.
export function enqueuePhotoWork<T>(work: () => Promise<T>): Promise<T> {
  const run = queue.then(work);
  queue = run.catch(() => undefined);
  return run;
}

/** A concurrent resize may already have finished restoring the file by the time the upload gets its turn. */
export async function restorePhotoForUpload(path: string): Promise<void> {
  const file = new File(Paths.document, path);
  if (file.exists) return;
  await enqueuePhotoWork(async () => {
    if (!file.exists) await originalFile(file.uri).move(file);
  });
}
