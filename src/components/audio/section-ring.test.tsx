import { render, screen } from "@testing-library/react-native";
import type { ViewProps } from "react-native";

import { Gallery } from "@/constants/theme";
import type { GuideTimeline } from "@/lib/audio/guide-timeline";

import { SectionRing } from "./section-ring";

jest.mock("@shopify/react-native-skia", () => {
  const { View } = jest.requireActual("react-native");
  return {
    Canvas: View,
    Path: ({ color, start, end }: { color: string; start: number; end: number }) =>
      typeof end === "number" && <View testID={color} accessibilityValue={{ min: start, now: end }} />,
  };
});
jest.mock("@/lib/audio/use-generated-range", () => ({ useGeneratedRange: () => ({ get: () => 0 }) }));

const section = (title: string, start: number, end: number) => ({
  section: "story" as const,
  title,
  sentence: 0,
  start,
  end,
});
const timeline: GuideTimeline = {
  starts: [0, 20, 60],
  length: 80,
  sections: [section("Opening", 0, 20), section("The story", 20, 60), section("Takeaway", 60, 80)],
};

/** How much of each section's arc is drawn as played, from 0 to 1. */
function played() {
  const track = screen
    .getAllByTestId("rgba(120, 120, 128, 0.32)")
    .map((view) => (view.props as ViewProps).accessibilityValue!);
  return screen.getAllByTestId(Gallery.accent).map((view, index) => {
    const { min = 0, now = 0 } = (view.props as ViewProps).accessibilityValue!;
    return Number(((now - min) / (track[index].now! - min)).toFixed(2));
  });
}
const ring = (position: number) => (
  <SectionRing size={34} timeline={timeline} scale={80} position={position} available={0} />
);

it("fills the sections already heard and part of the current one", async () => {
  await render(ring(0));
  expect(played()).toEqual([0, 0, 0]);
  await screen.rerender(ring(40));
  expect(played()).toEqual([1, 0.5, 0]);
  await screen.rerender(ring(80));
  expect(played()).toEqual([1, 1, 1]);
  await screen.rerender(ring(10));
  expect(played()).toEqual([0.5, 0, 0]);
});

it("draws one ring before the sections are known", async () => {
  await render(<SectionRing size={34} scale={80} position={20} available={0} />);
  expect(played()).toEqual([0.25]);
});
