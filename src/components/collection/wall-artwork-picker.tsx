import { Image } from "expo-image";
import { StatusBar } from "expo-status-bar";
import { useEffect, useMemo, useRef, useState } from "react";
import { FlatList, Keyboard, KeyboardAvoidingView, StyleSheet, View, useWindowDimensions } from "react-native";
import { SafeAreaProvider, useSafeAreaInsets } from "react-native-safe-area-context";

import { EmptyState, SearchEmptyState } from "@/components/empty-state";
import { LoadingRing } from "@/components/loading-ring";
import { Modal } from "@/components/modal";
import { MotionPressable } from "@/components/motion-pressable";
import { PopOnTurnOn } from "@/components/pop-on-turn-on";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, PinnedFooterBorder, Radius, Spacing } from "@/constants/theme";
import type { SavedWork } from "@/db/schema";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { playToggleHaptic } from "@/lib/ui/haptics";
import { useHorizontalSafeAreaPadding } from "@/lib/ui/safe-area";
import { useLandscape } from "@/lib/ui/use-landscape";
import {
  canHangArtwork,
  libraryArtworks,
  matchingLibraryArtworks,
  type LibraryVisit,
} from "@/lib/wall/artwork-library";
import { LIMITS } from "@/shared/journal/limits";
import type { WallPiece } from "@/shared/wall/arrangement";

import {
  ArtworkGridContent,
  ArtworkSearch,
  ArtworkTotal,
  artworkCount,
  artworkGridGap,
  useArtworkGrid,
  useArtworkPhoto,
} from "./artwork-grid";
import { GalleryButton } from "./gallery-button";
import { GalleryIconButton } from "./gallery-icon-button";
import { SavedWorkImage } from "./saved-work-image";
import { artworkFilterSummary, defaultFilters, WallArtworkFilters, type ArtworkFilters } from "./wall-artwork-filters";

type WallArtworkPickerProps = {
  works: SavedWork[];
  visits?: LibraryVisit[];
  pieces: WallPiece[];
  selectedIds: string[];
  count: number;
  signedIn: boolean;
  disabled: boolean;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  onChange: (ids: string[]) => void;
  onDismiss: () => void;
  onAdd: () => void;
};

export function WallArtworkPicker(props: WallArtworkPickerProps) {
  const reduced = useReducedMotion();
  return (
    <Modal animationType={reduced ? "fade" : "slide"} presentationStyle="fullScreen" onRequestClose={props.onDismiss}>
      <StatusBar style="dark" />
      <SafeAreaProvider>
        <PickerContent {...props} />
      </SafeAreaProvider>
    </Modal>
  );
}

function PickerContent({
  works,
  visits = [],
  pieces,
  selectedIds,
  count,
  signedIn,
  disabled,
  loading = false,
  error,
  onRetry,
  onChange,
  onDismiss,
  onAdd,
}: WallArtworkPickerProps) {
  const { fontScale } = useWindowDimensions();
  // In landscape the filters scroll with the artworks; the footer shares a row when text size leaves room.
  const landscape = useLandscape();
  const { columns, tileWidth } = useArtworkGrid();
  const compact = landscape || fontScale >= 1.5;
  const insets = useSafeAreaInsets();
  const gutter = useHorizontalSafeAreaPadding(styles.gutter);
  const [search, setSearch] = useState("");
  const [filters, setFilters] = useState(defaultFilters);
  const [filterOpen, setFilterOpen] = useState(false);
  const [review, setReview] = useState(false);
  const list = useRef<FlatList<SavedWork>>(null);
  const hungIds = useMemo(() => new Set(pieces.map((piece) => piece.saveLocalId ?? piece.localId)), [pieces]);
  const chosen = new Set(selectedIds);
  const selected = works.filter(
    (work) => chosen.has(work.localId) && !hungIds.has(work.localId) && canHangArtwork(work, signedIn),
  );
  const atLimit = count + selected.length >= LIMITS.wallItems;
  const showSelection = selected.length > 0 || atLimit;
  const inlineFooter = landscape && fontScale <= 1.4 && showSelection;
  const validIds = selected.map((work) => work.localId);
  useEffect(() => {
    if (selectedIds.some((id) => !validIds.includes(id))) onChange(validIds);
  });
  function libraryFilter({ visitId, notOnWall }: ArtworkFilters) {
    const visit = visits.find((item) => item.localId === visitId);
    return { search, visit, notOnWall, hungIds };
  }
  const applied = libraryFilter(filters);
  const filtered = !filters.notOnWall || !!applied.visit || filters.sort !== "recent";
  const data = review ? selected : libraryArtworks(works, { ...applied, sort: filters.sort });
  useEffect(() => {
    list.current?.scrollToOffset({ offset: 0, animated: false });
  }, [search, filters, review]);
  const title = review ? "Selected Artworks" : "Add Artworks";
  const searchRow = !review && (
    <ArtworkSearch
      search={search}
      placeholder="Search title or artist"
      onChange={setSearch}
      disabled={disabled}
      maxLength={LIMITS.searchMax}
      active={filtered}
    >
      <GalleryIconButton
        label="Filter & Sort"
        value={artworkFilterSummary(filters, applied.visit)}
        icon="slider.horizontal.3"
        tone={filtered ? "surface" : "accent"}
        disabled={disabled}
        onPress={() => {
          Keyboard.dismiss();
          setFilterOpen(true);
        }}
      />
    </ArtworkSearch>
  );
  return (
    <KeyboardAvoidingView behavior="padding" style={[styles.screen, { paddingTop: insets.top }]}>
      <View style={[styles.header, gutter, compact && { paddingVertical: Spacing.two }]}>
        <View style={styles.back}>
          <GalleryButton
            label={review ? "Library" : "Wall"}
            icon="chevron.left"
            fullWidth={false}
            disabled={disabled}
            onPress={() => (review ? setReview(false) : onDismiss())}
          />
        </View>
        {compact && (
          <Text variant="section" accessibilityRole="header" style={{ flexShrink: 1 }}>
            {title}
          </Text>
        )}
      </View>
      {!compact && (
        <View style={gutter}>
          <Text variant="pageTitle" accessibilityRole="header" style={styles.title}>
            {title}
          </Text>
          {searchRow}
        </View>
      )}
      <FlatList
        ref={list}
        key={columns}
        data={data}
        numColumns={columns}
        keyExtractor={(item) => item.localId}
        style={{ flex: 1 }}
        bounces={data.length > 0}
        initialNumToRender={12}
        maxToRenderPerBatch={8}
        windowSize={5}
        keyboardDismissMode="on-drag"
        keyboardShouldPersistTaps="handled"
        contentContainerStyle={[gutter, { paddingBottom: Spacing.content }]}
        columnWrapperStyle={columns > 1 ? { gap: artworkGridGap } : undefined}
        ListHeaderComponent={compact && searchRow ? searchRow : undefined}
        renderItem={({ item }) => {
          const hung = hungIds.has(item.localId);
          const checked = hung || chosen.has(item.localId);
          const syncing = !canHangArtwork(item, signedIn);
          return (
            <ArtworkOption
              work={item}
              width={tileWidth}
              hung={hung}
              checked={checked}
              syncing={syncing}
              disabled={disabled || (!checked && atLimit)}
              onPress={() => {
                playToggleHaptic(!checked);
                onChange(checked ? selectedIds.filter((id) => id !== item.localId) : [...selectedIds, item.localId]);
              }}
            />
          );
        }}
        ListEmptyComponent={
          loading || error ? undefined : review ? (
            <EmptyState title="No artworks selected." detail="Go back to the library to choose artworks." />
          ) : works.length === 0 ? (
            <EmptyState title="No saved artworks yet." detail="Save an artwork to add it to your wall." />
          ) : !search && !filtered ? (
            <EmptyState title="Everything’s on your wall." detail="Your saved artworks are already on display.">
              <GalleryButton
                label="Show all artworks"
                fullWidth
                variant="filled"
                onPress={() => setFilters({ ...filters, notOnWall: false })}
              />
            </EmptyState>
          ) : (
            <SearchEmptyState
              title="No artworks found."
              detail="Try another search or a different filter."
              clearLabel="Reset search and filters"
              onClear={() => {
                setSearch("");
                setFilters(defaultFilters);
              }}
            />
          )
        }
        ListFooterComponent={
          <>
            {!review && !loading && !error && <ArtworkTotal count={data.length} />}
            {loading && <LoadingRing accessibilityLabel="Loading artworks" />}
            {error && (
              <View>
                <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
                  {error}
                </Text>
                {onRetry && <GalleryButton label="Try again" disabled={disabled} onPress={onRetry} />}
              </View>
            )}
          </>
        }
      />
      <View
        style={[
          styles.footer,
          inlineFooter && styles.footerRow,
          gutter,
          { paddingBottom: Math.max(insets.bottom, Spacing.three) },
        ]}
      >
        {showSelection && (
          <View style={[styles.selection, inlineFooter && { flex: 1 }]}>
            {selected.length > 0 && (
              <View style={styles.selectionRow}>
                {review ? (
                  <Text variant="secondary" style={{ fontWeight: "600" }}>
                    {selected.length} selected
                  </Text>
                ) : (
                  <MotionPressable
                    accessibilityRole="button"
                    accessibilityLabel="Review selected artworks"
                    disabled={disabled}
                    style={styles.review}
                    onPress={() => {
                      Keyboard.dismiss();
                      setReview(true);
                    }}
                  >
                    <View style={{ flexDirection: "row" }}>
                      {selected.slice(0, 3).map((work, index) => (
                        <View key={work.localId} style={[styles.thumbnail, index > 0 && { marginLeft: -9 }]}>
                          <SavedWorkImage path={work.cropPath} title={work.title} style={{ width: 26, height: 30 }} />
                        </View>
                      ))}
                    </View>
                    <Text variant="secondary" style={{ color: Gallery.accent, fontWeight: "600" }}>
                      Review
                    </Text>
                    <Image source="sf:chevron.right" tintColor={Gallery.accent} style={{ width: 12, height: 12 }} />
                  </MotionPressable>
                )}
                <GalleryButton
                  label="Clear"
                  accessibilityLabel="Clear selection"
                  tone="ink"
                  size="compact"
                  fullWidth={false}
                  disabled={disabled}
                  onPress={() => onChange([])}
                />
              </View>
            )}
            {atLimit && (
              <Text variant="metadata" themeColor="textSecondary">
                Your wall holds up to {LIMITS.wallItems} artworks.
              </Text>
            )}
            {signedIn && selected.length > 0 && (
              <Text variant="metadata" themeColor="textSecondary">
                Selected photos will appear on your public wall.
              </Text>
            )}
          </View>
        )}
        {/* The SwiftUI host's sizing mode is fixed on mount. */}
        <GalleryButton
          key={inlineFooter ? "beside" : "below"}
          label={selected.length > 0 ? `Add ${selected.length} to Wall` : "Add to Wall"}
          accessibilityLabel={
            selected.length > 0 ? `Add ${artworkCount(selected.length)} to wall` : "Add artworks to wall"
          }
          fullWidth={!inlineFooter}
          variant="filled"
          disabled={selected.length === 0 || disabled}
          busy={disabled && selected.length > 0}
          busyLabel="Adding artworks"
          onPress={() => {
            Keyboard.dismiss();
            onAdd();
          }}
        />
      </View>
      {filterOpen && (
        <WallArtworkFilters
          visits={visits}
          filters={filters}
          countMatches={(draft) => matchingLibraryArtworks(works, libraryFilter(draft)).length}
          onDismiss={() => setFilterOpen(false)}
          onApply={(draft) => {
            setFilters(draft);
            setFilterOpen(false);
          }}
        />
      )}
    </KeyboardAvoidingView>
  );
}

function ArtworkOption({
  work,
  width,
  hung,
  checked,
  syncing,
  disabled,
  onPress,
}: {
  work: SavedWork;
  width: number;
  hung: boolean;
  checked: boolean;
  syncing: boolean;
  disabled: boolean;
  onPress: () => void;
}) {
  const photo = useArtworkPhoto(work.cropPath, width);
  const unavailable = hung || syncing || disabled;
  return (
    <MotionPressable
      accessibilityRole="checkbox"
      accessibilityLabel={work.title}
      accessibilityHint={hung ? "Already on your wall" : syncing ? "Available after syncing" : work.artist}
      accessibilityState={{ checked, disabled: unavailable }}
      disabled={unavailable}
      onPress={onPress}
      style={[styles.card, { width }]}
    >
      <ArtworkGridContent
        work={work}
        photo={photo}
        status={hung ? "On your wall" : syncing ? "Syncing artwork…" : undefined}
      >
        {checked && !hung && <View style={styles.outline} />}
        <PopOnTurnOn
          on={checked}
          dipOnTurnOff
          style={[styles.check, checked && styles.checkSelected, hung && { backgroundColor: Gallery.muted }]}
        >
          {checked && <Image source="sf:checkmark" style={{ width: 12, height: 12 }} tintColor={Gallery.paper} />}
        </PopOnTurnOn>
      </ArtworkGridContent>
    </MotionPressable>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Gallery.groupedBackground },
  header: { flexDirection: "row", alignItems: "center", gap: Spacing.three, minHeight: 56 },
  back: { backgroundColor: Gallery.surface, borderRadius: Radius.full, paddingHorizontal: Spacing.compact },
  title: { marginTop: Spacing.one, marginBottom: Spacing.two },
  gutter: { paddingHorizontal: Spacing.three },
  card: { gap: Spacing.two, marginBottom: 22 },
  outline: { position: "absolute", inset: -4, borderWidth: 2, borderColor: Gallery.accent },
  check: {
    position: "absolute",
    top: Spacing.two,
    right: Spacing.two,
    width: 24,
    height: 24,
    borderRadius: Radius.full,
    borderWidth: 1,
    borderColor: Gallery.surface,
    backgroundColor: Gallery.paper,
    alignItems: "center",
    justifyContent: "center",
  },
  checkSelected: { backgroundColor: Gallery.accent, borderColor: Gallery.surface },
  footer: {
    backgroundColor: Gallery.surface,
    paddingTop: Spacing.two,
    gap: Spacing.two,
    ...PinnedFooterBorder,
  },
  footerRow: { flexDirection: "row", alignItems: "center", gap: Spacing.content },
  selection: { gap: Spacing.two },
  selectionRow: {
    flexDirection: "row",
    flexWrap: "wrap",
    alignItems: "center",
    justifyContent: "space-between",
    minHeight: 44,
  },
  review: { flexDirection: "row", alignItems: "center", minHeight: 44, gap: Spacing.two },
  thumbnail: { borderWidth: 2, borderColor: Gallery.surface },
});
