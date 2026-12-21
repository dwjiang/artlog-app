import { Host, Icon } from "@expo/ui";
import { Button, Menu } from "@expo/ui/swift-ui";
import { accessibilityLabel, buttonStyle, frame } from "@expo/ui/swift-ui/modifiers";
import { Image } from "expo-image";
import { router, useLocalSearchParams } from "expo-router";
import { useVerticalBarEdgeIOS } from "expo-status-bar";
import { useRef, useState } from "react";
import { ScrollView, type ScrollViewInstance, StyleSheet, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { GalleryButton } from "@/components/collection/gallery-button";
import { EmptyState, EmptySymbol } from "@/components/empty-state";
import { ImagePlaceholder } from "@/components/image-placeholder";
import { ReportableHeading } from "@/components/reportable-heading";
import { CloseButton } from "@/components/sheet-controls";
import { ThemedText as Text } from "@/components/themed-text";
import { ToastLayer } from "@/components/toast";
import { Gallery, PaperShadow, PinnedFooterBorder, Spacing } from "@/constants/theme";
import type { ListeningWork } from "@/lib/audio/narration";
import { useListening } from "@/lib/audio/use-listening";
import { artistLine } from "@/lib/catalog/artist-line";

import { AddSavedWorks } from "./add-saved-works";
import { AudioIconButton } from "./audio-icon";
import { GuideFollowAlong } from "./guide-follow-along";
import { ListeningQueue } from "./listening-queue";
import { PlayerTransport, type PlayerView } from "./player-transport";

export function NowPlayingScreen() {
  const { view: initialView } = useLocalSearchParams<{ view?: string }>();
  const [view, setView] = useState<PlayerView>(initialView === "queue" ? "queue" : "player");
  // Wider than tall (landscape, the iPhone Duo's tent pose), the print or list sits beside the controls.
  const [wide, setWide] = useState(false);
  const audio = useListening();
  const { bottom, left, right } = useSafeAreaInsets();
  // The iPhone Duo's side bar holds only the camera and status items at its top, so below the header the player runs
  // into its column instead of leaving it blank. Landscape camera housings span the full height and keep their inset.
  const verticalBar = useVerticalBarEdgeIOS();
  const column = useRef<ScrollViewInstance>(null);
  const [columnHeight, setColumnHeight] = useState(0);
  // A list cannot scroll the column, so it opens from the column's top rather than wherever the player was scrolled,
  // which would hide the list's heading above the screen.
  const show = (next: PlayerView) => {
    if (next !== "player") column.current?.scrollTo({ y: 0, animated: false });
    setView(next);
  };
  if (!audio.current) {
    return (
      <View style={[styles.screen, { paddingLeft: left, paddingRight: right, paddingBottom: bottom }]}>
        <View style={styles.header}>
          <Text variant="section" accessibilityRole="header" style={styles.fill}>
            Now Playing
          </Text>
          <CloseButton label="Close player" onPress={() => router.back()} />
        </View>
        <ScrollView bounces={false} contentContainerStyle={styles.empty}>
          <EmptyState
            compact
            visual={<EmptySymbol name="headphones" tone="accent" />}
            title="No artwork is playing."
            detail="Open an artwork and tap Play audio guide to start listening."
          />
        </ScrollView>
      </View>
    );
  }
  const { work } = audio.current;
  function openArtwork() {
    router.back();
    if (work.savedId) {
      router.push({
        pathname: "/saved/[savedId]",
        params: { savedId: work.savedId },
      });
    } else if (work.scanId) {
      router.push({
        pathname: "/result/[scanId]",
        params: { scanId: work.scanId },
      });
    }
  }
  const options = (
    <Host matchContents colorScheme="light">
      <Menu
        modifiers={[buttonStyle("plain"), accessibilityLabel("Listening options")]}
        label={<Icon name="ellipsis" size={22} color={Gallery.ink} modifiers={[frame({ width: 44, height: 44 })]} />}
      >
        {(work.savedId || work.scanId) && (
          <Button label="View This Artwork" systemImage="photo" onPress={openArtwork} />
        )}
        <Button label="Restart Narration" systemImage="arrow.counterclockwise" onPress={audio.controller.restart} />
        <Button
          label="Stop Listening & Close Player"
          systemImage="stop"
          role="destructive"
          onPress={() => {
            audio.controller.stop();
            router.back();
          }}
        />
      </Menu>
    </Host>
  );
  const label = (
    <View style={styles.label}>
      <Text selectable variant="display" style={styles.title}>
        {work.title}
      </Text>
      <Text selectable variant="secondary" themeColor="textSecondary">
        {artistLine(work.artist, work.date)}
      </Text>
      <ReportableHeading
        report={audio.renderId ? { kind: "audio", artworkId: work.artworkId, renderId: audio.renderId } : undefined}
        disabled={audio.phase === "loading"}
      >
        <Text variant="metadata" themeColor="textSecondary">
          AI-generated voice
        </Text>
      </ReportableHeading>
    </View>
  );
  const transport = <PlayerTransport view={view} onView={show} />;
  const list = (
    <>
      {view === "transcript" && <GuideFollowAlong />}
      {view === "queue" && <ListeningQueue onAdd={() => show("saved")} />}
      {view === "saved" && <AddSavedWorks />}
    </>
  );
  const minimize = <AudioIconButton name="chevron.down" label="Minimize player" onPress={() => router.back()} />;
  // Beside the print, the header splits over the two columns, so the label can rise beside the options menu.
  const splitHeader = wide && view === "player";
  const barLeft = !wide && verticalBar === "leading" ? left : 0;
  const barRight = !wide && verticalBar === "trailing" ? right : 0;
  const besideBar = { paddingLeft: barLeft, paddingRight: barRight };
  return (
    <View
      onLayout={({ nativeEvent: { layout } }) => setWide(layout.width > layout.height)}
      style={[
        styles.screen,
        { paddingBottom: Math.max(8, bottom), paddingLeft: left - barLeft, paddingRight: right - barRight },
      ]}
    >
      {!splitHeader && (
        <View style={[styles.header, besideBar]}>
          {minimize}
          {view === "saved" ? (
            <>
              <Text variant="secondary" style={styles.headerTitle}>
                Add saved works
              </Text>
              <GalleryButton label="Done" onPress={() => show("queue")} />
            </>
          ) : (
            options
          )}
        </View>
      )}
      {wide ? (
        <View style={[styles.fill, styles.row]}>
          <View style={styles.fill}>
            {splitHeader && <View style={styles.header}>{minimize}</View>}
            {view === "player" ? <ArtworkPrint work={work} /> : list}
          </View>
          <View style={styles.fill}>
            {splitHeader ? (
              <View style={[styles.fill, styles.row]}>
                <ScrollView
                  style={styles.fill}
                  contentContainerStyle={styles.besidePrint}
                  contentInsetAdjustmentBehavior="never"
                  alwaysBounceVertical={false}
                >
                  {label}
                </ScrollView>
                <View style={[styles.header, styles.top]}>{options}</View>
              </View>
            ) : (
              <View style={styles.fill} />
            )}
            {transport}
          </View>
        </View>
      ) : (
        // The label and transport scroll as one column, so large text pushes the transport down instead of running
        // under it. The lists scroll themselves: there the column's content is exactly its measured height, so a list
        // takes what the transport leaves and the column stays put, leaving the list the status-bar tap. One column for
        // every view keeps the transport mounted, and VoiceOver on its button, when the view changes.
        // A reused Yoga node keeps its measured flex basis when its style changes to `flex: 1` (Fabric dirties clones
        // without clearing it), so a list in the player's node kept the player's height and pushed the transport off
        // the screen. Hence the fixed content height rather than a flexed one, and a keyed node for the list.
        <ScrollView
          ref={column}
          style={styles.fill}
          onLayout={({ nativeEvent: { layout } }) => setColumnHeight(layout.height)}
          contentContainerStyle={
            view === "player" ? styles.player : columnHeight ? { height: columnHeight } : styles.fill
          }
          contentInsetAdjustmentBehavior="never"
          alwaysBounceVertical={false}
          scrollEnabled={view === "player"}
          scrollsToTop={view === "player"}
        >
          {view === "player" ? (
            <View key="player" style={styles.player}>
              {/* Inset alike on both sides, the print stays centred over the transport and clear of the bar's top. */}
              <ArtworkPrint work={work} inset={Math.max(Spacing.four, barLeft + barRight)} />
              {label}
            </View>
          ) : (
            <View key="list" style={[styles.fill, besideBar]}>
              {list}
            </View>
          )}
          <View style={view !== "player" && styles.footer}>{transport}</View>
        </ScrollView>
      )}
      <ToastLayer offset={0} />
    </View>
  );
}

/** The artwork hung like a print: drawn at its own proportions so the paper shadow follows its edges. */
function ArtworkPrint({ work, inset = Spacing.four }: { work: ListeningWork; inset?: number }) {
  const [space, setSpace] = useState({ width: 0, height: 0 });
  const [aspect, setAspect] = useState(1);
  const fit = (ratio: number) => {
    const width = Math.min(space.width, space.height * ratio);
    const height = width / ratio;
    // Placed absolutely, the print never adds to the height it is fitted into, so it cannot push the label away.
    return { width, height, left: (space.width - width) / 2, top: (space.height - height) / 2 };
  };
  return (
    <View
      style={[styles.print, { marginHorizontal: inset }]}
      onLayout={({ nativeEvent: { layout } }) => setSpace({ width: layout.width, height: layout.height })}
    >
      {space.width > 0 && space.height > 0 && work.imageUri ? (
        <View style={[styles.paper, styles.placed, fit(aspect)]}>
          <Image
            source={work.imageUri}
            cachePolicy={work.imageUri.startsWith("file:") ? "memory" : "disk"}
            contentFit="contain"
            onLoad={({ source }) => {
              if (source.width > 0 && source.height > 0) setAspect(source.width / source.height);
            }}
            style={styles.fill}
            accessible
            accessibilityLabel={work.title}
          />
        </View>
      ) : (
        space.width > 0
        && space.height > 0 && <ImagePlaceholder subject="artwork" seed={work.title} style={[styles.placed, fit(1)]} />
      )}
    </View>
  );
}

const styles = StyleSheet.create({
  screen: { flex: 1, backgroundColor: Gallery.groupedBackground, paddingTop: 12 },
  header: {
    minHeight: 44,
    flexShrink: 0,
    marginHorizontal: Spacing.compact,
    flexDirection: "row",
    alignItems: "center",
    justifyContent: "space-between",
    gap: Spacing.two,
  },
  headerTitle: { fontWeight: "600", flex: 1, textAlign: "center" },
  fill: { flex: 1 },
  // The print takes whatever height the label and transport leave, and the page scrolls once that is too little.
  player: { flexGrow: 1 },
  row: { flexDirection: "row" },
  top: { alignSelf: "flex-start" },
  // Beside the print, the label rests on the transport.
  besidePrint: { flexGrow: 1, justifyContent: "flex-end" },
  print: {
    flex: 1,
    // Low enough that a three-line title still clears the transport on a 667-point screen (iPhone SE, iPad).
    minHeight: 64,
    alignItems: "center",
    justifyContent: "center",
    marginVertical: Spacing.four,
  },
  paper: PaperShadow,
  placed: { position: "absolute" },
  label: { paddingHorizontal: Spacing.content, paddingBottom: Spacing.two, gap: Spacing.one },
  title: { fontSize: 28, lineHeight: 34 },
  footer: {
    backgroundColor: Gallery.paper,
    ...PinnedFooterBorder,
  },
  empty: { padding: Spacing.three },
});
