import { randomUUID } from "expo-crypto";
import { Directory, File, Paths } from "expo-file-system";
import { ImageManipulator, SaveFormat, type ImageRef } from "expo-image-manipulator";

import { reportError } from "@/lib/observability";

import type { CropContentBounds } from "../../../modules/vision-rect/src";
import { PHOTO_FOLDERS } from "./photo-folders";
import { removeFileIfExists } from "./remove-file";

export type CaptureFiles = { photoPath: string; cropPath: string };
export type CapturePaths = {
  photoPath?: string | null;
  cropPath?: string | null;
  labelPhotoPath?: string | null;
};

function extension(uri: string): string {
  const match = /\.[a-z0-9]+$/i.exec(uri);
  return match ? match[0].toLowerCase() : ".jpg";
}

async function moveInto(folder: string, uri: string, localId: string): Promise<string> {
  const directory = new Directory(Paths.document, folder);
  directory.create({ intermediates: true, idempotent: true });
  const filename = `${localId}${extension(uri)}`;
  const target = new File(directory, filename);
  await new File(uri).move(target);
  return `${folder}/${filename}`;
}

// The names this app gives photos, which need no more encoding than "%". Any other path goes through File.
const PLAIN_PATH = /^(?:[\w%-][\w%.-]*\/)*[\w%-][\w%.-]*$/;
let documentsUri: string | undefined;

/**
 * Where a stored photo is right now. An update or a restore can move the data container, but only while the app is not
 * running, so the folder is read once per launch.
 */
export function captureFileUri(path: string): string {
  // File parses several URLs in JavaScript for each address, which blocks a long collection for over a second.
  if (!PLAIN_PATH.test(path)) return new File(Paths.document, path).uri;
  documentsUri ??= Paths.document.uri.replace(/\/?$/, "/");
  return documentsUri + path.replaceAll("%", "%25");
}

export function scanPreviewPath(cropPath: string): string {
  return cropPath.replace(/\.[^/.]+$/, "") + ".preview.jpg";
}

export function scanDisplayPath(cropPath: string): string {
  const preview = scanPreviewPath(cropPath);
  // Older captures and captures saved under storage pressure may only have the model crop.
  return new File(captureFileUri(preview)).exists ? preview : cropPath;
}

export async function persistArtworkPhoto(uri: string, localId: string): Promise<string> {
  return moveInto(PHOTO_FOLDERS.artwork, uri, localId);
}

export async function copyArtworkPhoto(uri: string, localId: string): Promise<string> {
  const directory = new Directory(Paths.document, PHOTO_FOLDERS.artwork);
  directory.create({ intermediates: true, idempotent: true });
  const path = `${PHOTO_FOLDERS.artwork}/${localId}${extension(uri)}`;
  await new File(uri).copy(new File(captureFileUri(path)));
  return path;
}

export async function persistCapture({
  photoUri,
  cropUri,
  localId,
  contentBounds,
}: {
  photoUri: string;
  cropUri: string;
  localId: string;
  contentBounds: CropContentBounds;
}): Promise<CaptureFiles> {
  const context = ImageManipulator.manipulate(cropUri);
  let image: ImageRef | undefined;
  let photoPath: string | undefined;
  let cropPath: string | undefined;
  try {
    const { x, y, width, height } = contentBounds;
    image = await context.crop({ originX: x, originY: y, width, height }).renderAsync();
    let previewUri: string | undefined;
    try {
      previewUri = (await image.saveAsync({ format: SaveFormat.JPEG, compress: 1 })).uri;
    } catch (error) {
      if (
        !(error instanceof Error)
        || !("code" in error)
        || error.code !== "ERR_IMAGE_WRITE_FAILED"
        || !/\b(?:volume is (?:full|out of space)|no space left on device)\b/i.test(error.message)
      ) {
        throw error;
      }
      reportError(new Error("Optional scan preview skipped: insufficient storage"), "capture.preview_storage", {
        level: "warning",
      });
    }
    photoPath = await moveInto(PHOTO_FOLDERS.capture, photoUri, localId);
    cropPath = await moveInto(PHOTO_FOLDERS.crop, cropUri, localId);
    if (previewUri) await new File(previewUri).move(new File(captureFileUri(scanPreviewPath(cropPath))));
    return { photoPath, cropPath };
  } catch (error) {
    deleteCapture({ photoPath, cropPath });
    throw error;
  } finally {
    image?.release();
    context.release();
  }
}

/** Keeps a label photo captured offline beside the scan until the queue reads it. */
export async function persistLabelPhoto({ photoUri, localId }: { photoUri: string; localId: string }): Promise<string> {
  return moveInto(PHOTO_FOLDERS.label, photoUri, `${localId}-${randomUUID()}`);
}

export function deleteCapture(paths: CapturePaths): void {
  for (const path of [
    paths.photoPath,
    paths.cropPath,
    paths.cropPath && scanPreviewPath(paths.cropPath),
    paths.labelPhotoPath,
  ]) {
    if (!path) continue;
    removeFileIfExists(captureFileUri(path));
  }
}
