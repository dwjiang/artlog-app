import { Directory, File, Paths, UploadType } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";

import { tagFailure } from "@/lib/failure-step";
import { PHOTO_FOLDERS } from "@/lib/files/photo-folders";
import { captureFileUri } from "@/lib/files/photos";
import { removeFileIfExists } from "@/lib/files/remove-file";
import {
  COLLECTION_PHOTO_MAX_WIDTH,
  MAX_COLLECTION_PHOTO_BYTES,
  type CollectionPhotoKind,
} from "@/shared/collection/photo-limits";

export type PhotoUpload = { storageId: string; photoUpdatedAt: number };

function endpoint(scope: string, localId: string, kind: CollectionPhotoKind, photoId?: string): string {
  const site = process.env.EXPO_PUBLIC_CONVEX_SITE_URL;
  if (!site) throw new Error("EXPO_PUBLIC_CONVEX_SITE_URL is not configured");
  const url = new URL("/collection-photo", site);
  url.searchParams.set("scope", scope);
  url.searchParams.set("localId", localId);
  url.searchParams.set("kind", kind);
  if (photoId) url.searchParams.set("photoId", photoId);
  return url.href;
}

export async function uploadCollectionPhoto(
  token: string,
  scope: string,
  localId: string,
  kind: CollectionPhotoKind,
  path: string,
  isCurrent = () => true,
  photoId?: string,
): Promise<PhotoUpload> {
  const context = ImageManipulator.manipulate(captureFileUri(path));
  let source;
  try {
    source = await context.renderAsync();
  } catch (error) {
    // A file removed after the sweep selected it also fails here; whether it exists separates that from a bad image.
    tagFailure(error, { step: "read_source", source_exists: new File(captureFileUri(path)).exists });
    context.release();
    throw error;
  }
  const dimension = kind === "photo" || source.width >= source.height ? "width" : "height";
  const limit = kind === "photo" ? COLLECTION_PHOTO_MAX_WIDTH : 512;
  const resize = ImageManipulator.manipulate(source);
  let rendered = source;
  let file: File | undefined;
  let step = "resize";
  try {
    if (source[dimension] > limit) {
      rendered = await resize.resize({ [dimension]: limit }).renderAsync();
    }
    step = "encode";
    // Re-encoding the rendered image omits the original camera and location metadata.
    const encoded = await rendered.saveAsync({
      format: SaveFormat.JPEG,
      compress: 0.85,
    });
    file = new File(encoded.uri);
    step = "size_limit";
    if (file.size > MAX_COLLECTION_PHOTO_BYTES) {
      throw new Error("Photo exceeds the upload limit");
    }
    if (!isCurrent()) throw new Error("Photo upload cancelled");
    step = "upload";
    const response = await file.upload(endpoint(scope, localId, kind, photoId), {
      httpMethod: "POST",
      uploadType: UploadType.BINARY_CONTENT,
      headers: {
        Authorization: `Bearer ${token}`,
        "Content-Type": "image/jpeg",
        "X-Photo-Width": String(rendered.width),
        "X-Photo-Height": String(rendered.height),
      },
    });
    if (response.status !== 200) {
      throw new Error(`Photo upload failed with HTTP ${response.status}`);
    }
    step = "response";
    const result = JSON.parse(response.body) as PhotoUpload;
    if (!result.storageId || !Number.isFinite(result.photoUpdatedAt)) {
      throw new Error("Photo upload did not return a storage reference");
    }
    return result;
  } catch (error) {
    tagFailure(error, { step });
    throw error;
  } finally {
    if (file) removeFileIfExists(file);
    if (rendered !== source) rendered.release();
    resize.release();
    source.release();
    context.release();
  }
}

export async function downloadCollectionPhoto(
  token: string,
  scope: string,
  localId: string,
  kind: CollectionPhotoKind,
  storageId: string,
  photoId?: string,
): Promise<string> {
  const directory = new Directory(Paths.document, PHOTO_FOLDERS.backup);
  directory.create({ intermediates: true, idempotent: true });
  const path = `${PHOTO_FOLDERS.backup}/${encodeURIComponent(scope)}-${encodeURIComponent(localId)}-${photoId ?? kind}-${storageId}.jpg`;
  try {
    await File.downloadFileAsync(endpoint(scope, localId, kind, photoId), new File(captureFileUri(path)), {
      headers: { Authorization: `Bearer ${token}` },
      idempotent: true,
    });
  } catch (error) {
    tagFailure(error, { step: "download" });
    throw error;
  }
  return path;
}

export function removePhotoFile(path: string): void {
  removeFileIfExists(captureFileUri(path));
}
