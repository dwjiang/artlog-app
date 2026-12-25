import { File } from "expo-file-system";
import { ImageManipulator, SaveFormat, type ImageRef } from "expo-image-manipulator";
import { Asset, requestPermissionsAsync } from "expo-media-library";

import { getSetting, listSettings, removeSetting, setSetting } from "@/db/repos/settings";
import type { ArtworkPhoto } from "@/db/schema";
import { reportError } from "@/lib/observability";
import { getSaveToPhotos } from "@/lib/settings/save-to-photos";

import { enqueuePhotoWork, originalFile } from "./photo-original";
import { captureFileUri } from "./photos";
import { readImageHeaderSize } from "./read-image-header";
import { removeFileIfExists } from "./remove-file";
import { readStoredFiles } from "./stored-files";

const KEPT_LONG_SIDE = 2560;
const RECEIPT = "kept-photo:";
const EXPORTED = "exported";
const RECHECKED_PER_PASS = 3;
const MAX_BLOCK_MS = 8;

export type KeptPhoto = Pick<ArtworkPhoto, "kind"> & { path: string };
/** Kept: settled at the kept size. Held: still at full size for a later pass. Missing: the file is gone. */
type KeepOutcome = "kept" | "held" | "missing";

/** Writes a smaller JPEG when the photo is over the kept size and `release` lets the original go. */
async function shrink(uri: string, release: () => Promise<boolean>): Promise<string | undefined> {
  // A readable header settles the size without decoding, so an original Photos keeps refusing is not decoded each pass.
  const header = readImageHeaderSize(uri);
  if (header && (Math.max(header.width, header.height) <= KEPT_LONG_SIDE || !(await release()))) return undefined;
  const context = ImageManipulator.manipulate(uri);
  let source: ImageRef | undefined;
  let resized: ImageRef | undefined;
  try {
    source = await context.renderAsync();
    const { width, height } = source;
    if (Math.max(width, height) <= KEPT_LONG_SIDE || (!header && !(await release()))) return undefined;
    const resize = ImageManipulator.manipulate(source);
    try {
      resized = await resize
        .resize(width >= height ? { width: KEPT_LONG_SIDE } : { height: KEPT_LONG_SIDE })
        .renderAsync();
    } finally {
      resize.release();
    }
    return (await resized.saveAsync({ format: SaveFormat.JPEG, compress: 0.85 })).uri;
  } finally {
    resized?.release();
    source?.release();
    context.release();
  }
}

/** The original stays in Photos, so the app stores only the kept size. */
export async function shrinkLibraryPhoto(uri: string): Promise<string> {
  const shrunk = await shrink(uri, async () => true);
  if (!shrunk) return uri;
  new File(uri).delete();
  return shrunk;
}

/** False keeps the original on the phone: Photos failed for a reason other than a declined permission. */
async function addToPhotos(uri: string, receipt: string): Promise<boolean> {
  try {
    if ((await getSetting(receipt)) === EXPORTED) return true;
    const { granted } = await requestPermissionsAsync(true);
    if (granted) {
      await Asset.create(uri);
      // A resize failure or a later launch can retry without exporting this original again.
      await setSetting(receipt, EXPORTED);
    }
    return true;
  } catch (error) {
    reportError(error, "photos.save_original");
    return false;
  }
}

async function keepPhoto({ path, kind }: KeptPhoto): Promise<KeepOutcome> {
  const uri = captureFileUri(path);
  const backup = originalFile(uri);
  let temporary: File | undefined;
  try {
    const file = new File(uri);
    if (backup.exists) {
      if (file.exists) backup.delete();
      else await new File(backup.uri).move(file);
    }
    if (!file.exists) return "missing";
    const receipt = `${RECEIPT}${path}`;
    const signature = () => `${file.size}:${file.modificationTime}`;
    if ((await getSetting(receipt)) === signature()) return "kept";
    let released = true;
    const shrunk = await shrink(uri, async () => {
      released = kind === "label" || !(await getSaveToPhotos()) || (await addToPhotos(uri, receipt));
      return released;
    });
    if (!released) return "held";
    if (!shrunk) {
      await setSetting(receipt, signature());
      return "kept";
    }
    temporary = new File(shrunk);
    // The person may have deleted the photo while it was resizing.
    const target = new File(uri);
    if (!target.exists) return "missing";
    // File.move(overwrite) removes its destination first. Keep a recoverable original across that gap.
    await target.copy(backup);
    await temporary.move(target, { overwrite: true });
    temporary = undefined;
    backup.delete();
    await setSetting(receipt, signature());
    return "kept";
  } catch (error) {
    if (new File(uri).exists || backup.exists) reportError(error, "photos.keep");
    if (backup.exists && !new File(uri).exists) {
      try {
        await new File(backup.uri).move(new File(uri));
      } catch (cause) {
        reportError(cause, "photos.restore_original");
      }
    }
    return new File(uri).exists || backup.exists ? "held" : "missing";
  } finally {
    if (temporary) {
      try {
        removeFileIfExists(temporary);
      } catch (error) {
        reportError(error, "photos.cleanup_resize", { level: "warning" });
      }
    }
  }
}

export function keepPhotos(photos: KeptPhoto[]): Promise<void> {
  return enqueuePhotoWork(async () => {
    for (const photo of photos) await keepPhoto(photo);
  });
}

/** Lets drawing and taps through while a pass has many photos to settle. */
function yieldWhenBusy(): () => Promise<void> {
  let start = performance.now();
  return async () => {
    if (performance.now() - start < MAX_BLOCK_MS) return;
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    start = performance.now();
  };
}

/**
 * Keeps every photo on this phone and drops the receipts of photos that are gone. Runs at each launch and foreground, so
 * a photo is skipped when its receipt and folder show it settled: present, with no replacement left halfway. Neither
 * shows a file changed outside the app, so each pass also checks a few settled photos in full.
 * Resolves with the paths a later pass must revisit: originals still held at full size.
 */
export function keepStoredPhotos(photos: KeptPhoto[]): Promise<Set<string>> {
  return enqueuePhotoWork(async () => {
    const receipts = new Map((await listSettings(RECEIPT)).map(({ key, value }) => [key.slice(RECEIPT.length), value]));
    const stored = await readStoredFiles();
    const settled = (path: string) =>
      receipts.has(path) && receipts.get(path) !== EXPORTED && stored(path) && !stored(`${path}.original`);
    const recheckFrom = Math.floor(Math.random() * photos.length);
    const recheck = (index: number) => (index - recheckFrom + photos.length) % photos.length < RECHECKED_PER_PASS;
    const breathe = yieldWhenBusy();
    const held = new Set<string>();
    for (const [index, photo] of photos.entries()) {
      if (settled(photo.path) && !recheck(index)) continue;
      if ((await keepPhoto(photo)) === "held") held.add(photo.path);
      await breathe();
    }
    for (const path of receipts.keys()) {
      if (stored(path) || stored(`${path}.original`)) continue;
      const uri = captureFileUri(path);
      if (!new File(uri).exists && !originalFile(uri).exists) await removeSetting(`${RECEIPT}${path}`);
      await breathe();
    }
    return held;
  });
}
