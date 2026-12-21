import { BottomSheet, RNHostView } from "@expo/ui";
import { Image } from "expo-image";
import { useState } from "react";
import { FlatList, ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";

import { GalleryButton } from "@/components/collection/gallery-button";
import { GalleryIconButton } from "@/components/collection/gallery-icon-button";
import { NativeSegmentedPicker } from "@/components/collection/native-segmented-picker";
import { SavedWorkImage } from "@/components/collection/saved-work-image";
import { EmptyState } from "@/components/empty-state";
import { LoadingRing } from "@/components/loading-ring";
import { SafeAreaScrollView } from "@/components/safe-area-scroll";
import { SettingsGroup } from "@/components/settings/settings-group";
import { CloseButton } from "@/components/sheet-controls";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery, GroupedPanel, PanelLayout, PinnedFooterBorder, Spacing } from "@/constants/theme";
import { useFittedSheetHeight } from "@/hooks/use-fitted-sheet";
import { formatVisitDate } from "@/lib/journal/history";
import { useSafeAreaWidth } from "@/lib/ui/safe-area";
import { useWidgetCollection } from "@/lib/widgets/widget-provider";
import { currentWidgetIndex } from "@/lib/widgets/widget-publisher";
import { widgetCaptions, widgetColors, widgetFrames, type WidgetSize } from "@/lib/widgets/widget-settings";

import { WidgetSettingRow, WidgetTile } from "./widget-controls";
import { WidgetFrameSample, WidgetPreview } from "./widget-preview";
import { WidgetSetupGuide } from "./widget-setup-guide";

const MAX_WIDGET_WIDTH = 420;
const FRAME_GAP = 6;

type Sheet = "source" | "visit" | "artwork" | "caption" | "frame" | "color" | "help";
const sheetTitles: Record<Sheet, string> = {
  source: "Artwork Source",
  visit: "Choose a Visit",
  artwork: "Choose One Artwork",
  caption: "Caption",
  frame: "Painting Frame",
  color: "Widget Color",
  help: "Add to Home Screen",
};

export function WidgetsScreen() {
  const collection = useWidgetCollection();
  const { preferences, update, prepared, artworks, allArtworks, visits, encounters, loading, syncing, error, retry } =
    collection;
  const { fontScale } = useWindowDimensions();
  const width = useSafeAreaWidth();
  const [size, setSize] = useState<WidgetSize>("medium");
  const [sheet, setSheet] = useState<Sheet>("source");
  const [presented, setPresented] = useState(false);
  const fitted = useFittedSheetHeight();
  const [sheetWidth, setSheetWidth] = useState(width);
  const contentWidth = Math.min(width - 2 * PanelLayout.paddingHorizontal, MAX_WIDGET_WIDTH);
  const pickerWidth = Math.min(sheetWidth - 2 * PanelLayout.paddingHorizontal, MAX_WIDGET_WIDTH);
  const optionsWidth = pickerWidth - 2 * GroupedPanel.padding;
  const colorColumns = fontScale > 1.2 ? 2 : 3;
  const colorTileWidth = Math.floor((optionsWidth - Spacing.compact * (colorColumns - 1)) / colorColumns);
  const frameTileWidth = Math.max(
    54 * Math.max(1, fontScale),
    Math.floor((optionsWidth - (widgetFrames.length - 1) * FRAME_GAP) / widgetFrames.length),
  );
  const stackPicker = contentWidth < 320 || fontScale > 1.2;
  const artwork = prepared[currentWidgetIndex(prepared.length)];
  const color = widgetColors.find((option) => option.value === preferences.color)!;
  const finish = widgetFrames.find((option) => option.value === preferences.frame)!;
  const caption = widgetCaptions.find((option) => option.value === preferences.caption)!;
  const { source } = preferences;
  const selectedVisit =
    source.kind === "visit" && !collection.sourceUnavailable
      ? visits.find((visit) => visit.localId === source.id)
      : undefined;
  const selectedArtwork = source.kind === "artwork" ? allArtworks.find((art) => art.id === source.id) : undefined;
  const sourceDescription =
    preferences.source.kind === "collection"
      ? `Whole collection · ${allArtworks.length} ${allArtworks.length === 1 ? "artwork" : "artworks"}`
      : preferences.source.kind === "visit"
        ? `A visit · ${selectedVisit?.venueName ?? "Visit unavailable"}`
        : `One artwork · ${selectedArtwork?.title ?? "Artwork unavailable"}`;
  const hasParent = sheet === "visit" || sheet === "artwork";
  const pickers = sheet === "caption" || sheet === "frame" || sheet === "color";
  const open = (value: Sheet) => {
    setSheet(value);
    setPresented(true);
  };
  const close = () => setPresented(false);
  const preview = (previewSize: WidgetSize, previewWidth: number) => {
    const mediumHeight = (previewWidth * 158) / 334;
    return (
      <View
        style={{
          alignItems: "center",
          minHeight: mediumHeight,
          justifyContent: "center",
        }}
      >
        <WidgetPreview
          artwork={artwork}
          settings={preferences}
          size={previewSize}
          width={previewSize === "medium" ? previewWidth : mediumHeight}
        />
      </View>
    );
  };
  const visitOptions = visits
    .map((visit) => ({
      visit,
      works: allArtworks.filter((art) =>
        encounters.some(
          (encounter) =>
            encounter.deletedAt === null
            && encounter.visitLocalId === visit.localId
            && encounter.savedLocalId === art.id,
        ),
      ),
    }))
    .filter((option) => option.works.length > 0);

  return (
    <>
      <SafeAreaScrollView
        style={{ flex: 1, backgroundColor: Gallery.groupedBackground }}
        contentInsetAdjustmentBehavior="automatic"
        contentContainerStyle={{
          paddingHorizontal: PanelLayout.paddingHorizontal,
          paddingTop: Spacing.two,
          paddingBottom: 32,
          alignItems: "center",
        }}
      >
        <View style={{ width: contentWidth }}>
          <View style={{ marginBottom: 16 }}>{preview(size, contentWidth)}</View>
          <SettingsGroup>
            <View
              style={{
                flexDirection: stackPicker ? "column" : "row",
                justifyContent: "space-between",
                alignItems: stackPicker ? "stretch" : "center",
                gap: 12,
                paddingVertical: 14,
              }}
            >
              <Text style={{ fontSize: 15, fontWeight: "600" }}>Preview size</Text>
              <View style={{ width: stackPicker ? "100%" : 172 }}>
                <NativeSegmentedPicker
                  label="Preview size"
                  value={size}
                  onChange={setSize}
                  options={[
                    { value: "small", label: "Small" },
                    { value: "medium", label: "Medium" },
                  ]}
                />
              </View>
            </View>
            <WidgetSettingRow title="Artwork source" subtitle={sourceDescription} onPress={() => open("source")} />
            {size === "medium" && (
              <WidgetSettingRow title="Caption" subtitle={caption.name} onPress={() => open("caption")} />
            )}
            {size === "medium" && (
              <WidgetSettingRow
                title="Painting frame"
                detail={
                  finish.name
                  + (finish.value === "none" ? "" : ` · ${preferences.frameWidth === "slim" ? "Slim" : "Wide"}`)
                }
                onPress={() => open("frame")}
              />
            )}
            <WidgetSettingRow
              title="Widget color"
              detail={color.name}
              swatch={color.color}
              onPress={() => open("color")}
            />
          </SettingsGroup>
          {(loading || (syncing && !artwork && artworks.length > 0)) && (
            <View style={{ paddingTop: 12 }}>
              <LoadingRing accessibilityLabel="Preparing your widget" />
            </View>
          )}
          {!loading && !syncing && prepared.length === 0 && (
            <Text variant="secondary" themeColor="textSecondary" style={{ marginTop: 16 }}>
              {allArtworks.length === 0
                ? "Save a painting to see it in your widget."
                : "No photos are available for this source. Choose another artwork or visit."}
            </Text>
          )}
          {error && (
            <View style={{ gap: 8, paddingTop: 12 }}>
              <Text accessibilityRole="alert" style={{ color: Gallery.destructive }}>
                {error}
              </Text>
              <GalleryButton label="Retry" onPress={retry} />
            </View>
          )}
          <View style={{ paddingTop: 20 }}>
            <GalleryButton label="How to add the widget" variant="filled" fullWidth onPress={() => open("help")} />
          </View>
        </View>
      </SafeAreaScrollView>
      <BottomSheet
        isPresented={presented}
        onDismiss={close}
        containerColor={Gallery.groupedBackground}
        contentPadding={0}
        snapPoints={[fitted.height ? { height: fitted.height } : "half"]}
      >
        <RNHostView>
          <View
            onLayout={({ nativeEvent }) => {
              if (nativeEvent.layout.width > 0) setSheetWidth(nativeEvent.layout.width);
            }}
            style={{ height: fitted.height, backgroundColor: Gallery.groupedBackground }}
          >
            <View
              onLayout={fitted.onHeaderLayout}
              style={{
                paddingHorizontal: PanelLayout.paddingHorizontal,
                paddingTop: sheet === "help" ? 30 : 22,
                paddingBottom: 16,
              }}
            >
              <View style={{ flexDirection: "row", alignItems: "center", gap: 8 }}>
                {hasParent && (
                  <GalleryIconButton
                    label="Back to artwork source"
                    icon="chevron.left"
                    tone="accent"
                    onPress={() => setSheet("source")}
                  />
                )}
                <Text variant="display" accessibilityRole="header" style={{ flex: 1, fontSize: 29, lineHeight: 36 }}>
                  {sheetTitles[sheet]}
                </Text>
                {!hasParent && <CloseButton onPress={close} />}
              </View>
            </View>
            {sheet === "visit" ? (
              <FlatList
                data={visitOptions}
                keyExtractor={({ visit }) => visit.localId}
                alwaysBounceVertical={false}
                onContentSizeChange={fitted.onContentSizeChange}
                contentContainerStyle={styles.list}
                ListEmptyComponent={<EmptyState compact title="No visits with saved artwork yet." />}
                renderItem={({ item: { visit, works }, index }) => (
                  <WidgetSettingRow
                    group={{ first: index === 0, last: index === visitOptions.length - 1 }}
                    title={visit.venueName}
                    subtitle={`${formatVisitDate(visit.visitedOn)} · ${works.length} ${works.length === 1 ? "artwork" : "artworks"}`}
                    selected={preferences.source.kind === "visit" && preferences.source.id === visit.localId}
                    onPress={() => {
                      update({ source: { kind: "visit", id: visit.localId } });
                      close();
                    }}
                  >
                    <SavedWorkImage
                      path={works[0]?.paths[0] ?? null}
                      title={works[0]?.title ?? visit.venueName}
                      contain
                      style={{ width: 50, height: 64 }}
                    />
                  </WidgetSettingRow>
                )}
              />
            ) : sheet === "artwork" ? (
              <FlatList
                data={allArtworks}
                keyExtractor={(art) => art.id}
                alwaysBounceVertical={false}
                onContentSizeChange={fitted.onContentSizeChange}
                contentContainerStyle={styles.list}
                ListEmptyComponent={<EmptyState compact title="No saved artworks yet." />}
                renderItem={({ item: art, index }) => (
                  <WidgetSettingRow
                    group={{ first: index === 0, last: index === allArtworks.length - 1 }}
                    title={art.title}
                    subtitle={art.artist}
                    selected={preferences.source.kind === "artwork" && preferences.source.id === art.id}
                    onPress={() => {
                      update({ source: { kind: "artwork", id: art.id } });
                      close();
                    }}
                  >
                    <SavedWorkImage
                      path={art.paths[0] ?? null}
                      title={art.title}
                      contain
                      style={{ width: 50, height: 64 }}
                    />
                  </WidgetSettingRow>
                )}
              />
            ) : (
              <ScrollView
                contentInsetAdjustmentBehavior="never"
                alwaysBounceVertical={false}
                onContentSizeChange={fitted.onContentSizeChange}
                contentContainerStyle={styles.options}
              >
                {pickers && preview(sheet === "color" ? size : "medium", pickerWidth)}
                {sheet === "source" && (
                  <SettingsGroup>
                    <WidgetSettingRow
                      title="Whole collection"
                      subtitle={`Rotate through all ${allArtworks.length} saved artworks.`}
                      selected={preferences.source.kind === "collection"}
                      onPress={() => {
                        update({ source: { kind: "collection" } });
                        close();
                      }}
                    />
                    <WidgetSettingRow
                      title="A visit"
                      subtitle="Rotates through this visit’s artworks."
                      selected={preferences.source.kind === "visit"}
                      onPress={() => setSheet("visit")}
                    />
                    <WidgetSettingRow
                      title="One artwork"
                      subtitle="Keep a particular painting on display."
                      selected={preferences.source.kind === "artwork"}
                      onPress={() => setSheet("artwork")}
                    />
                  </SettingsGroup>
                )}
                {sheet === "caption" && (
                  <SettingsGroup>
                    {widgetCaptions.map((option) => (
                      <WidgetSettingRow
                        key={option.value}
                        title={option.name}
                        subtitle={"description" in option ? option.description : undefined}
                        selected={preferences.caption === option.value}
                        onPress={() => update({ caption: option.value })}
                      />
                    ))}
                  </SettingsGroup>
                )}
                {sheet === "frame" && (
                  <View style={styles.panel}>
                    <Text variant="section" accessibilityRole="header">
                      Finish
                    </Text>
                    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.frames}>
                      {widgetFrames.map((option) => (
                        <WidgetTile
                          key={option.value}
                          label={option.value === "none" ? option.name : `${option.name} frame`}
                          selected={preferences.frame === option.value}
                          width={frameTileWidth}
                          onPress={() => update({ frame: option.value })}
                        >
                          <View
                            style={{
                              paddingVertical: 8,
                              alignItems: "center",
                              gap: 8,
                              borderRadius: 8,
                              borderWidth: preferences.frame === option.value ? 1.2 : 0.7,
                              borderColor: preferences.frame === option.value ? Gallery.accent : Gallery.softBorder,
                              backgroundColor: preferences.frame === option.value ? Gallery.highlight : "transparent",
                            }}
                          >
                            {artwork ? (
                              <WidgetFrameSample
                                artwork={artwork}
                                settings={{
                                  ...preferences,
                                  frame: option.value,
                                  frameWidth: "wide",
                                }}
                              />
                            ) : (
                              <View
                                style={{
                                  width: 42,
                                  height: 48,
                                  backgroundColor: Gallery.fill,
                                  borderWidth: option.value === "none" ? 0 : 4,
                                  borderColor: option.color,
                                }}
                              />
                            )}
                            <Text style={{ fontSize: 10, textAlign: "center" }}>{option.name}</Text>
                          </View>
                        </WidgetTile>
                      ))}
                    </ScrollView>
                    <Text variant="section" accessibilityRole="header" style={{ paddingTop: 8 }}>
                      Width
                    </Text>
                    <NativeSegmentedPicker
                      label="Frame width"
                      value={preferences.frameWidth}
                      disabled={preferences.frame === "none"}
                      onChange={(frameWidth) => update({ frameWidth })}
                      options={[
                        { value: "slim", label: "Slim" },
                        { value: "wide", label: "Wide" },
                      ]}
                    />
                    <Text variant="metadata" themeColor="textSecondary">
                      Applies to the medium widget.
                    </Text>
                  </View>
                )}
                {sheet === "color" && (
                  <View style={styles.panel}>
                    <View
                      style={{
                        flexDirection: "row",
                        flexWrap: "wrap",
                        justifyContent: "space-between",
                        alignItems: "center",
                      }}
                    >
                      <Text variant="section" accessibilityRole="header">
                        Background
                      </Text>
                      <Text variant="secondary" themeColor="textSecondary">
                        {color.name}
                      </Text>
                    </View>
                    <View style={styles.colors}>
                      {widgetColors.map((option) => (
                        <WidgetTile
                          key={option.value}
                          label={`${option.name} background`}
                          selected={preferences.color === option.value}
                          width={colorTileWidth}
                          onPress={() => update({ color: option.value })}
                        >
                          <View
                            style={{
                              padding: 9,
                              gap: 10,
                              borderRadius: 10,
                              borderWidth: preferences.color === option.value ? 2 : 1,
                              borderColor: preferences.color === option.value ? Gallery.accent : Gallery.softBorder,
                            }}
                          >
                            <View
                              style={{
                                height: 35,
                                borderRadius: 7,
                                borderWidth: 0.7,
                                borderColor: "#92968C",
                                backgroundColor: option.color,
                                alignItems: "flex-end",
                                justifyContent: "center",
                                paddingRight: 6,
                              }}
                            >
                              {preferences.color === option.value && (
                                <Image
                                  source="sf:checkmark.circle.fill"
                                  tintColor={Gallery.accent}
                                  style={{ width: 20, height: 20 }}
                                />
                              )}
                            </View>
                            <Text style={{ fontSize: 13, textAlign: "center" }}>{option.name}</Text>
                          </View>
                        </WidgetTile>
                      ))}
                    </View>
                    <Text variant="metadata" themeColor="textSecondary">
                      Applies to small and medium widgets.
                    </Text>
                  </View>
                )}
                {sheet === "help" && (
                  <View style={styles.panel}>
                    <WidgetSetupGuide />
                  </View>
                )}
              </ScrollView>
            )}
            {/* Always mounted, so a sheet without a button measures its footer as empty. */}
            <View onLayout={fitted.onFooterLayout}>
              {(pickers || sheet === "help") && (
                <View
                  style={{
                    paddingHorizontal: PanelLayout.paddingHorizontal,
                    paddingTop: Spacing.compact,
                    paddingBottom: sheet === "help" ? 20 : 16,
                    ...PinnedFooterBorder,
                  }}
                >
                  <GalleryButton
                    label={sheet === "help" ? "Got it" : "Done"}
                    size={sheet === "help" ? "compact" : "regular"}
                    variant="filled"
                    fullWidth
                    onPress={close}
                  />
                </View>
              )}
            </View>
          </View>
        </RNHostView>
      </BottomSheet>
    </>
  );
}

const styles = StyleSheet.create({
  list: { paddingHorizontal: PanelLayout.paddingHorizontal, paddingBottom: Spacing.content },
  options: { ...PanelLayout, paddingBottom: Spacing.content },
  panel: { ...GroupedPanel, width: "100%", maxWidth: MAX_WIDGET_WIDTH, alignSelf: "center", gap: Spacing.compact },
  colors: { flexDirection: "row", flexWrap: "wrap", gap: Spacing.compact, justifyContent: "space-between" },
  frames: { flexGrow: 1, gap: FRAME_GAP, justifyContent: "space-between" },
});
