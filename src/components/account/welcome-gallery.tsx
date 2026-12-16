import { Canvas, Path } from "@shopify/react-native-skia";
import { useAudioPlayer, useAudioPlayerStatus } from "expo-audio";
import { Image } from "expo-image";
import { type ReactNode, useCallback, useEffect, useRef, useState } from "react";
import { Pressable, StyleSheet, useWindowDimensions, View, type StyleProp, type ViewStyle } from "react-native";
import Animated, {
  Easing,
  useAnimatedStyle,
  useSharedValue,
  withRepeat,
  withSequence,
  withTiming,
} from "react-native-reanimated";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { Fonts, Gallery, Motion, Radius, Spacing } from "@/constants/theme";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { configureSpokenAudio } from "@/lib/audio/spoken-audio-mode";
import { reportError } from "@/lib/observability";

import { CAST_CLIP, Character, DESIGN_WIDTH, Enter, fitStage, RoomHeadline } from "./welcome-room";

const BRAND_STATEMENT = "Point at a painting. Learn its story.";
const PRINT = require("../../../assets/images/onboarding/washington-crossing-the-delaware.webp");
const PEARL = require("../../../assets/images/onboarding/stickers/cast-pearl-headphones.webp");
const PRESS_ME = require("../../../assets/images/onboarding/stickers/press-me.webp");

const PAINTINGS: Record<Exclude<StoryKey, "washington">, number> = {
  "starry-night": require("../../../assets/images/onboarding/paintings/starry-night.webp"),
  "mona-lisa": require("../../../assets/images/onboarding/paintings/mona-lisa.webp"),
  sunflowers: require("../../../assets/images/onboarding/paintings/sunflowers.webp"),
  "great-wave": require("../../../assets/images/onboarding/paintings/great-wave.webp"),
};

const PRINT_ASPECT = 1135 / 1937;

type StoryKey = "washington" | "starry-night" | "mona-lisa" | "sunflowers" | "great-wave";
/** Each painting's story, read in the narration voice. */
const STORIES: Record<StoryKey, { title: string; source: number }> = {
  washington: {
    title: "Washington Crossing the Delaware",
    source: require("../../../assets/audio/welcome-story.m4a"),
  },
  "starry-night": { title: "The Starry Night", source: require("../../../assets/audio/story-starry-night.m4a") },
  "mona-lisa": { title: "Mona Lisa", source: require("../../../assets/audio/story-mona-lisa.m4a") },
  sunflowers: { title: "Sunflowers", source: require("../../../assets/audio/story-sunflowers.m4a") },
  "great-wave": {
    title: "The Great Wave off Kanagawa",
    source: require("../../../assets/audio/story-great-wave.m4a"),
  },
};

// Design points: `above` is how far a picture's top sits above the sheet.
const COMPOSITION_HEIGHT = 352;
const ARCH: { key: Exclude<StoryKey, "washington">; left: number; above: number; width: number; tilt: number }[] = [
  { key: "starry-night", left: 51, above: 279, width: 54, tilt: -10 },
  { key: "mona-lisa", left: 118, above: 341, width: 64, tilt: 6 },
  { key: "sunflowers", left: 216, above: 352, width: 68, tilt: -4 },
  { key: "great-wave", left: 315, above: 321, width: 62, tilt: 8 },
];
const PRINT_AT = { left: 14, above: 177, width: 136, tilt: -4 };
const HINT_AT = { left: 44, above: 80, width: 140, height: 58 };
const PEARL_AT = { left: 186, width: 190, aspect: 934 / 644, overlap: 40 };
// Keep the smallest painting tappable even if the page has to scroll.
const MIN_HEIGHT = Math.ceil((COMPOSITION_HEIGHT * 44) / Math.min(...ARCH.map(({ width }) => width)));
const CHIP_BUTTON = 38;
const RING_STROKE = 2.5;

// The two middle chips grow inward between the tilted edges of Starry Night and the Great Wave.
export function storyChipAnchor(key: StoryKey, { x, k }: ReturnType<typeof fitStage>, sheet: number) {
  const start = 113;
  const end = 307;
  switch (key) {
    case "mona-lisa":
    case "sunflowers":
      return {
        top: sheet - 270 * k,
        maxWidth: (end - start) * k,
        ...(key === "mona-lisa" ? { left: x + start * k } : { right: x + (DESIGN_WIDTH - end) * k }),
      };
    case "starry-night":
      return { left: x + Spacing.two, top: sheet - 252 * k };
    case "great-wave":
      return { right: x + Spacing.two, top: sheet - 270 * k };
    case "washington":
      return { left: x + 10 * k, top: sheet - 207 * k };
  }
}

/**
 * Plays one painting's story at a time. Tapping the painting that is playing pauses it; tapping it again resumes, or
 * starts over once it has finished. Leaving the page pauses it.
 */
function useStories(active: boolean) {
  const player = useAudioPlayer(STORIES.washington.source, { updateInterval: 50 });
  const { playing, currentTime, duration } = useAudioPlayerStatus(player);
  const [current, setCurrent] = useState<StoryKey>();
  const [loaded, setLoaded] = useState<StoryKey>("washington");
  const generation = useRef(0);
  const cancelPendingPlay = useCallback(() => {
    generation.current++;
  }, []);
  const finished = !playing && duration > 0 && currentTime >= duration;
  const selectedPlaying = loaded === current && playing;
  useEffect(() => {
    if (!active) player.pause();
    return cancelPendingPlay;
  }, [active, player, cancelPendingPlay]);
  const play = async (key: StoryKey) => {
    if (!active) return;
    const request = ++generation.current;
    if (key === current && selectedPlaying) {
      player.pause();
      return;
    }
    setCurrent(key);
    try {
      try {
        await configureSpokenAudio();
      } catch (cause) {
        if (request === generation.current) reportError(cause, "account.welcome.story");
      }
      if (request !== generation.current) return;
      if (loaded !== key) {
        // iOS queues an uncancellable resume when replacing a playing item.
        if (player.playing) player.pause();
        player.replace(STORIES[key].source);
        setLoaded(key);
      } else if (finished) {
        await player.seekTo(0);
        if (request !== generation.current) return;
      }
      player.play();
    } catch (cause) {
      if (request === generation.current) reportError(cause, "account.welcome.story");
    }
  };
  return {
    current,
    playing: selectedPlaying,
    progress: loaded === current && !finished && duration > 0 ? currentTime / duration : 0,
    play,
  };
}

/**
 * The welcome's picture: the brand set large, an arch of paintings around Pearl in her headphones, and the
 * Washington print she faces. Every painting plays its story; the chip follows the one playing.
 */
export function WelcomeGallery({ active }: { active: boolean }) {
  const { width, height, fontScale } = useWindowDimensions();
  const { top, left, right } = useSafeAreaInsets();
  const compact = height < 760;
  const stories = useStories(active);
  const sway = useSway(stories.playing);
  const [box, setBox] = useState({ width, height: MIN_HEIGHT + CAST_CLIP });
  const sheet = box.height - CAST_CLIP;
  const stage = fitStage({ width: box.width, header: 0, sheet }, COMPOSITION_HEIGHT);
  const { k, x } = stage;
  const at = (left: number, above: number) => ({ left: x + left * k, top: sheet - above * k });
  const pearlWidth = PEARL_AT.width * k;
  const pearlHeight = pearlWidth * PEARL_AT.aspect;
  // A large title can be taller than the painting's space above the sheet.
  const inline = fontScale > 1.4;
  const { current } = stories;
  const chip = current && (
    <StoryChip
      key={current}
      title={STORIES[current].title}
      playing={stories.playing}
      progress={stories.progress}
      anchor={inline ? undefined : storyChipAnchor(current, stage, sheet)}
      onPress={() => void stories.play(current)}
    />
  );
  return (
    <View
      style={{ flexGrow: 1, paddingTop: top + (compact ? Spacing.four : 44), paddingLeft: left, paddingRight: right }}
    >
      <Enter motion="rise" delay={0} style={styles.hero}>
        <Text
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
          style={[styles.wordmark, compact && styles.compactWordmark]}
        >
          Artlog
        </Text>
        <RoomHeadline
          text={"Point at a painting.\nLearn its story."}
          word="story."
          color={Gallery.pastels.blue.deep}
          accessibilityLabel={`Welcome to Artlog. ${BRAND_STATEMENT}`}
          style={[styles.brand, compact && styles.compactBrand]}
        />
      </Enter>
      {inline && chip}
      <View style={styles.paintings} onLayout={({ nativeEvent }) => setBox(nativeEvent.layout)}>
        <Character
          source={PEARL}
          delay={100}
          frame={{
            left: x + PEARL_AT.left * k,
            top: sheet + PEARL_AT.overlap * k - pearlHeight,
            width: pearlWidth,
            height: pearlHeight,
          }}
          style={sway}
        />
        {ARCH.map(({ key, left, above, width, tilt }, index) => (
          <Enter
            key={key}
            motion="pop"
            delay={120 + index * 60}
            value={tilt}
            style={[
              styles.absolute,
              at(left, above),
              { width: width * k, height: width * k, transform: [{ rotate: `${tilt}deg` }] },
            ]}
          >
            <StoryButton storyKey={key} stories={stories} style={[styles.tile, { borderRadius: width * k * 0.18 }]}>
              <Image
                source={PAINTINGS[key]}
                contentFit="cover"
                accessible={false}
                style={[styles.fill, { borderRadius: width * k * 0.18 - TILE_BORDER }]}
              />
            </StoryButton>
          </Enter>
        ))}
        <Enter
          motion="slap"
          delay={60}
          value={PRINT_AT.tilt}
          style={[
            styles.absolute,
            at(PRINT_AT.left, PRINT_AT.above),
            { width: PRINT_AT.width * k, transform: [{ rotate: `${PRINT_AT.tilt}deg` }] },
          ]}
        >
          <StoryButton storyKey="washington" stories={stories} style={styles.print}>
            <Image
              source={PRINT}
              contentFit="cover"
              accessible={false}
              style={[styles.printImage, { height: (PRINT_AT.width * k - 10) * PRINT_ASPECT }]}
            />
          </StoryButton>
        </Enter>
        <PressMeHint
          heard={stories.current !== undefined}
          onPress={() => void stories.play("washington")}
          style={{
            ...at(HINT_AT.left, HINT_AT.above),
            width: HINT_AT.width * Math.min(1, k),
            height: HINT_AT.height * Math.min(1, k),
          }}
        />
        {!inline && chip}
      </View>
    </View>
  );
}

/** Pearl sways to the story while it plays, and settles upright when it stops. */
function useSway(playing: boolean) {
  const reduced = useReducedMotion();
  const turn = useSharedValue(0);
  useEffect(() => {
    const beat = { duration: 400, easing: Easing.inOut(Easing.sin) };
    if (playing && !reduced) {
      turn.set(
        withRepeat(
          withSequence(withTiming(-2, beat), withTiming(0, beat), withTiming(1.6, beat), withTiming(0, beat)),
          -1,
        ),
      );
    } else {
      turn.set(withTiming(0, beat));
    }
  }, [playing, reduced, turn]);
  return useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.get()}deg` }] }));
}

function StoryButton({
  storyKey,
  stories,
  style,
  children,
}: {
  storyKey: StoryKey;
  stories: ReturnType<typeof useStories>;
  style: StyleProp<ViewStyle>;
  children: ReactNode;
}) {
  return (
    <MotionPressable
      accessibilityRole="button"
      accessibilityLabel={STORIES[storyKey].title}
      accessibilityHint="Plays a short story about this painting."
      accessibilityState={{ selected: stories.current === storyKey }}
      onPress={() => void stories.play(storyKey)}
      style={style}
    >
      {children}
    </MotionPressable>
  );
}

/** "Press me" and a crayon arrow up to the print, until any painting has been tapped. */
function PressMeHint({ heard, onPress, style }: { heard: boolean; onPress: () => void; style: ViewStyle }) {
  return (
    <Enter motion="pop" delay={800} style={[styles.absolute, style]}>
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          { opacity: heard ? 0 : 1, transitionProperty: "opacity", transitionDuration: Motion.exit },
        ]}
      >
        <Pressable accessible={false} disabled={heard} onPress={onPress} style={StyleSheet.absoluteFill}>
          <Image source={PRESS_ME} contentFit="contain" accessible={false} style={StyleSheet.absoluteFill} />
        </Pressable>
      </Animated.View>
    </Enter>
  );
}

/** The story chip on the painting playing: its title, and Play or Pause ringed by how far the story has got. */
function StoryChip({
  title,
  playing,
  progress,
  anchor,
  onPress,
}: {
  title: string;
  playing: boolean;
  progress: number;
  anchor?: ViewStyle;
  onPress: () => void;
}) {
  return (
    <Enter motion="pop" delay={0} style={anchor ? [styles.absolute, anchor] : styles.inline}>
      <MotionPressable
        accessibilityRole="button"
        accessibilityLabel={playing ? `Pause ${title}` : `Play ${title}`}
        onPress={onPress}
        style={[styles.chip, !anchor && styles.inlineChip]}
      >
        <Text
          style={[styles.chipTitle, anchor ? { maxWidth: 130, flexShrink: 1 } : { textAlign: "center" }]}
          accessibilityElementsHidden
          importantForAccessibility="no-hide-descendants"
        >
          {title}
        </Text>
        <View style={styles.chipButton}>
          {progress > 0 && <Ring progress={progress} />}
          <Image
            source={playing ? "sf:pause.fill" : "sf:play.fill"}
            tintColor={Gallery.surface}
            accessible={false}
            style={[styles.chipIcon, !playing && styles.playNudge]}
          />
        </View>
      </MotionPressable>
    </Enter>
  );
}

function Ring({ progress }: { progress: number }) {
  const radius = (CHIP_BUTTON - RING_STROKE) / 2 - 2;
  const c = CHIP_BUTTON / 2;
  const circle = `M ${c} ${c - radius} A ${radius} ${radius} 0 1 1 ${c} ${c + radius} A ${radius} ${radius} 0 1 1 ${c} ${c - radius}`;
  return (
    <Canvas style={StyleSheet.absoluteFill}>
      <Path
        path={circle}
        style="stroke"
        strokeWidth={RING_STROKE}
        strokeCap="round"
        color={Gallery.surface}
        start={0}
        end={Math.min(1, progress)}
      />
    </Canvas>
  );
}

const TILE_BORDER = 5;
const STICKER_SHADOW = "0 6px 10px rgba(27, 37, 49, 0.22), 0 1px 1.5px rgba(27, 37, 49, 0.18)";

const styles = StyleSheet.create({
  absolute: { position: "absolute" },
  fill: { flex: 1 },
  hero: { paddingHorizontal: Spacing.four, paddingBottom: Spacing.two },
  paintings: { flexGrow: 1, minHeight: MIN_HEIGHT + CAST_CLIP },
  wordmark: { fontFamily: Fonts.display, fontSize: 40, lineHeight: 44, letterSpacing: -1.2, color: Gallery.ink },
  compactWordmark: { fontSize: 32, lineHeight: 36 },
  brand: { fontSize: 48, lineHeight: 52, letterSpacing: -1.8, color: Gallery.ink },
  compactBrand: { fontSize: 40, lineHeight: 44 },
  tile: {
    flex: 1,
    padding: TILE_BORDER,
    backgroundColor: Gallery.surface,
    boxShadow: STICKER_SHADOW,
  },
  print: { padding: TILE_BORDER, borderRadius: 10, backgroundColor: Gallery.surface, boxShadow: STICKER_SHADOW },
  printImage: { width: "100%", borderRadius: 6 },
  chip: {
    flexDirection: "row",
    alignItems: "center",
    gap: Spacing.two,
    paddingVertical: Spacing.one,
    paddingRight: Spacing.one,
    paddingLeft: 14,
    borderRadius: Radius.full,
    backgroundColor: Gallery.surface,
    boxShadow: "0 8px 20px -6px rgba(8, 11, 16, 0.3)",
  },
  inline: { marginHorizontal: Spacing.content, marginVertical: Spacing.three },
  inlineChip: {
    borderRadius: Radius.sheet,
    paddingRight: 14,
    paddingVertical: Spacing.compact,
    flexWrap: "wrap",
    justifyContent: "center",
  },
  chipTitle: {
    fontFamily: Fonts.display,
    fontSize: 13,
    lineHeight: 16,
    letterSpacing: -0.2,
    color: Gallery.ink,
  },
  chipButton: {
    width: CHIP_BUTTON,
    height: CHIP_BUTTON,
    borderRadius: CHIP_BUTTON / 2,
    backgroundColor: Gallery.accent,
    alignItems: "center",
    justifyContent: "center",
  },
  chipIcon: { width: 14, height: 14 },
  playNudge: { marginLeft: 2 },
});
