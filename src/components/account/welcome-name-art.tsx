import { Image, type ImageSource } from "expo-image";
import { StyleSheet, View } from "react-native";
import Animated from "react-native-reanimated";

import { Gallery } from "@/constants/theme";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { AVATAR_IMAGES } from "@/lib/social/avatar-images";
import type { AvatarId } from "@/shared/social/avatars";

import { castFrame, EASE_OUT, ROOMS, RoomArt, type Stage } from "./welcome-room";

/** Artemisia's brush, hand, arm and easel ledge, cut from her sticker, drawn over whatever is on her canvas. */
const FRONT = require("../../../assets/images/onboarding/stickers/cast-artemisia-front.webp");
/** The canvas face on her sticker, as fractions of it; its sides lean right by `CANVAS_LEAN`. */
const CANVAS = { left: 0.112, top: 0.228, width: 0.282, height: 0.53 };
const CANVAS_LEAN = "11deg";
/** When her stroke finishes the picture, and when a copy of it lands in the avatar beside the name. */
export const PAINTED_AT = 1080;
const FLIGHT = { delay: 1120, duration: 720 };
export const LANDED_AT = FLIGHT.delay + FLIGHT.duration;

export type ShownPicture = { photoUrl?: string; avatar?: AvatarId };
type Rect = { left: number; top: number; width: number; height: number };

export function pictureSource(picture: ShownPicture): ImageSource | number | undefined {
  if (picture.photoUrl) return { uri: picture.photoUrl };
  return picture.avatar ? AVATAR_IMAGES[picture.avatar] : undefined;
}

/** Where the canvas face sits relative to the sheet's top left corner. */
export function canvasFrame(stage: Stage, sheetLeft: number): Rect {
  const frame = castFrame(ROOMS.name, stage);
  return {
    left: frame.left - sheetLeft + CANVAS.left * frame.width,
    top: frame.top - stage.sheet + CANVAS.top * frame.height,
    width: CANVAS.width * frame.width,
    height: CANVAS.height * frame.height,
  };
}

/** The Name step's picture: Artemisia at her easel, painting the visitor's profile picture onto the canvas. */
export function NameArt({ stage, picture }: { stage: Stage; picture: ShownPicture }) {
  const reduced = useReducedMotion();
  const source = pictureSource(picture);
  return (
    <RoomArt room={ROOMS.name} stage={stage}>
      <View
        style={[
          styles.canvas,
          {
            left: `${CANVAS.left * 100}%`,
            top: `${CANVAS.top * 100}%`,
            width: `${CANVAS.width * 100}%`,
            height: `${CANVAS.height * 100}%`,
          },
        ]}
      >
        {source && (
          <Animated.View
            key={picture.photoUrl ?? picture.avatar}
            style={[
              StyleSheet.absoluteFill,
              !reduced && {
                animationName: {
                  from: { opacity: 0.2, transform: [{ scale: 0.8 }] },
                  to: { opacity: 1, transform: [{ scale: 1 }] },
                },
                animationDuration: 340,
                animationTimingFunction: EASE_OUT,
              },
            ]}
          >
            <Image
              source={source}
              cachePolicy="memory"
              contentFit="cover"
              accessible={false}
              style={StyleSheet.absoluteFill}
            />
          </Animated.View>
        )}
        {/* Her stroke: the canvas's white lifts off from the top, uncovering the picture. */}
        <Animated.View
          style={[
            styles.unpainted,
            { transform: [{ scaleY: 0 }] },
            !reduced && {
              animationName: { from: { transform: [{ scaleY: 1 }] }, to: { transform: [{ scaleY: 0 }] } },
              animationDuration: PAINTED_AT - 560,
              animationDelay: 560,
              animationTimingFunction: EASE_OUT,
              animationFillMode: "backwards",
            },
          ]}
        />
      </View>
      <Image source={FRONT} contentFit="contain" accessible={false} style={StyleSheet.absoluteFill} />
    </RoomArt>
  );
}

/**
 * A copy of the painted picture lifting off the canvas and shrinking into the avatar beside the name field. Both rects
 * are in the sheet's points. The avatar takes over on landing.
 */
export function PictureFlight({
  picture,
  from,
  to,
  onLanded,
}: {
  picture: ShownPicture;
  from: Rect;
  to: Rect;
  onLanded: () => void;
}) {
  const source = pictureSource(picture);
  const lifted = {
    left: from.left + 4 - from.width * 0.02,
    top: from.top - 20 + from.height * 0.1,
    width: from.width * 1.04,
    height: from.height * 0.8,
  };
  return (
    <Animated.View
      pointerEvents="none"
      onCSSAnimationEnd={onLanded}
      style={[
        styles.flyer,
        to,
        { borderRadius: to.width / 2 },
        {
          animationName: {
            "0%": { ...from, opacity: 1, borderRadius: 0, transform: [{ skewX: CANVAS_LEAN }, { rotate: "0deg" }] },
            "30%": { ...lifted, opacity: 1, borderRadius: 22, transform: [{ skewX: "0deg" }, { rotate: "-3deg" }] },
            "100%": {
              ...to,
              opacity: 1,
              borderRadius: to.width / 2,
              transform: [{ skewX: "0deg" }, { rotate: "0deg" }],
            },
          },
          // No fill: the copy stays hidden until it lifts off, and after it lands.
          animationDuration: FLIGHT.duration,
          animationDelay: FLIGHT.delay,
          animationTimingFunction: EASE_OUT,
        },
      ]}
    >
      {source && (
        <Image
          source={source}
          cachePolicy="memory"
          contentFit="cover"
          accessible={false}
          style={StyleSheet.absoluteFill}
        />
      )}
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  canvas: {
    position: "absolute",
    overflow: "hidden",
    backgroundColor: Gallery.surface,
    transform: [{ skewX: CANVAS_LEAN }],
  },
  unpainted: { position: "absolute", inset: 0, backgroundColor: Gallery.surface, transformOrigin: "50% 100%" },
  flyer: {
    position: "absolute",
    overflow: "hidden",
    opacity: 0,
    backgroundColor: Gallery.surface,
    boxShadow: "0 18px 26px -10px rgba(8, 11, 16, 0.5)",
  },
});
