import { eq } from "drizzle-orm";
import { useLiveQuery } from "drizzle-orm/expo-sqlite";
import { createContext, use, useEffect, useMemo, useState, type ReactNode } from "react";
import { AppState } from "react-native";

import { db } from "@/db/client";
import { selectAllArtworkPhotos, selectArtworkEncounters } from "@/db/repos/artwork-album";
import { listSavedWorks } from "@/db/repos/saved-works";
import { listVisits } from "@/db/repos/visits";
import { settings as settingsTable } from "@/db/schema";
import { getLocalOwner, subscribeOwnerChange, useLocalOwner } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";

import { widgetCollection, type PreparedWidgetArtwork, type WidgetArtwork } from "./widget-collection";
import { createWidgetPublisher } from "./widget-publisher";
import { readWidgetSettings, widgetSettingsKey, type WidgetSettings } from "./widget-settings";
import {
  clearWidgetCollection,
  prepareWidgetArtwork,
  prepareWidgetFont,
  pruneWidgetImages,
  writeWidgetManifest,
} from "./widget-storage";

function useWidgetState(owner: string) {
  const works = useLiveQuery(listSavedWorks(owner), [owner]);
  const visits = useLiveQuery(listVisits(owner), [owner]);
  const encounters = useLiveQuery(selectArtworkEncounters(owner), [owner]);
  const photos = useLiveQuery(selectAllArtworkPhotos(owner), [owner]);
  const [preferences, setPreferences] = useState(() =>
    readWidgetSettings(
      db
        .select()
        .from(settingsTable)
        .where(eq(settingsTable.key, widgetSettingsKey(owner)))
        .get()?.value,
    ),
  );
  const [prepared, setPrepared] = useState<PreparedWidgetArtwork[]>([]);
  const [publishFailed, setPublishFailed] = useState(false);
  // A choice that could not be saved stays until a save succeeds; Retry saves it again.
  const [unsaved, setUnsaved] = useState<WidgetSettings>();
  const [settled, setSettled] = useState<{
    artworks: WidgetArtwork[];
    preferences: WidgetSettings;
    revision: number;
  }>();
  const [revision, refresh] = useState(0);
  const [publisher] = useState(() =>
    createWidgetPublisher({
      prepare: prepareWidgetArtwork,
      write: writeWidgetManifest,
      prune: pruneWidgetImages,
      currentOwner: getLocalOwner,
    }),
  );
  const allArtworks = useMemo(
    () =>
      widgetCollection(owner, works.data, visits.data, encounters.data, photos.data, {
        kind: "collection",
      }),
    [owner, works.data, visits.data, encounters.data, photos.data],
  );
  const chosen = useMemo(
    () => widgetCollection(owner, works.data, visits.data, encounters.data, photos.data, preferences.source),
    [owner, works.data, visits.data, encounters.data, photos.data, preferences.source],
  );
  // A chosen visit or artwork that is gone shows the whole collection; the stored choice stays, so a relinked visit
  // comes back.
  const sourceUnavailable = preferences.source.kind !== "collection" && chosen.length === 0;
  const artworks = sourceUnavailable ? allArtworks : chosen;
  const queryError = works.error ?? visits.error ?? encounters.error ?? photos.error;
  const loading = !queryError && (!works.updatedAt || !visits.updatedAt || !encounters.updatedAt || !photos.updatedAt);
  const syncing =
    !loading
    && !queryError
    && (settled?.artworks !== artworks || settled.preferences !== preferences || settled.revision !== revision);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => {
      if (state === "active") refresh((value) => value + 1);
    });
    return () => subscription.remove();
  }, []);
  useEffect(() => {
    if (queryError) reportError(queryError, "widget.publish", { level: "warning", data: { stage: "query" } });
  }, [queryError]);
  useEffect(() => {
    if (loading || queryError) return;
    let cancelled = false;
    let stage = "font";
    void (async () => {
      try {
        await prepareWidgetFont();
        if (cancelled) return;
        stage = "publish";
        const result = await publisher.publish(owner, artworks, preferences);
        if (!cancelled && result) {
          setPrepared(result);
          setPublishFailed(false);
        }
      } catch (error) {
        if (cancelled) return;
        reportError(error, "widget.publish", {
          level: "warning",
          data: { stage, source: preferences.source.kind, artwork_count: artworks.length },
        });
        setPublishFailed(true);
      } finally {
        if (!cancelled) setSettled({ artworks, preferences, revision });
      }
    })();
    return () => {
      cancelled = true;
      publisher.cancel();
    };
  }, [owner, artworks, preferences, loading, queryError, revision, publisher]);

  const save = (next: WidgetSettings) => {
    if (getLocalOwner() !== owner) return;
    try {
      db.insert(settingsTable)
        .values({ key: widgetSettingsKey(owner), value: JSON.stringify(next) })
        .onConflictDoUpdate({
          target: settingsTable.key,
          set: { value: JSON.stringify(next) },
        })
        .run();
      setPreferences(next);
      setUnsaved(undefined);
    } catch {
      setUnsaved(next);
    }
  };
  const update = (patch: Partial<WidgetSettings>) => save({ ...preferences, ...patch });
  const ready = prepared.flatMap((artwork) => {
    const current = artworks.find((row) => row.id === artwork.id);
    return current ? [{ ...artwork, ...current }] : [];
  });
  return {
    owner,
    preferences,
    sourceUnavailable,
    update,
    artworks,
    allArtworks,
    prepared: ready,
    works: works.data.filter((row) => row.owner === owner),
    visits: visits.data.filter((row) => row.owner === owner),
    encounters: encounters.data.filter((row) => row.owner === owner),
    loading,
    syncing,
    error: queryError
      ? "Your collection could not be loaded."
      : unsaved
        ? "Your widget settings could not be saved. Try again."
        : publishFailed
          ? "Your widget could not update. Try again."
          : undefined,
    retry: () => (unsaved ? save(unsaved) : refresh((value) => value + 1)),
  };
}

const WidgetContext = createContext<ReturnType<typeof useWidgetState> | undefined>(undefined);
function OwnerWidgetProvider({ owner, children }: { owner: string; children: ReactNode }) {
  const value = useWidgetState(owner);
  return <WidgetContext value={value}>{children}</WidgetContext>;
}
export function WidgetProvider({ children }: { children: ReactNode }) {
  const owner = useLocalOwner();
  useEffect(
    () =>
      subscribeOwnerChange(() => {
        try {
          clearWidgetCollection();
        } catch {
          /* The next collection refresh retries unavailable native storage. */
        }
      }),
    [],
  );
  return (
    <OwnerWidgetProvider key={owner} owner={owner}>
      {children}
    </OwnerWidgetProvider>
  );
}
export function useWidgetCollection() {
  const value = use(WidgetContext);
  if (!value) throw new Error("WidgetProvider is missing");
  return value;
}
