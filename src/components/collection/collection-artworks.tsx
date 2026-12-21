import { Host, Icon } from "@expo/ui";
import { contentShape, frame, shapes } from "@expo/ui/swift-ui/modifiers";
import { Link, router } from "expo-router";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { View, useWindowDimensions, type ViewStyle } from "react-native";

import { NativeChoiceMenu } from "@/components/choice-menu";
import { SearchEmptyState } from "@/components/empty-state";
import { CollectionEmptyState } from "@/components/guest/collection-empty-state";
import { VisitSkeleton } from "@/components/loading-skeleton";
import { MotionPressable } from "@/components/motion-pressable";
import { SafeAreaFlatList } from "@/components/safe-area-scroll";
import { SocialState } from "@/components/social/social-state";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, Spacing } from "@/constants/theme";
import type { SavedWork } from "@/db/schema";
import { signInRoute } from "@/lib/account/sign-in-context";
import { filterWorks } from "@/lib/collection/search";
import type { useCollectionData } from "@/lib/collection/use-collection-data";
import { addBreadcrumb } from "@/lib/observability";
import { sectionWorksByArtist } from "@/lib/wall/artwork-library";
import { useCollectionWall } from "@/lib/wall/use-collection-wall";
import { useWallFocusRefresh } from "@/lib/wall/use-wall-focus-refresh";

import {
  ArtworkGridContent,
  ArtworkSearch,
  ArtworkTotal,
  artworkGridGap,
  useArtworkGrid,
  useArtworkPhoto,
} from "./artwork-grid";
import { GalleryButton } from "./gallery-button";
import { savedWorkActions } from "./saved-work-actions";
import { SavedWorkImage } from "./saved-work-image";
import { WorkLink } from "./work-link";

type Work = ReturnType<typeof useCollectionData>["works"][number];
type Row = { key: string; kind: "artist"; title: string } | { key: string; kind: "works"; works: Work[] };

export function CollectionArtworks({
  works,
  loading,
  error,
  onRetry,
}: Pick<ReturnType<typeof useCollectionData>, "works" | "loading" | "error"> & {
  onRetry?: () => void;
}) {
  const wall = useCollectionWall(works);
  const { columns, tileWidth } = useArtworkGrid();
  const [search, setSearch] = useState("");
  const [sort, setSort] = useState<"recent" | "artist">("recent");
  useWallFocusRefresh(wall);
  const filtered = filterWorks(works, search);
  const filtering = search.trim().length > 0;
  const results =
    filtered.length === 0 ? "0" : filtered.length < 25 ? "1-24" : filtered.length < 100 ? "25-99" : "100+";
  const layoutBreadcrumbs = useRef(0);
  useEffect(() => {
    if (loading || error || layoutBreadcrumbs.current >= 12) return;
    layoutBreadcrumbs.current += 1;
    addBreadcrumb("collection.artworks.layout", { sort, filtering, results, columns });
  }, [sort, filtering, results, columns, loading, error]);
  const rows: Row[] = [];
  function addWorks(items: Work[]) {
    for (let index = 0; index < items.length; index += columns) {
      const group = items.slice(index, index + columns);
      rows.push({
        key: `works:${group[0].localId}`,
        kind: "works",
        works: group,
      });
    }
  }
  const initialLoading = loading && !error && works.length === 0;
  if (sort === "artist") {
    for (const section of sectionWorksByArtist(filtered, columns)) {
      if (section.title) rows.push({ key: `artist:${section.key}`, kind: "artist", title: section.title });
      addWorks(section.data);
    }
  } else {
    addWorks([...filtered].sort((a, b) => b.savedAt - a.savedAt || a.localId.localeCompare(b.localId)));
  }
  const empty = initialLoading ? (
    <VisitSkeleton heading={false} label="Opening collection…" />
  ) : filtered.length > 0 ? undefined : error ? (
    <SocialState
      title="Couldn’t load your collection."
      detail="Your saved collection is still on this iPhone. Try opening it again."
      action={onRetry ? "Try again" : undefined}
      onAction={onRetry}
    />
  ) : search.trim() ? (
    <SearchEmptyState
      title="No artworks found."
      detail="Try another title, artist, date, or place."
      clearLabel="Reset search"
      onClear={() => setSearch("")}
    />
  ) : (
    <CollectionEmptyState kind="artworks" />
  );
  return (
    <SafeAreaFlatList
      style={{ flex: 1, backgroundColor: Gallery.groupedBackground }}
      data={rows}
      keyExtractor={(row) => row.key}
      contentInsetAdjustmentBehavior="automatic"
      bounces={!empty}
      automaticallyAdjustKeyboardInsets
      keyboardDismissMode="on-drag"
      keyboardShouldPersistTaps="handled"
      contentContainerStyle={{ paddingBottom: empty ? 0 : 28 }}
      ListHeaderComponent={
        <View style={{ paddingHorizontal: Spacing.three }}>
          <ArtworkSearch
            search={search}
            onChange={setSearch}
            placeholder="Title, artist, date or place"
            active={sort !== "recent"}
          >
            <Host matchContents colorScheme="light" ignoreSafeArea="all">
              <NativeChoiceMenu
                label="Sort by"
                value={sort}
                onChange={setSort}
                options={[
                  { value: "recent", label: "Recently Saved" },
                  { value: "artist", label: "Artist" },
                ]}
              >
                <Icon
                  name="arrow.up.arrow.down"
                  size={20}
                  color={sort === "recent" ? Gallery.accent : Gallery.surface}
                  modifiers={[frame({ width: 46, height: 46 }), contentShape(shapes.circle())]}
                />
              </NativeChoiceMenu>
            </Host>
          </ArtworkSearch>
        </View>
      }
      ListFooterComponent={
        <>
          {empty}
          <ArtworkTotal count={filtered.length} />
          {!wall.signedIn && works.length > 0 && (
            <View
              style={{
                padding: Spacing.three,
                gap: 6,
                borderTopWidth: 0.5,
                borderColor: Gallery.softBorder,
              }}
            >
              <Text style={{ color: Gallery.muted, fontSize: 13 }}>
                Sign in to share your wall and connect with friends.
              </Text>
              <GalleryButton label="Sign in" onPress={() => router.push(signInRoute("wall"))} />
            </View>
          )}
        </>
      }
      renderItem={({ item }) => {
        if (item.kind === "artist") {
          return (
            <Text
              variant="section"
              accessibilityRole="header"
              style={{
                paddingHorizontal: Spacing.three,
                paddingVertical: 12,
                color: Gallery.ink,
              }}
            >
              {item.title}
            </Text>
          );
        }
        return (
          <View
            style={{
              flexDirection: "row",
              gap: artworkGridGap,
              paddingHorizontal: Spacing.three,
              paddingBottom: 22,
            }}
          >
            {item.works.map((work) => (
              <ArtworkTile
                key={work.localId}
                work={work}
                width={tileWidth}
                menu
                hung={!!wall.draft?.items.some((piece) => piece.saveLocalId === work.localId)}
              />
            ))}
          </View>
        );
      }}
    />
  );
}

/** A saved work in a grid: your photo, title and artist, opening the saved page. */
export function ArtworkTile({
  work,
  width,
  hung = false,
  menu = false,
}: {
  work: Pick<SavedWork, "localId" | "owner" | "title" | "artist" | "cropPath" | "cropStorageId">;
  width: number;
  hung?: boolean;
  /** A long press previews the photo with the saved page's actions. */
  menu?: boolean;
}) {
  const photo = useArtworkPhoto(work.cropPath, width);
  const style = { width, gap: Spacing.two };
  const content = <ArtworkGridContent work={work} photo={photo} status={hung ? "On your wall" : undefined} />;
  return menu ? (
    // Link lays out its native menu beside its trigger; keep both inside one grid cell.
    <View style={{ width }}>
      <WorkMenuLink work={work} aspect={photo.aspect} style={style}>
        {content}
      </WorkMenuLink>
    </View>
  ) : (
    <WorkLink work={work} style={style}>
      {content}
    </WorkLink>
  );
}

// The preview shows the whole photo, as Photos does, leaving the menu room below it.
const PREVIEW_MAX_HEIGHT = 0.55;

function WorkMenuLink({
  work,
  aspect,
  style,
  children,
}: {
  work: Pick<SavedWork, "localId" | "owner" | "title" | "artist" | "cropPath">;
  aspect: number;
  style: ViewStyle;
  children: ReactNode;
}) {
  const window = useWindowDimensions();
  const { share, edits, remove } = savedWorkActions(work);
  const actions = [share, ...edits, remove].filter((action) => !action.disabled);
  const previewWidth = Math.min(window.width, window.height * PREVIEW_MAX_HEIGHT * aspect);
  const preview = { width: previewWidth, height: previewWidth / aspect };
  return (
    <Link href={{ pathname: "/saved/[savedId]", params: { savedId: work.localId } }} asChild>
      <Link.Trigger>
        <MotionPressable
          accessibilityRole="button"
          accessibilityLabel={`${work.title}, ${work.artist}`}
          accessibilityActions={actions.map(({ name, label }) => ({ name, label }))}
          onAccessibilityAction={({ nativeEvent }) =>
            actions.find((action) => action.name === nativeEvent.actionName)?.run()
          }
          style={style}
        >
          {children}
        </MotionPressable>
      </Link.Trigger>
      {work.cropPath ? (
        <Link.Preview style={preview}>
          <SavedWorkImage contain path={work.cropPath} title={work.title} style={preview} />
        </Link.Preview>
      ) : null}
      <Link.Menu>
        {[share, ...edits].map((action) => (
          <Link.MenuAction key={action.name} icon={action.icon} disabled={action.disabled} onPress={action.run}>
            {action.label}
          </Link.MenuAction>
        ))}
        <Link.Menu inline>
          <Link.MenuAction icon={remove.icon} destructive onPress={remove.run}>
            {remove.label}
          </Link.MenuAction>
        </Link.Menu>
      </Link.Menu>
    </Link>
  );
}
