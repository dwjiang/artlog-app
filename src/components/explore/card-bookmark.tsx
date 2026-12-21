import type { ReactNode } from "react";
import { StyleSheet, View } from "react-native";

import { ThemedText as Text, useTextScale } from "@/components/themed-text";
import { Fonts, Gallery, Radius, Spacing } from "@/constants/theme";

const TEXT_TOP = 2;
const TITLE_LINE = 22;
const TARGET = 44;
const GLYPH = 21;

/** A sideways card's text under its picture, with a title that leaves room for the bookmark beside it. */
export const cardText = StyleSheet.create({
  card: { borderRadius: Radius.panel, backgroundColor: Gallery.surface, overflow: "hidden" },
  content: { gap: Spacing.two, paddingBottom: Spacing.three },
  text: { paddingTop: TEXT_TOP, paddingHorizontal: Spacing.three },
  title: {
    fontFamily: Fonts.display,
    fontSize: 17,
    lineHeight: TITLE_LINE,
    letterSpacing: -0.2,
    color: Gallery.ink,
    paddingRight: GLYPH + Spacing.two,
  },
});

export function CardTitle({ children }: { children: string }) {
  const scale = useTextScale();
  return (
    <Text style={[cardText.title, { minHeight: 2 * TITLE_LINE * scale }]} numberOfLines={2}>
      {children}
    </Text>
  );
}

/**
 * Holds the bookmark of a card that stacks its picture, `imageHeight` tall, a `Spacing.two` gap and its text: the target
 * centers on the title's first line, with the same inset as the text.
 */
export function CardBookmark({ imageHeight, children }: { imageHeight: number; children: ReactNode }) {
  const scale = useTextScale();
  const top = imageHeight + Spacing.two + TEXT_TOP + (TITLE_LINE * scale - TARGET) / 2;
  return <View style={[styles.slot, { top }]}>{children}</View>;
}

const styles = StyleSheet.create({ slot: { position: "absolute", right: Spacing.three - (TARGET - GLYPH) / 2 } });
