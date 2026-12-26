import { whenIdle } from "@/lib/when-idle";

import type { PreparedWidgetArtwork, WidgetArtwork, WidgetPhoto } from "./widget-collection";
import { widgetPresentation, type WidgetPresentation } from "./widget-layout";
import type { WidgetSettings } from "./widget-settings";

export const widgetRotationSeconds = 6 * 60 * 60;
export function currentWidgetIndex(count: number, now = Date.now()): number {
  return count ? Math.floor(now / (widgetRotationSeconds * 1000)) % count : 0;
}

export type PublishedWidget = {
  /** The app build that drew the entries. A later build draws them again but keeps the copies. */
  build: string;
  settings: WidgetSettings;
  /** `path` is the one of `paths` that was copied. */
  ready: (PreparedWidgetArtwork & { path: string })[];
};

/** `failure` comes from the first copy that could not be written; the next publish tries that photo again. */
type PublishResult = { ready: PreparedWidgetArtwork[]; failure?: unknown };

/** Drawing a long collection pauses this often, so touches and animations keep going. */
const DRAWING_SLICE_MS = 8;

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function createWidgetPublisher(dependencies: {
  build: string;
  /** What the widget shows, or undefined when its files are not the ones `write` left. */
  read: () => PublishedWidget | undefined;
  /** The entries for `ready`, in the same order. */
  readEntries: () => WidgetPresentation[];
  prepare: (path: string, owner: string) => Promise<WidgetPhoto | undefined>;
  write: (widget: PublishedWidget, entries: WidgetPresentation[]) => void;
  reload: () => void;
  remove: (uris: string[]) => void;
  /** Deletes every copy but these. */
  prune: (artworks: PreparedWidgetArtwork[]) => void;
  currentOwner: () => string;
}) {
  const { build } = dependencies;
  let generation = 0;
  let reloaded = false;
  // Copies of a publish that was cut short, so the next one does not check them again.
  const unfinished = new Map<string, WidgetPhoto>();
  function removeUnused(before: PreparedWidgetArtwork[], shown: PreparedWidgetArtwork[]) {
    const kept = new Set(shown.map(({ uri }) => uri));
    const known = [...before, ...unfinished.values()].map(({ uri }) => uri);
    dependencies.remove(known.filter((uri) => !kept.has(uri)));
  }
  return {
    cancel() {
      generation++;
    },
    /** The copies are being deleted, so a publish that counts on them must stop. */
    forget() {
      generation++;
      unfinished.clear();
    },
    async publish(
      owner: string,
      artworks: WidgetArtwork[],
      settings: WidgetSettings,
    ): Promise<PublishResult | undefined> {
      const version = ++generation;
      const current = () => generation === version && owner === dependencies.currentOwner();
      if (!current()) return;
      const last = dependencies.read();
      // A new picture always gets a new path, so a path that was copied once needs no second look at its file.
      const copies = new Map(last?.ready.map(({ path, uri, aspect }) => [path, { uri, aspect }]));
      const ready: PublishedWidget["ready"] = [];
      let failure: unknown;
      for (const artwork of artworks) {
        for (const path of artwork.paths) {
          let photo = copies.get(path) ?? unfinished.get(path);
          if (!photo) {
            try {
              photo = await dependencies.prepare(path, owner);
            } catch (error) {
              failure ??= error;
            }
            // Even after an interruption, so that a later publish uses this copy or deletes it.
            if (photo && owner === dependencies.currentOwner()) unfinished.set(path, photo);
            if (!current()) return;
            if (!photo) continue;
          }
          ready.push({ ...artwork, path, ...photo });
          break;
        }
      }

      const sameBuild = last?.build === build;
      const drawn = new Map<string, WidgetPresentation>();
      if (last && sameBuild && same(last.settings, settings)) {
        if (same(last.ready, ready)) {
          // iOS can miss an update, so every launch asks for one fresh drawing.
          if (!reloaded) dependencies.reload();
          reloaded = true;
          if (unfinished.size > 0) removeUnused([], ready);
          unfinished.clear();
          return { ready: last.ready, failure };
        }
        for (const [index, entry] of dependencies.readEntries().entries()) {
          drawn.set(JSON.stringify(last.ready[index]), entry);
        }
      }
      const entries: WidgetPresentation[] = [];
      let sliceStart = performance.now();
      for (const artwork of ready) {
        entries.push(drawn.get(JSON.stringify(artwork)) ?? widgetPresentation(artwork, settings));
        if (performance.now() - sliceStart < DRAWING_SLICE_MS) continue;
        await whenIdle();
        if (!current()) return;
        sliceStart = performance.now();
      }

      dependencies.write(
        { build, settings, ready },
        entries.length > 0 ? entries : [widgetPresentation(undefined, settings)],
      );
      reloaded = true;
      if (last && sameBuild) removeUnused(last.ready, ready);
      else dependencies.prune(ready);
      unfinished.clear();
      return { ready, failure };
    },
  };
}
