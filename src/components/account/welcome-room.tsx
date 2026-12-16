import { Image, type ImageSource } from "expo-image";
import type { ComponentProps, ReactNode } from "react";
import { Pressable, StyleSheet, View, type StyleProp, type TextStyle, type ViewStyle } from "react-native";
import Animated, {
  cubicBezier,
  useAnimatedStyle,
  useSharedValue,
  withSequence,
  withTiming,
} from "react-native-reanimated";

import { ThemedText } from "@/components/themed-text";
import { Gallery, Motion, Spacing } from "@/constants/theme";
import { useReducedMotion } from "@/hooks/use-reduced-motion";

/** The width of the phone the welcome's pictures were composed on; every position here is in its points. */
export const DESIGN_WIDTH = 393;
/** How far a character's cut edge reaches below the sheet's top before the page clips it. */
export const CAST_CLIP = 50;

export const EASE_OUT = cubicBezier(...Motion.easeOut);
const OVERSHOOT = cubicBezier(0.34, 1.56, 0.64, 1);

export type Pastel = { ground: string; deep: string };

/**
 * Where a page's picture can go, in points from the top of its art box: `header` is where the back button and progress
 * bar end and `sheet` is the white sheet's top edge.
 */
export type Stage = { width: number; header: number; sheet: number };

/**
 * Fits a composition drawn `height` points tall between the header and the sheet: `k` scales design points, `x` centers
 * the design width. Taller phones keep the design's size and gain room between the side stickers and the character.
 */
export function fitStage(stage: Stage, height: number) {
  const k = Math.max(0, Math.min(stage.width / DESIGN_WIDTH, (stage.sheet - stage.header) / height));
  return { k, x: (stage.width - DESIGN_WIDTH * k) / 2 };
}

export const STICKERS = {
  camera: require("../../../assets/images/onboarding/stickers/camera.webp"),
  photo: require("../../../assets/images/onboarding/stickers/photo.webp"),
  museum: require("../../../assets/images/onboarding/stickers/museum.webp"),
  hand: require("../../../assets/images/onboarding/stickers/hand.webp"),
  heart: require("../../../assets/images/onboarding/stickers/heart.webp"),
  phone: require("../../../assets/images/onboarding/stickers/phone.webp"),
  speechBubble: require("../../../assets/images/onboarding/stickers/speech-bubble.webp"),
} satisfies Record<string, ImageSource>;

type Beat = "snap" | "plant" | "rear";
type Cast = { source: ImageSource; left: number; width: number; aspect: number; overlap: number; beat?: Beat };
type Accent = { source: ImageSource; left: number; top: number; width: number; aspect: number; tilt: number };
type Room = {
  tone: Pastel;
  /** The design's height from the header's bottom to the sheet's top. */
  height: number;
  /** The soft circle behind the character; `above` is how far its top sits above the sheet. */
  circle: { left: number; above: number; size: number };
  cast: Cast;
  /** Two stickers of what the page is for, hung beside the header. `top` is below the header. */
  accents: [Accent, Accent];
};

export type RoomKey = "camera" | "photos" | "location" | "safetyChecks" | "signIn" | "name";

/** Each step's pastel, character and side stickers; no two steps share a pastel. */
export const ROOMS: Record<RoomKey, Room> = {
  camera: {
    tone: Gallery.pastels.blue,
    height: 429,
    circle: { left: 46, above: 299, size: 300 },
    cast: {
      source: require("../../../assets/images/onboarding/stickers/cast-van-gogh-camera.webp"),
      left: 36,
      width: 320,
      aspect: 918 / 920,
      overlap: 40,
      beat: "snap",
    },
    accents: [
      {
        source: require("../../../assets/images/onboarding/stickers/film-roll.webp"),
        left: 22,
        top: 22,
        width: 74,
        aspect: 338 / 360,
        tilt: -8,
      },
      {
        source: require("../../../assets/images/onboarding/stickers/flash-bulb.webp"),
        left: 300,
        top: 44,
        width: 68,
        aspect: 360 / 245,
        tilt: 9,
      },
    ],
  },
  photos: {
    tone: Gallery.pastels.peach,
    height: 419,
    circle: { left: 48, above: 309, size: 300 },
    cast: {
      source: require("../../../assets/images/onboarding/stickers/cast-mona-lisa-photo.webp"),
      left: 56,
      width: 288,
      aspect: 957 / 762,
      overlap: 40,
    },
    accents: [
      {
        source: require("../../../assets/images/onboarding/stickers/polaroid-stack.webp"),
        left: 16,
        top: 22,
        width: 90,
        aspect: 291 / 360,
        tilt: -7,
      },
      {
        source: require("../../../assets/images/onboarding/stickers/photo-album.webp"),
        left: 304,
        top: 52,
        width: 66,
        aspect: 360 / 346,
        tilt: 8,
      },
    ],
  },
  location: {
    tone: Gallery.pastels.mint,
    height: 429,
    circle: { left: 48, above: 299, size: 300 },
    cast: {
      source: require("../../../assets/images/onboarding/stickers/cast-american-gothic-pin.webp"),
      left: 30,
      width: 332,
      aspect: 843 / 960,
      overlap: 40,
      beat: "plant",
    },
    accents: [
      {
        source: require("../../../assets/images/onboarding/stickers/folded-map.webp"),
        left: 22,
        top: 24,
        width: 84,
        aspect: 292 / 360,
        tilt: -5,
      },
      {
        source: require("../../../assets/images/onboarding/stickers/compass.webp"),
        left: 292,
        top: 40,
        width: 76,
        aspect: 360 / 304,
        tilt: 8,
      },
    ],
  },
  safetyChecks: {
    tone: Gallery.pastels.rose,
    height: 429,
    circle: { left: 48, above: 299, size: 300 },
    cast: {
      source: require("../../../assets/images/onboarding/stickers/cast-night-watch-check.webp"),
      left: 46,
      width: 300,
      aspect: 866 / 851,
      overlap: 40,
      beat: "plant",
    },
    accents: [
      {
        source: require("../../../assets/images/onboarding/stickers/shield.webp"),
        left: 20,
        top: 24,
        width: 70,
        aspect: 360 / 304,
        tilt: -8,
      },
      {
        source: require("../../../assets/images/onboarding/stickers/magnifier.webp"),
        left: 302,
        top: 44,
        width: 64,
        aspect: 360 / 271,
        tilt: 9,
      },
    ],
  },
  signIn: {
    tone: Gallery.pastels.lilac,
    height: 299,
    circle: { left: 66, above: 229, size: 260 },
    cast: {
      source: require("../../../assets/images/onboarding/stickers/cast-napoleon-phone.webp"),
      left: 78,
      width: 244,
      aspect: 960 / 774,
      overlap: 64,
      beat: "rear",
    },
    accents: [
      {
        source: require("../../../assets/images/onboarding/stickers/cloud.webp"),
        left: 18,
        top: 40,
        width: 70,
        aspect: 265 / 360,
        tilt: -8,
      },
      {
        source: require("../../../assets/images/onboarding/stickers/key.webp"),
        left: 300,
        top: 22,
        width: 70,
        aspect: 360 / 257,
        tilt: 9,
      },
    ],
  },
  name: {
    tone: Gallery.pastels.butter,
    height: 431,
    circle: { left: 42, above: 329, size: 300 },
    cast: {
      source: require("../../../assets/images/onboarding/stickers/cast-artemisia-easel.webp"),
      left: 40,
      width: 310,
      aspect: 886 / 960,
      overlap: 40,
    },
    accents: [
      {
        source: require("../../../assets/images/onboarding/stickers/paint-tube.webp"),
        left: 22,
        top: 26,
        width: 78,
        aspect: 360 / 328,
        tilt: -8,
      },
      {
        source: require("../../../assets/images/onboarding/stickers/crayons.webp"),
        left: 298,
        top: 44,
        width: 72,
        aspect: 360 / 321,
        tilt: 8,
      },
    ],
  },
};

/** Where a room's character stands, in the art box's points, for pictures layered onto it. */
export function castFrame(room: Room, stage: Stage) {
  const { k, x } = fitStage(stage, room.height);
  const width = room.cast.width * k;
  const height = width * room.cast.aspect;
  return { left: x + room.cast.left * k, top: stage.sheet + room.cast.overlap * k - height, width, height };
}

/**
 * A step's picture: its soft circle, its two side stickers and its character rising from behind the sheet, each
 * entering once when the page first arrives. `children` lay out over the character, in its box.
 */
export function RoomArt({ room, stage, children }: { room: Room; stage: Stage; children?: ReactNode }) {
  const { k, x } = fitStage(stage, room.height);
  const { circle, accents } = room;
  const frame = castFrame(room, stage);
  return (
    <View accessibilityElementsHidden importantForAccessibility="no-hide-descendants" style={StyleSheet.absoluteFill}>
      <Enter
        motion="grow"
        delay={40}
        style={[
          styles.absolute,
          {
            left: x + circle.left * k,
            top: stage.sheet - circle.above * k,
            width: circle.size * k,
            height: circle.size * k,
          },
        ]}
      >
        <View style={[styles.circle, { borderRadius: (circle.size * k) / 2, backgroundColor: room.tone.deep }]} />
      </Enter>
      {accents.map((accent, index) => (
        <SideSticker
          key={index}
          source={accent.source}
          motion={index === 0 ? "slap" : "pop"}
          delay={520 + index * 110}
          tilt={accent.tilt}
          style={{
            left: x + accent.left * k,
            top: stage.header + accent.top * k,
            width: accent.width * k,
            height: accent.width * k * accent.aspect,
          }}
        />
      ))}
      <Character source={room.cast.source} beat={room.cast.beat} frame={frame}>
        {children}
      </Character>
    </View>
  );
}

const ENTRANCES = {
  /** Up from behind the sheet with a little squash on landing. */
  // In fractions of the character's own height, so the keyframes hold while the page is still being measured.
  hop: () => ({
    "0%": { transform: [{ translateY: "112%" }, { scaleY: 0.94 }] },
    "58%": { transform: [{ translateY: "-3%" }, { scaleY: 1.04 }] },
    "80%": { transform: [{ translateY: "0%" }, { scaleY: 0.97 }] },
    "100%": { transform: [{ translateY: "0%" }, { scaleY: 1 }] },
  }),
  /** Slapped onto the wall: big, tilted the other way, then settling. */
  slap: (tilt: number) => ({
    "0%": { opacity: 0, transform: [{ rotate: `${tilt - 14}deg` }, { scale: 1.6 }] },
    "55%": { opacity: 1, transform: [{ rotate: `${tilt + 3}deg` }, { scale: 0.92 }] },
    "75%": { opacity: 1, transform: [{ rotate: `${tilt - 1}deg` }, { scale: 1.04 }] },
    "100%": { opacity: 1, transform: [{ rotate: `${tilt}deg` }, { scale: 1 }] },
  }),
  pop: (tilt: number) => ({
    from: { opacity: 0, transform: [{ rotate: `${tilt}deg` }, { scale: 0.3 }] },
    to: { opacity: 1, transform: [{ rotate: `${tilt}deg` }, { scale: 1 }] },
  }),
  grow: () => ({
    from: { opacity: 0, transform: [{ scale: 0.7 }] },
    to: { opacity: 1, transform: [{ scale: 1 }] },
  }),
  rise: () => ({
    from: { opacity: 0, transform: [{ translateY: 24 }] },
    to: { opacity: 1, transform: [{ translateY: 0 }] },
  }),
};
const ENTRANCE_TIMING = {
  hop: { duration: 580, easing: cubicBezier(0.2, 0.7, 0.3, 1) },
  slap: { duration: 520, easing: EASE_OUT },
  pop: { duration: 380, easing: OVERSHOOT },
  grow: { duration: 420, easing: EASE_OUT },
  rise: { duration: 300, easing: EASE_OUT },
};
const FADE_IN = { from: { opacity: 0 }, to: { opacity: 1 } };

/**
 * Plays an entrance once, on mount. `value` is a sticker's resting tilt; Reduce Motion keeps only a fade. A transform
 * in `style` must match the entrance's last frame, which it takes over from.
 */
export function Enter({
  motion,
  delay,
  value = 0,
  style,
  children,
}: {
  motion: keyof typeof ENTRANCES;
  delay: number;
  value?: number;
  style?: StyleProp<ViewStyle>;
  children?: ReactNode;
}) {
  const reduced = useReducedMotion();
  const { duration, easing } = ENTRANCE_TIMING[motion];
  return (
    <Animated.View
      style={[
        style,
        {
          animationName: reduced ? FADE_IN : ENTRANCES[motion](value),
          animationDuration: reduced ? Motion.enter : duration,
          animationDelay: delay,
          animationTimingFunction: reduced ? EASE_OUT : easing,
          animationFillMode: "backwards",
        },
      ]}
    >
      {children}
    </Animated.View>
  );
}

/** A tap tilts a sticker side to side, for fun; the page's buttons carry every action. */
function useWiggle() {
  const reduced = useReducedMotion();
  const turn = useSharedValue(0);
  const style = useAnimatedStyle(() => ({ transform: [{ rotate: `${turn.get()}deg` }] }));
  const wiggle = () => {
    if (reduced) return;
    turn.set(
      withSequence(
        withTiming(-5, { duration: 105 }),
        withTiming(5, { duration: 210 }),
        withTiming(0, { duration: 105 }),
      ),
    );
  };
  return { style, wiggle };
}

/** A crayon sticker with the soft paper shadow every onboarding sticker casts. */
export function StickerImage({ source, style }: { source: ImageSource; style?: StyleProp<ViewStyle> }) {
  return (
    // Drawn from the outline's pixels, so the shadow is cached once instead of redrawn on every wiggle and sway frame.
    <View shouldRasterizeIOS style={[styles.stickerShadow, style]}>
      <Image source={source} contentFit="contain" accessible={false} style={StyleSheet.absoluteFill} />
    </View>
  );
}

function SideSticker({
  source,
  motion,
  delay,
  tilt,
  style,
}: {
  source: ImageSource;
  motion: "slap" | "pop";
  delay: number;
  tilt: number;
  style: ViewStyle;
}) {
  const { style: wiggling, wiggle } = useWiggle();
  return (
    <Enter
      motion={motion}
      delay={delay}
      value={tilt}
      style={[styles.absolute, style, { transform: [{ rotate: `${tilt}deg` }] }]}
    >
      <Pressable accessible={false} onPress={wiggle} style={StyleSheet.absoluteFill}>
        <Animated.View style={[StyleSheet.absoluteFill, wiggling]}>
          <StickerImage source={source} style={StyleSheet.absoluteFill} />
        </Animated.View>
      </Pressable>
    </Enter>
  );
}

const BEATS = {
  /** The shutter: a quick squash as he takes the picture. */
  snap: {
    keyframes: {
      "0%": { transform: [{ scaleX: 1 }, { scaleY: 1 }] },
      "50%": { transform: [{ scaleX: 0.97 }, { scaleY: 0.95 }] },
      "100%": { transform: [{ scaleX: 1 }, { scaleY: 1 }] },
    },
    duration: 200,
    delay: 820,
    origin: "50% 100%",
  },
  /** A second thump, as if planting what they hold. */
  plant: {
    keyframes: {
      "0%": { transform: [{ translateY: 0 }, { scaleX: 1 }, { scaleY: 1 }] },
      "35%": { transform: [{ translateY: -8 }, { scaleX: 1 }, { scaleY: 1.02 }] },
      "70%": { transform: [{ translateY: 0 }, { scaleX: 1.02 }, { scaleY: 0.96 }] },
      "100%": { transform: [{ translateY: 0 }, { scaleX: 1 }, { scaleY: 1 }] },
    },
    duration: 360,
    delay: 760,
    origin: "50% 100%",
  },
  /** The horse rears once, pivoting on its hind hooves. */
  rear: {
    keyframes: {
      "0%": { transform: [{ rotate: "0deg" }, { translateY: 0 }] },
      "45%": { transform: [{ rotate: "-7deg" }, { translateY: -4 }] },
      "75%": { transform: [{ rotate: "1.5deg" }, { translateY: 0 }] },
      "100%": { transform: [{ rotate: "0deg" }, { translateY: 0 }] },
    },
    duration: 520,
    delay: 700,
    origin: "30% 100%",
  },
};

/** A step's character: it hops up from behind the sheet, plays its page's beat, and wiggles when tapped. */
export function Character({
  source,
  beat,
  frame,
  delay = 80,
  style,
  children,
}: {
  source: ImageSource;
  beat?: Beat;
  frame: { left: number; top: number; width: number; height: number };
  delay?: number;
  /** Extra motion for the character's own wrapper, such as Pearl's listening sway. */
  style?: ComponentProps<typeof Animated.View>["style"];
  children?: ReactNode;
}) {
  const reduced = useReducedMotion();
  const { style: wiggling, wiggle } = useWiggle();
  const moves = beat && !reduced ? BEATS[beat] : undefined;
  return (
    <Enter motion="hop" delay={delay} style={[styles.absolute, styles.fromBottom, frame]}>
      <Animated.View
        style={[
          StyleSheet.absoluteFill,
          moves && {
            transformOrigin: moves.origin,
            animationName: moves.keyframes,
            animationDuration: moves.duration,
            animationDelay: moves.delay,
            animationTimingFunction: EASE_OUT,
          },
        ]}
      >
        <Animated.View style={[StyleSheet.absoluteFill, styles.fromBottom, style]}>
          <Animated.View style={[StyleSheet.absoluteFill, styles.fromBottom, wiggling]}>
            <Pressable accessible={false} onPress={wiggle} style={StyleSheet.absoluteFill}>
              <StickerImage source={source} style={StyleSheet.absoluteFill} />
            </Pressable>
            {children}
          </Animated.View>
        </Animated.View>
      </Animated.View>
    </Enter>
  );
}

/** A pop-in check on whatever the character holds up, at `at` (fractions of the character's box). */
export function CheckBadge({ at, size }: { at: { x: number; y: number }; size: number }) {
  return (
    <Enter
      motion="pop"
      delay={640}
      style={[
        styles.absolute,
        {
          left: `${at.x * 100}%`,
          top: `${at.y * 100}%`,
          width: size,
          height: size,
          marginLeft: -size / 2,
          marginTop: -size / 2,
        },
      ]}
    >
      <View style={[styles.badge, { borderRadius: size / 2, borderWidth: Math.max(2, size * 0.09) }]}>
        <Image
          source="sf:checkmark"
          tintColor={Gallery.surface}
          accessible={false}
          style={{ width: size * 0.44, height: size * 0.44 }}
        />
      </View>
    </Enter>
  );
}

/**
 * A step's headline with its key word on a tilted block of the page's deeper pastel, wiped on after the page arrives.
 * `text` breaks lines at "\n"; `word` names one whole word in it, punctuation included.
 */
export function RoomHeadline({
  text,
  word,
  color,
  center = false,
  accessibilityLabel,
  style,
}: {
  text: string;
  word: string;
  color: string;
  center?: boolean;
  accessibilityLabel?: string;
  style?: StyleProp<TextStyle>;
}) {
  const reduced = useReducedMotion();
  const fontSize = StyleSheet.flatten(style)?.fontSize ?? 30;
  const lines = text.split("\n").map((line) => line.split(" "));
  return (
    <View
      accessible
      accessibilityRole="header"
      accessibilityLabel={accessibilityLabel ?? text.replaceAll("\n", " ")}
      style={[styles.headline, { columnGap: fontSize * 0.26 }, center && styles.centered]}
    >
      {lines.map((words, line) => [
        line > 0 && <View key={`break-${line}`} style={styles.lineBreak} />,
        ...words.map((token, index) => (
          <View key={`${line}-${index}`}>
            {token === word && (
              <Animated.View
                style={[
                  styles.highlight,
                  {
                    left: -fontSize * 0.2,
                    right: -fontSize * 0.2,
                    top: fontSize * 0.2,
                    bottom: fontSize * 0.07,
                    backgroundColor: color,
                    transform: [{ rotate: "-1.5deg" }, { scaleX: 1 }],
                  },
                  !reduced && {
                    animationName: {
                      from: { transform: [{ rotate: "-1.5deg" }, { scaleX: 0 }] },
                      to: { transform: [{ rotate: "-1.5deg" }, { scaleX: 1 }] },
                    },
                    animationDuration: 360,
                    animationDelay: 260,
                    animationTimingFunction: EASE_OUT,
                    animationFillMode: "backwards",
                  },
                ]}
              />
            )}
            <ThemedText variant="display" style={style}>
              {token}
            </ThemedText>
          </View>
        )),
      ])}
    </View>
  );
}

/** A step's reasons on a card of the page's pastel, each led by a crayon sticker. */
export function RoomReasons({ tint, reasons }: { tint: string; reasons: { sticker: ImageSource; text: string }[] }) {
  return (
    <View style={[styles.reasons, { backgroundColor: tint }]}>
      {reasons.map(({ sticker, text }, index) => (
        <View key={text} style={styles.reason}>
          <Image
            source={sticker}
            contentFit="contain"
            accessible={false}
            style={[styles.reasonSticker, index === 1 && styles.reasonTilt]}
          />
          <ThemedText style={styles.reasonText}>{text}</ThemedText>
        </View>
      ))}
    </View>
  );
}

const styles = StyleSheet.create({
  absolute: { position: "absolute" },
  circle: { flex: 1, opacity: 0.55 },
  fromBottom: { transformOrigin: "50% 100%" },
  // iOS draws a shadow from the image's own outline when the view has no background of its own.
  stickerShadow: {
    shadowColor: Gallery.ink,
    shadowOpacity: 0.22,
    shadowRadius: 5,
    shadowOffset: { width: 0, height: 6 },
  },
  badge: {
    flex: 1,
    alignItems: "center",
    justifyContent: "center",
    borderColor: Gallery.surface,
    backgroundColor: Gallery.accent,
  },
  headline: { flexDirection: "row", flexWrap: "wrap" },
  centered: { justifyContent: "center" },
  lineBreak: { width: "100%" },
  highlight: { position: "absolute", borderRadius: 4, transformOrigin: "0% 50%" },
  reasons: { gap: Spacing.compact, padding: Spacing.three, borderRadius: Spacing.three },
  reason: { flexDirection: "row", gap: Spacing.compact, alignItems: "center" },
  reasonSticker: { width: 34, height: 34 },
  reasonTilt: { transform: [{ rotate: "-6deg" }] },
  reasonText: { flex: 1 },
});
