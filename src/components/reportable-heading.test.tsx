import { render, screen } from "@testing-library/react-native";
import { StyleSheet, Text, useWindowDimensions } from "react-native";

import { CompactBarMaxTextScale } from "@/constants/theme";
import type { ContentReportTarget } from "@/lib/social/report";

import type { Id } from "../../convex/_generated/dataModel";
import { ReportableHeading } from "./reportable-heading";

jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: jest.fn(() => ({ width: 402, height: 874, scale: 3, fontScale: 1 })),
}));
jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));

const report: ContentReportTarget = {
  kind: "audio",
  artworkId: "artwork-1" as Id<"artworks">,
  renderId: "render-1",
};
const LARGEST_TEXT_SCALE = 3.571;

// The flag is drawn, not read: VoiceOver hears only the button's label.
function flagWidth() {
  const [flag] = screen.getByRole("button", { name: "Report audio" }).children;
  return typeof flag === "string" ? undefined : StyleSheet.flatten(flag.props.style).width;
}

it.each([
  {
    title: "grows the flag with Report's text at the largest text size",
    cap: undefined,
    flagScale: LARGEST_TEXT_SCALE,
  },
  {
    title: "stops the flag where a capped heading stops Report's text",
    cap: CompactBarMaxTextScale,
    flagScale: CompactBarMaxTextScale,
  },
])("$title", async ({ cap, flagScale }) => {
  const setTextScale = (fontScale: number) =>
    jest.mocked(useWindowDimensions).mockReturnValue({ width: 402, height: 874, scale: 3, fontScale });
  const heading = () => (
    <ReportableHeading report={report} maxFontSizeMultiplier={cap}>
      <Text>Transcript</Text>
    </ReportableHeading>
  );
  setTextScale(1);
  await render(heading());
  const width = flagWidth()!;
  setTextScale(LARGEST_TEXT_SCALE);
  await screen.rerender(heading());
  expect(flagWidth()).toBeCloseTo(width * flagScale);
  expect(screen.getByText("Report").props.maxFontSizeMultiplier).toBe(cap);
});
