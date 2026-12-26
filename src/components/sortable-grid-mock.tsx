import type { ReactNode } from "react";
import { View } from "react-native";

type GridProps = {
  data: any[];
  keyExtractor: (item: any) => string;
  renderItem: (info: { item: any; index: number }) => ReactNode;
  onDragEnd: (event: any) => void;
};

// Drag gestures cannot run under Jest, so the grid renders its items in order and records its props for reordering.
export const mockGrid = jest.fn(({ data, keyExtractor, renderItem }: GridProps) => (
  <View>
    {data.map((item, index) => (
      <View key={keyExtractor(item)}>{renderItem({ item, index })}</View>
    ))}
  </View>
));
