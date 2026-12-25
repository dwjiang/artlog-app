import { useLocalSearchParams, useNavigation, type NativeStackNavigationProp } from "expo-router";
import { CommonActions, StackActions, type ParamListBase } from "expo-router/react-navigation";
import { useEffect, useState } from "react";
import { Alert, View } from "react-native";

import { ListSkeleton } from "@/components/loading-skeleton";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { FieldsForm, useFieldsForm } from "@/components/scan/result/fields-form";
import { SearchField } from "@/components/search-field";
import { CommitToolbar } from "@/components/sheet-controls";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, GroupedPanel, PanelLayout, Spacing } from "@/constants/theme";
import { editSavedWork, listSavedWorks, selectSavedWork } from "@/db/repos/saved-works";
import type { SavedWork } from "@/db/schema";
import { useLiveQuery } from "@/db/use-live-query";
import { useDiscardEditsGuard } from "@/hooks/use-discard-edits-guard";
import { useLocalOwner } from "@/lib/account/owner-store";
import { mergeSavedWorks } from "@/lib/collection/merge-artworks";
import { matchesSearch } from "@/lib/journal/query";
import { reportError } from "@/lib/observability";
import { normalizeSearch } from "@/shared/journal/limits";

import { ArtworkQueryState } from "./artwork-query-state";
import { GalleryButton } from "./gallery-button";
import { SavedRecognition } from "./saved-recognition";
import { SavedWorkImage } from "./saved-work-image";

export function IdentifyArtworkScreen() {
  const { savedId } = useLocalSearchParams<{ savedId: string }>();
  const owner = useLocalOwner();
  const [attempt, setAttempt] = useState(0);
  return (
    <ArtworkQuery
      key={`${owner}:${savedId}:${attempt}`}
      owner={owner}
      savedId={savedId}
      onRetry={() => setAttempt((value) => value + 1)}
    />
  );
}
function ArtworkQuery({ owner, savedId, onRetry }: { owner: string; savedId: string; onRetry: () => void }) {
  const { data, error, updatedAt } = useLiveQuery(selectSavedWork(savedId, owner), [savedId, owner]);
  useEffect(() => {
    if (error) reportError(error, "collection.artwork.load");
  }, [error]);
  const work = data.find((row) => row.owner === owner && row.localId === savedId && row.deletedAt === null);
  return work ? (
    <Editor key={`${owner}:${savedId}`} work={work} />
  ) : (
    <ArtworkQueryState item="Artwork" loading={!updatedAt} error={error} onRetry={onRetry} />
  );
}
function Editor({ work }: { work: SavedWork }) {
  const [initial] = useState({
    title: work.title === "Unidentified artwork" ? "" : work.title,
    artist: work.artist,
    date: work.date ?? "",
    medium: work.medium ?? "",
  });
  const { draft, formProps, readDraft } = useFieldsForm(initial);
  // iOS can blur a field during Back. Keep the guard active through that dismissal attempt.
  const [touched, setTouched] = useState(false);
  const hasChanges = (values: typeof initial) =>
    values.title !== initial.title
    || values.artist !== initial.artist
    || values.date !== initial.date
    || values.medium !== initial.medium;
  // Merging or using a match replaces these details, so those leave without asking too.
  const leave = useDiscardEditsGuard({
    edited: touched ? () => hasChanges(readDraft()) : hasChanges(draft),
  });
  const navigation = useNavigation<NativeStackNavigationProp<ParamListBase>>();
  const [search, setSearch] = useState("");
  const [choosing, setChoosing] = useState(false);
  const [mergingInto, setMergingInto] = useState<string>();
  const [error, setError] = useState<string>();
  const [recognizing, setRecognizing] = useState(false);
  const merging = mergingInto !== undefined;
  const busy = merging || recognizing;
  const works = useLiveQuery(listSavedWorks(work.owner), [work.owner]);
  useEffect(() => {
    if (works.error) {
      reportError(works.error, "collection.merge-destinations.load");
    }
  }, [works.error]);
  const query = normalizeSearch(search);
  const matches = works.data.filter(
    (target) =>
      target.owner === work.owner
      && target.localId !== work.localId
      && target.deletedAt === null
      && matchesSearch([target.title, target.artist], query),
  );
  const merge = async (target: SavedWork) => {
    setMergingInto(target.localId);
    setError(undefined);
    const outcome = await mergeSavedWorks(work.localId, target.localId);
    setMergingInto(undefined);
    // Once the server has combined them, a failed apply here is caught up by the sync the merge requested.
    const merged = outcome.kind === "merged" || (outcome.kind === "failed" && outcome.step === "apply");
    if (outcome.kind === "offline") {
      setError("Connect to the internet to merge artworks.");
    } else if (merged) {
      // The person may have moved on or covered this page meanwhile. Swap the duplicate's topmost page by its key,
      // because `router.replace` would swap whatever screen is in front.
      const { key, index, routes } = navigation.getState();
      const combined = { savedId: target.localId };
      const opened = routes
        .slice(0, index + 1)
        .filter(({ params }) => (params as { savedId?: string } | undefined)?.savedId === work.localId);
      const pages = opened.filter(({ name }) => name === "identify-artwork" || name === "saved/[savedId]");
      const page = pages.pop();
      if (page) {
        leave(() => {
          navigation.dispatch({ ...StackActions.replace("saved/[savedId]", combined), source: page.key, target: key });
          // Back would reach the pages below it, which can only say that the duplicate is unavailable.
          for (const below of pages) {
            navigation.dispatch({ ...StackActions.pop(), source: below.key, target: key });
          }
        });
      }
      // Its photos moved to the combined artwork, so those still being added go there too.
      for (const { key: source } of opened.filter(({ name }) => name === "add-photos")) {
        navigation.dispatch({ ...CommonActions.setParams(combined), source, target: key });
      }
    } else if (outcome.kind === "failed") {
      setError("Could not merge these artworks. Check your connection. Albums over 100 photos need editing first.");
    }
  };
  const save = () => {
    try {
      const { title, artist, date, medium } = readDraft();
      editSavedWork(
        work.localId,
        {
          title: title.trim() || "Unidentified artwork",
          artist: artist.trim(),
          date: date.trim() || null,
          medium: medium.trim() || null,
        },
        work.owner,
      );
      leave();
    } catch (cause) {
      reportError(cause, "collection.artwork.update");
      setError("Your artwork details could not be saved. Your edits are still here. Try again.");
    }
  };
  return (
    <>
      <CommitToolbar label="Save" disabled={busy} onPress={save} />
      <SafeAreaScrollView
        style={{ flex: 1, backgroundColor: Gallery.groupedBackground }}
        contentInsetAdjustmentBehavior="automatic"
        automaticallyAdjustKeyboardInsets
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{ ...PanelLayout, paddingTop: Spacing.two, paddingBottom: Spacing.five }}
      >
        <SavedWorkImage path={work.cropPath} title={work.title} contain style={{ width: "100%", height: 185 }} />
        <SavedRecognition work={work} disabled={merging} onBusyChange={setRecognizing} onAccepted={() => leave()} />
        <FieldsForm {...formProps} editable={!busy} onFocus={() => setTouched(true)} />
        <View style={{ ...GroupedPanel, paddingVertical: Spacing.two, gap: Spacing.two }}>
          <GalleryButton
            label="This is an artwork I already saved"
            fullWidth
            icon={choosing ? "chevron.up" : "chevron.down"}
            iconPosition="trailing"
            disabled={busy}
            onPress={() => setChoosing(!choosing)}
          />
          {choosing && (
            <View style={{ gap: 12 }}>
              <SearchField
                variant="capsule"
                label="Find saved artwork"
                placeholder="Search your collection"
                value={search}
                editable={!busy}
                onChange={setSearch}
                onClear={() => setSearch("")}
              />
              {works.error ? (
                <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
                  Couldn’t load your collection. Close and reopen this artwork to try again.
                </Text>
              ) : !works.updatedAt && matches.length === 0 ? (
                <ListSkeleton label="Loading artworks…" rows={3} />
              ) : matches.length === 0 ? (
                <Text style={{ color: Gallery.muted }}>
                  {query ? "No matching artworks. Try another title or artist." : "No other saved artworks to combine."}
                </Text>
              ) : null}
              {matches.map((target) => (
                <GalleryButton
                  key={target.localId}
                  label={`${target.title} · ${target.artist}`}
                  contentAlignment="leading"
                  fullWidth
                  maskInReplay
                  busy={mergingInto === target.localId}
                  busyLabel="Combining artworks…"
                  disabled={busy}
                  onPress={() =>
                    Alert.alert(
                      "Combine these artworks?",
                      `Move all photos and visit links into “${target.title}”. The duplicate artwork and its shared placements will be removed.`,
                      [
                        { text: "Cancel", style: "cancel" },
                        {
                          text: "Combine Artworks",
                          onPress: () => {
                            void merge(target);
                          },
                        },
                      ],
                    )
                  }
                />
              ))}
            </View>
          )}
        </View>
        {error && (
          <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
            {error}
          </Text>
        )}
      </SafeAreaScrollView>
    </>
  );
}
