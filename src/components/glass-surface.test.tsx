import { act, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo, DeviceEventEmitter } from "react-native";

import { GlassSurface } from "./glass-surface";
import { ThemedText } from "./themed-text";

const mockGlassRender = jest.fn();
jest.mock("expo-glass-effect", () => ({
  isLiquidGlassAvailable: () => true,
  GlassView: ({ children }: { children: import("react").ReactNode }) => {
    mockGlassRender();
    const { View } = jest.requireActual("react-native");
    return <View accessibilityLabel="Camera glass">{children}</View>;
  },
}));

it("replaces camera glass with an opaque backing when Reduce Transparency changes", async () => {
  jest.spyOn(AccessibilityInfo, "isReduceTransparencyEnabled").mockResolvedValue(false);
  jest
    .spyOn(AccessibilityInfo, "addEventListener")
    .mockImplementation((event, listener) => DeviceEventEmitter.addListener(event, listener));
  await render(
    <GlassSurface>
      <ThemedText>Capture artwork</ThemedText>
    </GlassSurface>,
  );
  expect(screen.getByLabelText("Camera glass")).toBeOnTheScreen();
  await act(() => DeviceEventEmitter.emit("reduceTransparencyChanged", true));
  expect(screen.queryByLabelText("Camera glass")).toBeNull();
  expect(screen.getByText("Capture artwork")).toBeOnTheScreen();
  await act(() => DeviceEventEmitter.emit("reduceTransparencyChanged", false));
  expect(screen.getByLabelText("Camera glass")).toBeOnTheScreen();
  await screen.unmount();
  jest.restoreAllMocks();
});

it("draws a surface that appears later opaque from its first frame while Reduce Transparency is on", async () => {
  jest.spyOn(AccessibilityInfo, "isReduceTransparencyEnabled").mockResolvedValue(true);
  const first = await render(<GlassSurface />);
  await first.unmount();
  mockGlassRender.mockClear();
  await render(
    <GlassSurface>
      <ThemedText>Capture artwork</ThemedText>
    </GlassSurface>,
  );
  expect(screen.getByText("Capture artwork")).toBeOnTheScreen();
  expect(mockGlassRender).not.toHaveBeenCalled();
  await screen.unmount();
  jest.restoreAllMocks();
});
