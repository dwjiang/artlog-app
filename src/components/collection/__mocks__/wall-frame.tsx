import type { ReactNode } from "react";
import { View } from "react-native";

// The frame is decoration with nothing to read, so tests find it by its finish.
export function WallFrame({ frame, children }: { frame: string; children: ReactNode }) {
  return <View testID={`frame-${frame}`}>{children}</View>;
}
