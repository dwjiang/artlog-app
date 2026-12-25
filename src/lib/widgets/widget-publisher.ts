import type { PreparedWidgetArtwork, WidgetArtwork } from "./widget-collection";
import { widgetPresentation, type WidgetPresentation } from "./widget-layout";
import type { WidgetSettings } from "./widget-settings";

export const widgetRotationSeconds = 6 * 60 * 60;
export function currentWidgetIndex(count: number, now = Date.now()): number {
  return count ? Math.floor(now / (widgetRotationSeconds * 1000)) % count : 0;
}

export function createWidgetPublisher(dependencies: {
  prepare: (artwork: WidgetArtwork, owner: string) => Promise<PreparedWidgetArtwork | undefined>;
  write: (entries: WidgetPresentation[]) => void;
  prune: (artworks: PreparedWidgetArtwork[]) => void;
  currentOwner: () => string;
}) {
  let generation = 0;
  let published: { key: string; ready: PreparedWidgetArtwork[] } | undefined;
  return {
    cancel() {
      generation++;
    },
    /** The widget was emptied behind the publisher's back, so the next publish has to write it again. */
    forget() {
      published = undefined;
    },
    async publish(
      owner: string,
      artworks: WidgetArtwork[],
      settings: WidgetSettings,
      revision = 0,
    ): Promise<PreparedWidgetArtwork[] | undefined> {
      const version = ++generation;
      const current = () => generation === version && owner === dependencies.currentOwner();
      // Most database changes, such as sync marks, leave the widget as it is. A new revision always publishes.
      const key = JSON.stringify([owner, artworks, settings, revision]);
      if (published?.key === key && current()) return published.ready;
      const ready: PreparedWidgetArtwork[] = [];
      for (const artwork of artworks) {
        if (!current()) return;
        const prepared = await dependencies.prepare(artwork, owner);
        if (!current()) return;
        if (prepared) ready.push(prepared);
      }
      if (!current()) return;
      published = undefined;
      dependencies.write(
        ready.length > 0
          ? ready.map((artwork) => widgetPresentation(artwork, settings))
          : [widgetPresentation(undefined, settings)],
      );
      dependencies.prune(ready);
      // A photo that could not be read gets another try with the next change.
      if (ready.length === artworks.filter((artwork) => artwork.paths.length > 0).length) published = { key, ready };
      return ready;
    },
  };
}
