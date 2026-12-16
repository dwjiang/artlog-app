import { useState } from "react";
import { StyleSheet, View } from "react-native";
import Animated, { cubicBezier } from "react-native-reanimated";

import { Gallery } from "@/constants/theme";

/** How long the burst takes to fall through the screen. */
export const CONFETTI_MS = 1250;
const COLORS = [
  Gallery.accent,
  Gallery.pastels.peach.deep,
  Gallery.pastels.mint.deep,
  Gallery.pastels.lilac.deep,
  Gallery.pastels.butter.deep,
  Gallery.pastels.blue.deep,
  "#F2C94C",
  "#D64545",
];
const FALL = cubicBezier(0.35, 0.1, 0.7, 1);

type Piece = {
  left: number;
  top: number;
  width: number;
  height: number;
  round: boolean;
  dx: number;
  spin: number;
  duration: number;
  delay: number;
};

function pieces(count: number): Piece[] {
  const r = Math.random;
  return Array.from({ length: count }, (_, index) => {
    const round = r() < 0.3;
    const width = round ? 8 + r() * 4 : 7 + r() * 4;
    return {
      left: r() * 100,
      top: -30 - r() * 160 + (index % 3 === 0 ? r() * 320 : 0),
      width,
      height: round ? width : 12 + r() * 8,
      round,
      dx: (r() - 0.5) * 160,
      spin: (r() < 0.5 ? -1 : 1) * (360 + r() * 540),
      duration: 950 + r() * 250,
      delay: r() * 160,
    };
  });
}

/** A one-time burst of paper confetti over the whole screen, for finishing the welcome. */
export function Confetti({ height }: { height: number }) {
  const [burst] = useState(() => pieces(70));
  return (
    <View
      pointerEvents="none"
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      style={StyleSheet.absoluteFill}
    >
      {burst.map((piece, index) => (
        <Animated.View
          key={index}
          style={{
            position: "absolute",
            left: `${piece.left}%`,
            top: piece.top,
            width: piece.width,
            height: piece.height,
            borderRadius: piece.round ? piece.width / 2 : 1.5,
            backgroundColor: COLORS[index % COLORS.length],
            transform: [{ translateY: height + 240 }],
            animationName: {
              from: { transform: [{ translateX: 0 }, { translateY: 0 }, { rotate: "0deg" }] },
              to: {
                transform: [{ translateX: piece.dx }, { translateY: height + 240 }, { rotate: `${piece.spin}deg` }],
              },
            },
            animationDuration: piece.duration,
            animationDelay: piece.delay,
            animationTimingFunction: FALL,
            animationFillMode: "backwards",
          }}
        />
      ))}
    </View>
  );
}
