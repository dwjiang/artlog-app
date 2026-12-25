import { Asset } from "expo-asset";
import Constants from "expo-constants";
import { digestStringAsync, CryptoDigestAlgorithm } from "expo-crypto";
import { Directory, File } from "expo-file-system";
import { ImageManipulator, SaveFormat } from "expo-image-manipulator";
import { widgetsDirectory } from "expo-widgets";

import { getLocalOwner } from "@/lib/account/owner-store";
import { loadLocalImage } from "@/lib/files/local-image";
import { captureFileUri } from "@/lib/files/photos";
import { readTextSync } from "@/lib/files/read-text";
import { removeFileIfExists } from "@/lib/files/remove-file";
import { reportError } from "@/lib/observability";

import { artlogWidget } from "./artlog-widget";
import type { PreparedWidgetArtwork, WidgetPhoto } from "./widget-collection";
import { widgetPresentation, type WidgetPresentation } from "./widget-layout";
import { widgetRotationSeconds, type PublishedWidget } from "./widget-publisher";
import { defaultWidgetSettings } from "./widget-settings";

function directory() {
  if (!widgetsDirectory) throw new Error("Widget storage is unavailable");
  const folder = new Directory(widgetsDirectory, "artlog");
  folder.create({ intermediates: true, idempotent: true });
  return folder;
}

/** Undefined for a photo that cannot be read; rejects when its copy cannot be written, such as on a full phone. */
export async function prepareWidgetPhoto(path: string, owner: string): Promise<WidgetPhoto | undefined> {
  const source = new File(captureFileUri(path));
  if (!source.exists) return;
  const folder = directory();
  const key = await digestStringAsync(
    CryptoDigestAlgorithm.SHA256,
    `${owner}\0${path}\0${source.size}\0${source.modificationTime}`,
  );
  const target = new File(folder, `${key}.jpg`);
  const info = new File(folder, `${key}.json`);
  if (target.exists && info.exists) {
    try {
      const aspect: unknown = JSON.parse(info.textSync()).aspect;
      if (typeof aspect === "number" && Number.isFinite(aspect) && aspect > 0) return { uri: target.uri, aspect };
    } catch {
      /* Rebuild incomplete cached metadata from the original photo. */
    }
  }
  let loaded: Awaited<ReturnType<typeof loadLocalImage>> | undefined;
  let context: ReturnType<typeof ImageManipulator.manipulate> | undefined;
  let image: Awaited<ReturnType<ReturnType<typeof ImageManipulator.manipulate>["renderAsync"]>> | undefined;
  try {
    try {
      loaded = await loadLocalImage(source.uri, 1024);
      if (!loaded.width || !loaded.height) return;
      context = ImageManipulator.manipulate(loaded);
      image = await context.renderAsync();
    } catch {
      /* A damaged or unavailable photo must not block the remaining collection. */
      return;
    }
    const result = await image.saveAsync({
      format: SaveFormat.JPEG,
      compress: 0.9,
    });
    removeFileIfExists(target);
    await new File(result.uri).move(target);
    if (owner !== getLocalOwner()) {
      // The folder was emptied for the next account while this copy was being made.
      removeFileIfExists(target);
      return;
    }
    const aspect = loaded.width / loaded.height;
    info.writeSync(JSON.stringify({ aspect }));
    return { uri: target.uri, aspect };
  } finally {
    image?.release();
    context?.release();
    loaded?.release();
  }
}

let fontCopy: Promise<void> | undefined;

/** The Home Screen widget and the visit Live Activity both ask at launch; they share one copy so neither overwrites. */
export function prepareWidgetFont(): Promise<void> {
  fontCopy ??= copyWidgetFont().catch((error: unknown) => {
    fontCopy = undefined;
    throw error;
  });
  return fontCopy;
}

async function copyWidgetFont() {
  const font = new File(directory(), "space-grotesk-semibold.ttf");
  if (font.exists) return;
  const asset = await Asset.fromModule(require("../../../assets/fonts/space-grotesk-semibold.ttf")).downloadAsync();
  if (!asset.localUri) throw new Error("Widget font is unavailable");
  await new File(asset.localUri).copy(font);
}

const manifestFile = () => new File(directory(), "collection.json");
const recordFile = () => new File(directory(), "published.json");

/** Development builds change what the widget draws without a new build number, so there every session is a new build. */
export const widgetBuild = __DEV__
  ? `development ${Date.now()}`
  : `${Constants.expoConfig?.version} (${Constants.platform?.ios?.buildNumber})`;

/** Differs after every write of the manifest, and when a restored phone moves the shared directory. */
function manifestStamp() {
  const { uri, size, modificationTime } = manifestFile();
  return JSON.stringify([uri, size, modificationTime]);
}

/** False after an app closed mid-publish or before it cleared an account: a copy is missing, or one belongs to nobody. */
function holdsOnlyCopiesOf({ ready }: PublishedWidget) {
  const expected = new Set(ready.flatMap(({ uri }) => [uri, infoUri(uri)]).map(fileName));
  // list() also builds a File for each copy, which takes far longer.
  const names = directory()
    .listAsRecords()
    .map(({ uri }) => fileName(uri));
  const found = names.filter((name) => COPY_NAME.test(name));
  return found.length === expected.size && found.every((name) => expected.has(name));
}

type PublishedRecord = { stamp: string; widget: PublishedWidget };
let record: PublishedRecord | undefined;

export function readPublishedWidget(): PublishedWidget | undefined {
  if (!record) {
    try {
      const saved: PublishedRecord = JSON.parse(readTextSync(recordFile()));
      if (holdsOnlyCopiesOf(saved.widget)) record = saved;
    } catch {
      /* Without a readable record, the widget is published in full. */
    }
  }
  return record?.stamp === manifestStamp() ? record.widget : undefined;
}

/** Empty when they cannot be read, so they are drawn again. */
export function readWidgetEntries(): WidgetPresentation[] {
  try {
    return JSON.parse(readTextSync(manifestFile())).entries;
  } catch {
    return [];
  }
}

export function writePublishedWidget(widget: PublishedWidget, entries: WidgetPresentation[]) {
  writeWidgetManifest(entries);
  record = { stamp: manifestStamp(), widget };
  try {
    recordFile().writeSync(JSON.stringify(record));
  } catch {
    /* The widget itself is up to date. The next launch only has to check every photo again. */
  }
}

function writeWidgetManifest(entries: WidgetPresentation[]) {
  const manifest = manifestFile();
  const contents = JSON.stringify({ interval: widgetRotationSeconds, entries });
  let unchanged = false;
  try {
    unchanged = manifest.exists && readTextSync(manifest) === contents;
  } catch {
    // An unreadable manifest still needs to be replaced.
  }
  if (!unchanged) manifest.writeSync(contents);
  artlogWidget.reload();
}

export function reloadWidget() {
  artlogWidget.reload();
}

// Visit thumbnails used to be here too, under a name of their own.
const COPY_NAME = /^(visit-)?[a-f0-9]{64}\.(jpg|json)$/;
const infoUri = (photoUri: string) => photoUri.replace(/\.jpg$/, ".json");
const fileName = (uri: string) => uri.slice(uri.lastIndexOf("/") + 1);

export function removeWidgetPhotos(uris: string[]) {
  for (const uri of uris) {
    removeFileIfExists(uri);
    removeFileIfExists(infoUri(uri));
  }
}

/** Finds copies no record knows of, such as those of an interrupted publish. Listing a long collection is slow. */
export function pruneWidgetPhotos(artworks: PreparedWidgetArtwork[]) {
  const keep = new Set(artworks.flatMap((artwork) => [artwork.uri, infoUri(artwork.uri)]));
  for (const file of directory().list()) {
    if (file instanceof File && COPY_NAME.test(file.name) && !keep.has(file.uri)) file.delete();
  }
}

// 44 pt at 3x, the largest the visit Live Activity draws them.
const VISIT_THUMBNAIL_PIXELS = 132;

/** Apart from the widget's copies, so clearing out old thumbnails does not list a whole collection. */
function thumbnailDirectory() {
  const folder = new Directory(directory(), "visit");
  folder.create({ idempotent: true });
  return folder;
}

/** Square, center-cropped copies of visit photos in the shared directory, the only place the Live Activity can read. */
export async function prepareVisitThumbnails(paths: string[]): Promise<string[]> {
  const folder = thumbnailDirectory();
  const uris: string[] = [];
  let failure: unknown;
  for (const path of paths) {
    const source = new File(captureFileUri(path));
    if (!source.exists) continue;
    const key = await digestStringAsync(
      CryptoDigestAlgorithm.SHA256,
      `${path}\0${source.size}\0${source.modificationTime}`,
    );
    const target = new File(folder, `${key}.jpg`);
    if (!target.exists) {
      let loaded: Awaited<ReturnType<typeof loadLocalImage>> | undefined;
      let context: ReturnType<typeof ImageManipulator.manipulate> | undefined;
      let image: Awaited<ReturnType<ReturnType<typeof ImageManipulator.manipulate>["renderAsync"]>> | undefined;
      try {
        try {
          loaded = await loadLocalImage(source.uri, VISIT_THUMBNAIL_PIXELS * 4);
          const side = Math.min(loaded.width, loaded.height);
          context = ImageManipulator.manipulate(loaded)
            .crop({
              originX: Math.floor((loaded.width - side) / 2),
              originY: Math.floor((loaded.height - side) / 2),
              width: side,
              height: side,
            })
            .resize({ width: VISIT_THUMBNAIL_PIXELS, height: VISIT_THUMBNAIL_PIXELS });
          image = await context.renderAsync();
        } catch {
          /* A damaged or unavailable photo leaves its slot to the next one. */
          continue;
        }
        const result = await image.saveAsync({ format: SaveFormat.JPEG, compress: 0.8 });
        await new File(result.uri).move(target);
      } catch (error) {
        failure ??= error;
        continue;
      } finally {
        image?.release();
        context?.release();
        loaded?.release();
      }
    }
    uris.push(target.uri);
  }
  if (failure) reportError(failure, "visit.live-activity.thumbnails", { level: "warning" });
  return uris;
}

export function pruneVisitThumbnails(keep: string[]) {
  const kept = new Set(keep);
  for (const file of thumbnailDirectory().list()) if (!kept.has(file.uri)) file.delete();
}

export function clearWidgetCollection() {
  record = undefined;
  try {
    // Before the record, which no longer counts once the manifest has changed, should the app close in between.
    writeWidgetManifest([widgetPresentation(undefined, defaultWidgetSettings)]);
  } finally {
    // It names the previous owner's paintings.
    removeFileIfExists(recordFile());
  }
  pruneWidgetPhotos([]);
}
