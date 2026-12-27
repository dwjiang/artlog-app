import { Button, Column, Host, Row, Text } from "@expo/ui";
import { Background, Namespace, RoundedRectangle } from "@expo/ui/swift-ui";
import {
  accessibilityAddTraits,
  accessibilityElement,
  accessibilityLabel,
  Animation,
  animation,
  buttonStyle,
  contentShape,
  dynamicTypeSize,
  font,
  foregroundStyle,
  frame,
  matchedGeometryEffect,
  opacity,
  padding,
  shapes,
} from "@expo/ui/swift-ui/modifiers";
import { useId } from "react";
import { useWindowDimensions } from "react-native";

import { CompactBarMaxTypeSize, Gallery, Motion, Radius, Spacing } from "@/constants/theme";
import { useReducedMotion } from "@/hooks/use-reduced-motion";
import { playSelectionHaptic } from "@/lib/ui/haptics";

const SEGMENT_MIN_HEIGHT = 44;

export function NativeSegmentedPicker<T extends string>({
  label,
  value,
  options,
  onChange,
  disabled = false,
  grouped = false,
  singleRow = false,
  compact = false,
}: {
  label: string;
  value?: T;
  options: { value: T; label: string }[];
  onChange: (value: T) => void;
  disabled?: boolean;
  /** Darkens the track, which otherwise matches a grouped (gray) page. */
  grouped?: boolean;
  /**
   * Keeps short labels side by side at the largest text sizes, as iOS segmented controls do: like a tab bar's, they
   * stop growing at the largest standard size.
   */
  singleRow?: boolean;
  /** Makes the whole track one tap target tall, to line up with a button beside it. */
  compact?: boolean;
}) {
  const { fontScale } = useWindowDimensions();
  const reduced = useReducedMotion();
  const namespace = useId();
  const stacked = !singleRow && fontScale >= 1.5;
  const Layout = stacked ? Column : Row;
  const selectedIndex = options.findIndex((option) => option.value === value);
  const track = grouped ? Gallery.separator : Gallery.segmentTrack;
  const inactiveColor = grouped ? Gallery.widgetCaption : Gallery.muted;
  // A compact track's segments run to its edges, and only the selection inside them is inset.
  const inset = compact ? 0 : Spacing.one;
  // Segments and the track's padding at their minimum, so Yoga reserves the control before SwiftUI first sizes it.
  const rows = stacked ? options.length : 1;
  const minHeight = rows * SEGMENT_MIN_HEIGHT + (rows - 1) * inset + 2 * inset;
  return (
    // The enclosing screen handles insets; a native safe area would push the control down as it scrolls off the top.
    <Host
      key={fontScale}
      matchContents={{ vertical: true }}
      ignoreSafeArea="all"
      colorScheme="light"
      style={{ minHeight, width: "100%" }}
    >
      <Namespace id={namespace}>
        <Layout
          alignment="center"
          spacing={inset}
          style={{
            backgroundColor: track,
            borderRadius: stacked ? Radius.sheet : Radius.full,
            padding: inset,
          }}
          modifiers={[
            accessibilityElement("contain"),
            accessibilityLabel(label),
            ...(singleRow ? [dynamicTypeSize({ max: CompactBarMaxTypeSize })] : []),
            frame({ maxWidth: Infinity }),
            opacity(disabled ? 0.55 : 1),
            // The selection slides to the chosen segment: its shape carries one geometry id across them.
            ...(reduced ? [] : [animation(Animation.easeOut({ duration: Motion.state / 1000 }), selectedIndex)]),
          ]}
        >
          {options.map((option) => {
            const selected = option.value === value;
            const color = selected ? Gallery.accent : inactiveColor;
            return (
              <Button
                key={option.value}
                variant="text"
                disabled={disabled}
                onPress={() => {
                  if (!selected) playSelectionHaptic();
                  onChange(option.value);
                }}
                modifiers={[
                  buttonStyle("plain"),
                  accessibilityLabel(option.label),
                  accessibilityAddTraits(selected ? ["isSelected"] : []),
                  frame({ maxWidth: Infinity }),
                ]}
              >
                <Background>
                  <Row
                    alignment="center"
                    spacing={Spacing.one}
                    style={{
                      paddingHorizontal: Spacing.two,
                      paddingVertical: Spacing.two,
                    }}
                    modifiers={[
                      frame({ maxWidth: Infinity, minHeight: SEGMENT_MIN_HEIGHT }),
                      contentShape(shapes.rectangle()),
                    ]}
                  >
                    <Text
                      textStyle={{ color }}
                      modifiers={[
                        font({
                          textStyle: "subheadline",
                          weight: selected ? "semibold" : "regular",
                        }),
                      ]}
                    >
                      {option.label}
                    </Text>
                  </Row>
                  <Background.Content>
                    {selected ? (
                      <RoundedRectangle
                        cornerRadius={stacked ? Radius.card : Radius.full}
                        modifiers={[
                          foregroundStyle(Gallery.segmentSelection),
                          matchedGeometryEffect("selection", namespace),
                          ...(compact ? [padding({ all: Spacing.one })] : []),
                        ]}
                      />
                    ) : (
                      <RoundedRectangle
                        cornerRadius={stacked ? Radius.card : Radius.full}
                        modifiers={[foregroundStyle(track)]}
                      />
                    )}
                  </Background.Content>
                </Background>
              </Button>
            );
          })}
        </Layout>
      </Namespace>
    </Host>
  );
}
