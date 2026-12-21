import type { ReactNode } from "react";
import { ScrollView, StyleSheet, View, useWindowDimensions } from "react-native";

import { MotionPressable } from "@/components/motion-pressable";
import { ThemedText as Text } from "@/components/themed-text";
import { Gallery } from "@/constants/theme";
import { type WallFrame as Frame } from "@/lib/wall/wall-layout";
import { wallAspect } from "@/shared/wall/arrangement";
import { fitWallFrame, wallFrameInset, WALL_FRAMES as wallFrames } from "@/shared/wall/frames";

import { type FramedPicture, WallArtwork } from "./wall-artwork";
import { WallFrame } from "./wall-frame";

function WallChoice({
  label,
  selected,
  onPress,
  children,
  width,
  disabled = false,
  previewSize,
}: {
  label: string;
  selected: boolean;
  onPress: () => void;
  children: ReactNode;
  width: number;
  disabled?: boolean;
  previewSize: { width: number; height: number };
}) {
  // Keep the Skia frame in the React Native view hierarchy so its texture appears in the thumbnail.
  return (
    <MotionPressable
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ selected }}
      onPress={onPress}
      disabled={disabled}
      style={[styles.choice, { width }, disabled && styles.disabled]}
    >
      <View
        pointerEvents="none"
        style={[styles.preview, { width: previewSize.width + 6, height: previewSize.height + 8 }]}
      >
        {children}
      </View>
      <Text style={[styles.label, selected && styles.selected]}>{label}</Text>
    </MotionPressable>
  );
}

export function WallFramePicker({
  value,
  onChange,
  disabled = false,
  piece,
  gridWidth,
}: {
  value: Frame;
  onChange: (value: Frame) => void;
  disabled?: boolean;
  piece?: FramedPicture;
  /** Lays the frames out in a grid this wide, with larger previews, instead of one row that scrolls sideways. */
  gridWidth?: number;
}) {
  const { fontScale } = useWindowDimensions();
  const room = gridWidth ? GRID_PREVIEW : ROW_PREVIEW;
  const rowWidth = CHOICE_WIDTH * fontScale;
  const columns = gridWidth && Math.max(1, Math.floor(gridWidth / (rowWidth + CHOICE_GAP)));
  const width = gridWidth && columns ? Math.floor(gridWidth / columns) : rowWidth;
  const choices = wallFrames.map((finish) => (
    <WallChoice
      key={finish.value}
      label={finish.name}
      width={width}
      selected={finish.value === value}
      disabled={disabled}
      onPress={() => onChange(finish.value)}
      previewSize={room}
    >
      {piece ? (
        <WallArtwork
          piece={{ ...piece, layout: { frame: finish.value } }}
          width={fitWallFrame(finish.value, wallAspect(piece), room).width}
        />
      ) : (
        <WallFrame frame={finish.value} width={38} height={28}>
          <View
            style={{
              width: 38 - wallFrameInset(finish.value, 38) * 2,
              height: 28 - wallFrameInset(finish.value, 38) * 2,
              backgroundColor: Gallery.fill,
            }}
          />
        </WallFrame>
      )}
    </WallChoice>
  ));
  return gridWidth ? (
    <View style={styles.grid}>{choices}</View>
  ) : (
    <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.frames}>
      {choices}
    </ScrollView>
  );
}

const CHOICE_WIDTH = 94;
const CHOICE_GAP = 8;
const ROW_PREVIEW = { width: 64, height: 48 };
const GRID_PREVIEW = { width: 88, height: 68 };
const styles = StyleSheet.create({
  choice: { alignItems: "center", gap: 7, minHeight: 72, paddingVertical: 4 },
  disabled: { opacity: 0.5 },
  label: { fontSize: 13, color: Gallery.muted, textAlign: "center", paddingHorizontal: 4, paddingVertical: 2 },
  selected: { fontWeight: "600", color: Gallery.accent, backgroundColor: Gallery.highlight },
  preview: { alignItems: "center", justifyContent: "center" },
  frames: { alignItems: "flex-start", gap: CHOICE_GAP, paddingBottom: 4 },
  grid: { flexDirection: "row", flexWrap: "wrap", alignItems: "flex-start", rowGap: CHOICE_GAP },
});
