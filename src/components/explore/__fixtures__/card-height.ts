import type { screen } from "@testing-library/react-native";
import { Dimensions, StyleSheet, type TextStyle } from "react-native";

type HostElement = ReturnType<typeof screen.getByTestId>;

/** Jest has no layout engine, so this adds up how tall a card is from its styles, taking every text as one line. */
export function cardHeight(element: HostElement): number {
  const style: TextStyle = StyleSheet.flatten(element.props.style) ?? {};
  const { position, height, minHeight = 0, lineHeight = 0, flexDirection } = style;
  if (position === "absolute") return 0;
  if (typeof height === "number") return height;
  const { gap = 0, paddingTop = 0, paddingBottom = 0, borderWidth = 0 } = style as Record<string, number>;
  if (element.type === "Text") return Math.max(minHeight as number, lineHeight * Dimensions.get("window").fontScale);
  const children = element.children.filter((child) => typeof child !== "string").map(cardHeight);
  const content =
    flexDirection === "row"
      ? Math.max(0, ...children)
      : children.reduce((sum, child) => sum + child, 0) + gap * Math.max(0, children.length - 1);
  return Math.max(minHeight as number, content + paddingTop + paddingBottom + 2 * borderWidth);
}
