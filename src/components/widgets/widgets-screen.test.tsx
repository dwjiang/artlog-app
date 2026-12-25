import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import { Dimensions } from "react-native";

import type { WidgetSettings } from "@/lib/widgets/widget-settings";

import { WidgetsScreen } from "./widgets-screen";

const mockUpdate = jest.fn();
const mockArtwork = {
  id: "monet",
  title: "Water Lilies",
  artist: "Claude Monet",
  paths: [],
  uri: "file:///painting.jpg",
  aspect: 3.7,
  museum: "Musée de l’Orangerie",
  visitId: "paris",
  visitedOn: "2026-06-14",
};
let mockEmpty = false;
let mockUnavailable = false;
let mockError: string | undefined;

jest.mock("@/lib/widgets/widget-provider", () => ({
  useWidgetCollection: () => {
    const { useState } = jest.requireActual<typeof import("react")>("react");
    const { defaultWidgetSettings } = jest.requireActual("@/lib/widgets/widget-settings");
    const [preferences, setPreferences] = useState<WidgetSettings>(defaultWidgetSettings);
    return {
      preferences,
      sourceUnavailable: mockUnavailable,
      update: (patch: Partial<WidgetSettings>) => {
        mockUpdate(patch);
        setPreferences((value) => ({ ...value, ...patch }));
      },
      prepared: mockEmpty || mockError ? [] : [mockArtwork],
      artworks: mockEmpty ? [] : [mockArtwork],
      allArtworks: mockEmpty ? [] : [mockArtwork],
      visits: [
        {
          localId: "paris",
          venueName: "Musée de l’Orangerie",
          visitedOn: "2026-06-14",
        },
      ],
      encounters: [{ savedLocalId: "monet", visitLocalId: "paris", deletedAt: null }],
      loading: false,
      syncing: false,
      error: mockError,
      retry: jest.fn(),
    };
  },
}));

beforeEach(() => {
  mockEmpty = false;
  mockUnavailable = false;
  mockError = undefined;
  mockUpdate.mockClear();
});

it("preserves medium settings while previewing the small widget", async () => {
  await render(<WidgetsScreen />);
  await fireEvent.press(screen.getByRole("button", { name: /^Caption,/ }));
  await fireEvent.press(screen.getByRole("button", { name: "Title + artist" }));
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  await fireEvent.press(screen.getByRole("button", { name: "Small" }));
  expect(screen.queryByRole("button", { name: /^Painting frame,/ })).toBeNull();
  expect(screen.queryByRole("button", { name: /^Caption,/ })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Medium" }));
  expect(screen.getByRole("button", { name: "Caption, Title + artist" })).toBeOnTheScreen();
  expect(mockUpdate).toHaveBeenCalledTimes(1);
});

it("selects the actual visit or artwork and returns to the editor", async () => {
  await render(<WidgetsScreen />);
  await fireEvent.press(screen.getByRole("button", { name: /^Artwork source,/ }));
  // Reads the same with one saved artwork, as here, as with many.
  expect(
    screen.getByRole("button", { name: "Whole collection, Rotates through all your saved artworks." }),
  ).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: /^A visit,/ }));
  expect(
    screen
      .getAllByTestId("replay-mask")
      .some((mask) => within(mask).queryByRole("button", { name: /^Musée de l’Orangerie,/ })),
  ).toBe(true);
  await fireEvent.press(screen.getByRole("button", { name: /^Musée de l’Orangerie,/ }));
  expect(mockUpdate).toHaveBeenLastCalledWith({
    source: { kind: "visit", id: "paris" },
  });
  expect(screen.getByRole("button", { name: /Artwork source, A visit/ })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: /^Artwork source,/ }));
  await fireEvent.press(screen.getByRole("button", { name: /^One artwork,/ }));
  expect(
    screen
      .getAllByTestId("replay-mask")
      .some((mask) => within(mask).queryByRole("button", { name: "Water Lilies, Claude Monet" })),
  ).toBe(true);
  await fireEvent.press(screen.getByRole("button", { name: "Water Lilies, Claude Monet" }));
  expect(mockUpdate).toHaveBeenLastCalledWith({
    source: { kind: "artwork", id: "monet" },
  });
  expect(screen.getByRole("button", { name: "Artwork source, One artwork · Water Lilies" })).toBeOnTheScreen();
});

it("returns from an empty visit or artwork picker without changing the source", async () => {
  mockEmpty = true;
  await render(<WidgetsScreen />);
  await fireEvent.press(screen.getByRole("button", { name: /^Artwork source,/ }));
  await fireEvent.press(screen.getByRole("button", { name: /^A visit,/ }));
  expect(screen.getByRole("header", { name: "No visits with saved artwork yet." })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Back to artwork source" }));
  await fireEvent.press(screen.getByRole("button", { name: /^One artwork,/ }));
  expect(screen.getByRole("header", { name: "No saved artworks yet." })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Back to artwork source" }));
  expect(screen.getByRole("header", { name: "Artwork Source" })).toBeOnTheScreen();
  expect(mockUpdate).not.toHaveBeenCalled();
});

it("fills the sheet with three swatches across, or two at larger text sizes", async () => {
  const window = Dimensions.get("window");
  const phone = { width: 402, height: 874, scale: 3, fontScale: 1 };
  const swatches = () => screen.getAllByRole("button", { name: / background$/ });
  try {
    Dimensions.set({ window: phone });
    await render(<WidgetsScreen />);
    await fireEvent.press(screen.getByRole("button", { name: /^Widget color,/ }));
    await fireEvent(swatches()[0], "layout", { nativeEvent: { layout: { width: 380, height: 600 } } });
    // 312 points inside the sheet gutters and panel padding, with 12 between swatches.
    expect(swatches()).toHaveLength(6);
    for (const swatch of swatches()) expect(swatch.parent).toHaveStyle({ width: 96 });
    await act(() => Dimensions.set({ window: { ...phone, fontScale: 1.6 } }));
    for (const swatch of swatches()) expect(swatch.parent).toHaveStyle({ width: 150 });
  } finally {
    await act(() => Dimensions.set({ window }));
  }
});

it("updates the preset color and frame, disabling width when unframed", async () => {
  await render(<WidgetsScreen />);
  await fireEvent.press(screen.getByRole("button", { name: /^Widget color,/ }));
  await fireEvent.press(screen.getByRole("button", { name: "Sage background" }));
  expect(mockUpdate).toHaveBeenLastCalledWith({ color: "sage" });
  await fireEvent.press(screen.getByRole("button", { name: "Done" }));
  await fireEvent.press(screen.getByRole("button", { name: /^Painting frame,/ }));
  await fireEvent.press(screen.getByRole("button", { name: "No frame" }));
  expect(mockUpdate).toHaveBeenLastCalledWith({ frame: "none" });
  expect(screen.getByRole("button", { name: "Wide", disabled: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Walnut frame" }));
  await fireEvent.press(screen.getByRole("button", { name: "Wide", disabled: false }));
  expect(mockUpdate).toHaveBeenLastCalledWith({ frameWidth: "wide" });
});

it("shows all four setup steps together and dismisses with Got it", async () => {
  await render(<WidgetsScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "How to add the widget" }));
  expect(screen.getByRole("header", { name: "Add to Home Screen" })).toBeOnTheScreen();
  for (const text of [
    /an empty area on your Home Screen/,
    /at the top left, then Add Widget in the menu/,
    /and tap it\. Swipe to choose a size/,
    /Back on your Home Screen, tap Done/,
  ]) {
    expect(screen.getByText(text)).toBeOnTheScreen();
  }
  await fireEvent.press(screen.getByRole("button", { name: "Got it" }));
  expect(screen.queryByRole("header", { name: "Add to Home Screen" })).toBeNull();
});

it("explains how to populate an empty widget", async () => {
  mockEmpty = true;
  await render(<WidgetsScreen />);
  expect(screen.getByText("Save a painting to see it in your widget.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "How to add the widget" })).toBeOnTheScreen();
});

it("offers Retry instead of blaming the source when the widget could not update", async () => {
  mockError = "Your widget could not update. Try again.";
  await render(<WidgetsScreen />);
  expect(screen.getByRole("alert", { name: mockError })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Retry" })).toBeOnTheScreen();
  expect(screen.queryByText(/^No photos are available/)).toBeNull();
});

it("names a chosen visit unavailable while the widget shows the whole collection instead", async () => {
  const view = await render(<WidgetsScreen />);
  await fireEvent.press(screen.getByRole("button", { name: /^Artwork source,/ }));
  await fireEvent.press(screen.getByRole("button", { name: /^A visit,/ }));
  await fireEvent.press(screen.getByRole("button", { name: /^Musée de l’Orangerie,/ }));
  expect(screen.getByRole("button", { name: "Artwork source, A visit · Musée de l’Orangerie" })).toBeOnTheScreen();

  mockUnavailable = true;
  await view.rerender(<WidgetsScreen />);
  expect(screen.getByRole("button", { name: "Artwork source, A visit · Visit unavailable" })).toBeOnTheScreen();
});
