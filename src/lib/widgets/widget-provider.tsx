import { eq } from "drizzle-orm";
import { createContext, memo, use, useEffect, useMemo, useState, type ReactNode } from "react";
import { AppState } from "react-native";

import { db } from "@/db/client";
import { selectAllArtworkPhotos, selectArtworkEncounters } from "@/db/repos/artwork-album";
import { listSavedWorks } from "@/db/repos/saved-works";
import { listVisits } from "@/db/repos/visits";
import { settings as settingsTable } from "@/db/schema";
import { useLiveQuery } from "@/db/use-live-query";
import { useReportError } from "@/hooks/use-report-error";
import { getLocalOwner, subscribeOwnerSwitch, useInstallationOwner, useLocalOwner } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";

import { widgetCollection, type PreparedWidgetArtwork, type WidgetArtwork } from "./widget-collection";
import { createWidgetPublisher } from "./widget-publisher";
import { readWidgetSettings, widgetSettingsKey, type WidgetSettings } from "./widget-settings";
import {
  clearWidgetCollection,
  prepareWidgetFont,
  prepareWidgetPhoto,
  pruneWidgetPhotos,
  readPublishedWidget,
  readWidgetEntries,
  reloadWidget,
  removeWidgetPhotos,
  widgetBuild,
  writePublishedWidget,
} from "./widget-storage";

function readOwnerWidgetSettings(owner: string): WidgetSettings {
  return readWidgetSettings(
    db
      .select()
      .from(settingsTable)
      .where(eq(settingsTable.key, widgetSettingsKey(owner)))
      .get()?.value,
  );
}

function useWidgetQueries(owner: string) {
  const works = useLiveQuery(listSavedWorks(owner), [owner]);
  const visits = useLiveQuery(listVisits(owner), [owner]);
  const encounters = useLiveQuery(selectArtworkEncounters(owner), [owner]);
  const photos = useLiveQuery(selectAllArtworkPhotos(owner), [owner]);
  const error = works.error ?? visits.error ?? encounters.error ?? photos.error;
  const loading = !error && (!works.updatedAt || !visits.updatedAt || !encounters.updatedAt || !photos.updatedAt);
  if (loading) return undefined;
  return {
    owner,
    works: works.data,
    visits: visits.data,
    encounters: encounters.data,
    photos: photos.data,
    error,
  };
}

type WidgetData = ReturnType<typeof useWidgetQueries>;

// A mounted reader keeps its rows, timestamp and error until it reads again. Only the reader should restart on sign-in or
// retry.
const WidgetDataReader = memo(function WidgetDataReader({
  owner,
  onData,
}: {
  owner: string;
  onData: (data: WidgetData) => void;
}) {
  const data = useWidgetQueries(owner);
  useEffect(() => onData(data), [data, onData]);
  return null;
});

function useWidgetState(owner: string, data: WidgetData, retryQueries: () => void) {
  const [preferences, setPreferences] = useState(() => readOwnerWidgetSettings(owner));
  const [prepared, setPrepared] = useState<PreparedWidgetArtwork[]>([]);
  const [publishFailed, setPublishFailed] = useState(false);
  // A choice that could not be saved stays until a save succeeds; Retry saves it again.
  const [unsaved, setUnsaved] = useState<WidgetSettings>();
  const [settled, setSettled] = useState<{
    artworks: WidgetArtwork[];
    preferences: WidgetSettings;
    revision: number;
  }>();
  const [stateOwner, setStateOwner] = useState(owner);
  if (stateOwner !== owner) {
    setStateOwner(owner);
    setPreferences(readOwnerWidgetSettings(owner));
    setPrepared([]);
    setUnsaved(undefined);
    setPublishFailed(false);
    setSettled(undefined);
  }
  const [revision, refresh] = useState(0);
  const [publisher] = useState(() =>
    createWidgetPublisher({
      build: widgetBuild,
      read: readPublishedWidget,
      readEntries: readWidgetEntries,
      prepare: prepareWidgetPhoto,
      write: writePublishedWidget,
      reload: reloadWidget,
      remove: removeWidgetPhotos,
      prune: pruneWidgetPhotos,
      currentOwner: getLocalOwner,
    }),
  );
  const allArtworks = useMemo(
    () =>
      data
        ? widgetCollection(owner, data.works, data.visits, data.encounters, data.photos, { kind: "collection" })
        : [],
    [owner, data],
  );
  const chosen = useMemo(
    () =>
      data && preferences.source.kind !== "collection"
        ? widgetCollection(owner, data.works, data.visits, data.encounters, data.photos, preferences.source)
        : allArtworks,
    [owner, data, preferences.source, allArtworks],
  );
  // A chosen visit or artwork that is gone shows the whole collection; the stored choice stays, so a relinked visit
  // comes back.
  const sourceUnavailable = preferences.source.kind !== "collection" && chosen.length === 0;
  const artworks = sourceUnavailable ? allArtworks : chosen;
  const queryError = data?.error;
  const loading = !data;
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
  useEffect(
    () =>
      subscribeOwnerSwitch(() => {
        publisher.forget();
        try {
          clearWidgetCollection();
        } catch {
          /* The next collection refresh retries unavailable native storage. */
        }
      }),
    [publisher],
  );
  useReportError(queryError, "widget.publish", { level: "warning", data: { stage: "query" } });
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
        if (cancelled || !result) return;
        setPrepared(result.ready);
        stage = "photos";
        if (result.failure) throw result.failure;
        setPublishFailed(false);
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
    } catch (error) {
      reportError(error, "settings.widget.save");
      setUnsaved(next);
    }
  };
  const update = (patch: Partial<WidgetSettings>) => save({ ...preferences, ...patch });
  const ready = useMemo(() => {
    const artworksById = new Map(artworks.map((artwork) => [artwork.id, artwork]));
    return prepared.flatMap((artwork) => {
      const current = artworksById.get(artwork.id);
      return current ? [{ ...artwork, ...current }] : [];
    });
  }, [prepared, artworks]);
  return {
    owner,
    preferences,
    sourceUnavailable,
    update,
    artworks,
    allArtworks,
    prepared: ready,
    works: data?.works ?? [],
    visits: data?.visits ?? [],
    encounters: data?.encounters ?? [],
    loading,
    syncing,
    error: queryError
      ? "Your collection could not be loaded."
      : unsaved
        ? "Your widget settings could not be saved. Try again."
        : publishFailed
          ? "Your widget could not update. Try again."
          : undefined,
    retry: queryError ? retryQueries : () => (unsaved ? save(unsaved) : refresh((value) => value + 1)),
  };
}

const WidgetContext = createContext<ReturnType<typeof useWidgetState> | undefined>(undefined);
export function WidgetProvider({ children }: { children: ReactNode }) {
  const owner = useLocalOwner();
  // Erasing the installation also resets preferences held by mounted screens.
  const installation = useInstallationOwner();
  const [data, setData] = useState<WidgetData>();
  const [attempt, setAttempt] = useState(0);
  const value = useWidgetState(owner, data?.owner === owner ? data : undefined, () => {
    setData(undefined);
    setAttempt((current) => current + 1);
  });
  return (
    <WidgetContext key={installation} value={value}>
      <WidgetDataReader key={`${owner}:${attempt}`} owner={owner} onData={setData} />
      {children}
    </WidgetContext>
  );
}
export function useWidgetCollection() {
  const value = use(WidgetContext);
  if (!value) throw new Error("WidgetProvider is missing");
  return value;
}
