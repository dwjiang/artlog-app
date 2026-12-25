import { router, Stack, useLocalSearchParams, useNavigation } from "expo-router";
import { useEffect, useState } from "react";
import { StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ActionStack } from "@/components/action-stack";
import { EmptyState, SearchEmptyState } from "@/components/empty-state";
import { EmptyFrames, EmptyTicket } from "@/components/empty-state-art";
import { ListRow } from "@/components/list-row";
import { ListSkeleton } from "@/components/loading-skeleton";
import { SafeAreaFlatList } from "@/components/safe-area-scroll";
import { SearchField } from "@/components/search-field";
import { SocialState, StateScreen } from "@/components/social/social-state";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, PinnedFooterBorder, Radius, Spacing } from "@/constants/theme";
import { linkArtworkVisits, linkArtworksVisit, selectArtworkEncounters } from "@/db/repos/artwork-album";
import { listSavedWorks } from "@/db/repos/saved-works";
import { listVisits } from "@/db/repos/visits";
import { useLiveQuery } from "@/db/use-live-query";
import { useLocalOwner } from "@/lib/account/owner-store";
import { cropSyncing } from "@/lib/account/photo-sync";
import { formatVisitDate } from "@/lib/journal/history";
import { matchesSearch } from "@/lib/journal/query";
import { reportError } from "@/lib/observability";
import { useHorizontalSafeAreaPadding } from "@/lib/ui/safe-area";
import { showErrorToast, showToast } from "@/lib/ui/toast";
import { normalizeSearch } from "@/shared/journal/limits";

import { GalleryButton } from "./gallery-button";
import { SavedWorkImage } from "./saved-work-image";

type LinkSource = { kind: "artwork"; savedId: string } | { kind: "visit"; visitId: string };

export function LinkArtworkScreen() {
  const { savedId, visitId } = useLocalSearchParams<{
    savedId?: string;
    visitId?: string;
  }>();
  const owner = useLocalOwner();
  const [attempt, setAttempt] = useState(0);
  const source: LinkSource | null =
    savedId && !visitId ? { kind: "artwork", savedId } : visitId && !savedId ? { kind: "visit", visitId } : null;
  return source ? (
    <LinkPicker
      key={`${owner}:${savedId ?? ""}:${visitId ?? ""}:${attempt}`}
      owner={owner}
      source={source}
      onRetry={() => setAttempt((value) => value + 1)}
    />
  ) : (
    <LinkUnavailable />
  );
}

function LinkUnavailable() {
  return (
    <StateScreen>
      <SocialState
        title="Link unavailable."
        detail="Open an artwork or visit before linking."
        action="Go back"
        onAction={() => router.back()}
      />
    </StateScreen>
  );
}

function LinkPicker({ owner, source, onRetry }: { owner: string; source: LinkSource; onRetry: () => void }) {
  const savedId = source.kind === "artwork" ? source.savedId : undefined;
  const visitId = source.kind === "visit" ? source.visitId : undefined;
  const works = useLiveQuery(listSavedWorks(owner), [owner]);
  const visits = useLiveQuery(listVisits(owner), [owner]);
  const encounters = useLiveQuery(selectArtworkEncounters(owner), [owner]);
  const queryError = works.error ?? visits.error ?? encounters.error;
  useEffect(() => {
    if (queryError) reportError(queryError, "collection.link-options.load");
  }, [queryError]);
  const [search, setSearch] = useState("");
  const { bottom } = useSafeAreaInsets();
  const footerPadding = useHorizontalSafeAreaPadding(styles.footer);
  const [selected, setSelected] = useState<string[]>([]);
  const destination = visits.data.find((visit) => visit.localId === visitId && visit.owner === owner);
  const clearSearch = () => setSearch("");
  const rows = savedId
    ? visits.data
        .filter((row) => row.owner === owner)
        .map((row) => ({
          id: row.localId,
          title: row.venueName,
          subtitle: formatVisitDate(row.visitedOn),
          path: null,
          syncing: null,
        }))
    : works.data
        .filter((row) => row.owner === owner)
        .map((row) => ({
          id: row.localId,
          title: row.title,
          subtitle: row.artist,
          path: row.cropPath,
          syncing: cropSyncing(row),
        }));
  const term = normalizeSearch(search);
  const filtered = rows.filter((row) => matchesSearch([row.title, row.subtitle], term));
  const query = savedId ? visits : works;
  // Sync can remove a selected row before Link is pressed; only rows still listed are linked.
  const chosen = selected.filter((id) => rows.some((row) => row.id === id));
  const noun = savedId ? (chosen.length === 1 ? "visit" : "visits") : chosen.length === 1 ? "artwork" : "artworks";
  const navigation = useNavigation();
  const linkSelection = (ids: string[]) => {
    try {
      if (source.kind === "visit") linkArtworksVisit(ids, source.visitId, owner);
      else linkArtworkVisits(source.savedId, ids, owner);
      const linkedNoun = savedId ? (ids.length === 1 ? "visit" : "visits") : ids.length === 1 ? "artwork" : "artworks";
      showToast(`${ids.length} ${linkedNoun} linked.`);
      // The error toast outlives the screen, so its Retry can arrive after the person has gone elsewhere.
      if (!navigation.isFocused()) return;
      if (source.kind === "visit") {
        router.dismissTo({
          pathname: "/journal/[visitId]",
          params: { visitId: source.visitId },
        });
      } else {
        router.dismissTo({
          pathname: "/saved/[savedId]",
          params: { savedId: source.savedId },
        });
      }
    } catch (cause) {
      reportError(cause, "collection.visit.link");
      showErrorToast("Couldn’t link your selection.", () => linkSelection(ids));
    }
  };
  const sourceQuery = savedId ? works : visits;
  const sourceFound = savedId
    ? works.data.some((row) => row.owner === owner && row.localId === savedId)
    : destination !== undefined;
  if (sourceQuery.updatedAt && !sourceFound) return <LinkUnavailable />;
  return (
    <>
      <Stack.Screen options={{ title: savedId ? "Link a Visit" : "Link Artworks" }} />
      <SafeAreaFlatList
        style={{ backgroundColor: Gallery.groupedBackground }}
        contentInsetAdjustmentBehavior="automatic"
        bounces={filtered.length > 0}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={{
          paddingHorizontal: Spacing.three,
          paddingBottom: filtered.length > 0 ? Spacing.five : 0,
        }}
        data={filtered}
        keyExtractor={(row) => row.id}
        ListHeaderComponent={
          <View style={{ gap: 10, paddingVertical: 14 }}>
            {!savedId && (
              <Text style={{ color: Gallery.muted }}>
                {destination
                  ? `${destination.venueName} · ${formatVisitDate(destination.visitedOn)}`
                  : "Opening visit…"}
              </Text>
            )}
            {rows.length > 0 && (
              <SearchField
                variant="grouped"
                value={search}
                label={savedId ? "Search visits" : "Search artworks"}
                showLabel={false}
                onChange={setSearch}
                onClear={clearSearch}
              />
            )}
            {rows.length > 0 && (
              <Text style={{ color: Gallery.muted, fontSize: 13, lineHeight: 20 }}>
                Linking doesn’t copy or share photos.
              </Text>
            )}
            {savedId && rows.length > 0 && (
              <GalleryButton
                label="Add a new visit"
                icon="plus"
                onPress={() =>
                  router.push({
                    pathname: "/visit-create",
                    params: { savedId },
                  })
                }
              />
            )}
          </View>
        }
        renderItem={({ item: row, index }) => {
          const work = savedId ?? row.id;
          const visit = visitId ?? row.id;
          const linked = encounters.data.some(
            (entry) => entry.owner === owner && entry.savedLocalId === work && entry.visitLocalId === visit,
          );
          return (
            <ListRow
              title={row.title}
              query={search}
              subtitle={linked ? `${row.subtitle} · Linked` : row.subtitle}
              leading={
                !savedId && (
                  <SavedWorkImage
                    path={row.path}
                    syncing={row.syncing}
                    title={row.title}
                    contain
                    style={{ width: 56, height: 56, borderRadius: Radius.thumbnail }}
                  />
                )
              }
              accessibilityRole="checkbox"
              accessibilityLabel={`${linked ? "Linked: " : "Select "}${row.title}`}
              accessory="toggle"
              selected={linked || selected.includes(row.id)}
              disabled={linked}
              first={index === 0}
              last={index === filtered.length - 1}
              onPress={() => {
                setSelected((ids) => (ids.includes(row.id) ? ids.filter((id) => id !== row.id) : [...ids, row.id]));
              }}
            />
          );
        }}
        ListEmptyComponent={
          query.error || encounters.error ? (
            <SocialState title="Couldn’t load your collection." action="Try again" onAction={onRetry} />
          ) : !query.updatedAt && rows.length === 0 ? (
            <ListSkeleton label={savedId ? "Loading visits…" : "Loading artworks…"} card />
          ) : search.trim() ? (
            <SearchEmptyState
              title="No matches."
              detail={savedId ? "Try a museum or visit date." : "Try another title or artist."}
              onClear={clearSearch}
            />
          ) : (
            <EmptyState
              inset={false}
              title={savedId ? "No visits to link." : "No artworks to link."}
              detail={
                savedId
                  ? "Add a museum visit, then link this artwork to it."
                  : "Scan an artwork to save it to this visit."
              }
              visual={savedId ? <EmptyTicket /> : <EmptyFrames />}
            >
              <ActionStack textActions={<GalleryButton label="Not Now" fullWidth onPress={() => router.back()} />}>
                <GalleryButton
                  label={savedId ? "Add visit" : "Scan artwork"}
                  variant="filled"
                  fullWidth
                  onPress={() => {
                    if (savedId) {
                      router.push({
                        pathname: "/visit-create",
                        params: { savedId },
                      });
                    } else {
                      router.dismissTo({ pathname: "/scan", params: { visitId } });
                    }
                  }}
                />
              </ActionStack>
            </EmptyState>
          )
        }
      />
      {rows.length > 0 && (
        <View style={[styles.footer, footerPadding, { paddingBottom: Math.max(bottom, Spacing.three) }]}>
          <GalleryButton
            label={`Link ${chosen.length > 0 ? chosen.length : ""} ${noun}`.replace("  ", " ")}
            variant="filled"
            fullWidth
            disabled={chosen.length === 0}
            onPress={() => linkSelection(chosen)}
          />
        </View>
      )}
    </>
  );
}

const styles = StyleSheet.create({
  footer: { padding: Spacing.three, backgroundColor: Gallery.groupedBackground, ...PinnedFooterBorder },
});
