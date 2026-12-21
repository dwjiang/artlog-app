import { act, fireEvent, render as renderComponent, screen } from "@testing-library/react-native";
import { useState, type ReactElement, type ReactNode } from "react";
import { Dimensions } from "react-native";
import { SafeAreaProvider, type SafeAreaProviderProps } from "react-native-safe-area-context";

import { scrollViewHolding } from "@/components/scroll-view.testing";
import type { SavedWork } from "@/db/schema";
import { playToggleHaptic } from "@/lib/ui/haptics";
import { LIMITS } from "@/shared/journal/limits";
import type { WallPiece } from "@/shared/wall/arrangement";

import { WallArtworkPicker } from "./wall-artwork-picker";

jest.mock("expo-router", () => ({ useSegments: () => [] }));
jest.mock("@/lib/ui/haptics");

jest.mock("react-native-safe-area-context", () => {
  const actual = jest.requireActual("react-native-safe-area-context");
  return {
    ...actual,
    SafeAreaProvider: (props: SafeAreaProviderProps) => (
      <actual.SafeAreaProvider {...props} testID="native-safe-area" />
    ),
  };
});

const originalWindow = Dimensions.get("window");
beforeEach(() => Dimensions.set({ window: { ...originalWindow, fontScale: 1 } }));
afterEach(() => Dimensions.set({ window: originalWindow }));

function PresentingTab({ children }: { children: ReactNode }) {
  return (
    <SafeAreaProvider
      initialMetrics={{
        frame: { x: 300, y: 0, width: 651, height: 669 },
        insets: { top: 0, bottom: 0, left: 0, right: 84 },
      }}
    >
      {children}
    </SafeAreaProvider>
  );
}

function render(ui: ReactElement) {
  return renderComponent(ui, { wrapper: PresentingTab });
}
const work = (localId: string, title: string, artist: string, savedAt = 1): SavedWork =>
  ({
    localId,
    title,
    artist,
    savedAt,
    owner: "account:a",
    deletedAt: null,
    syncedBy: "device-a",
    cropPath: null,
  }) as SavedWork;
const works = [work("a", "Sunflowers", "Vincent van Gogh"), work("b", "Water Lilies", "Claude Monet", 2)];
const onAdd = jest.fn();
function Picker({
  count = 0,
  pieces = [],
  artworks = works,
}: {
  count?: number;
  pieces?: WallPiece[];
  artworks?: SavedWork[];
}) {
  const [selectedIds, onChange] = useState<string[]>([]);
  return (
    <WallArtworkPicker
      works={artworks}
      visits={[{ localId: "paris", venueName: "Orsay", visitedOn: "2026-09-20", works: [works[1]] }]}
      pieces={pieces}
      selectedIds={selectedIds}
      count={count}
      signedIn
      disabled={false}
      onChange={onChange}
      onDismiss={jest.fn()}
      onAdd={() => onAdd(selectedIds)}
    />
  );
}

it("fits the modal's own frame after rotation while keeping selected artworks", async () => {
  await render(<Picker />);
  const providers = screen.getAllByTestId("native-safe-area");
  expect(providers).toHaveLength(2);
  const modalProvider = providers[1];
  await fireEvent(modalProvider, "insetsChange", {
    nativeEvent: {
      frame: { x: 0, y: 0, width: 951, height: 669 },
      insets: { top: 0, bottom: 0, left: 0, right: 84 },
    },
  });
  expect(screen.getByRole("checkbox", { name: "Sunflowers" })).toHaveStyle({ width: 198.25 });
  await fireEvent.press(screen.getByRole("checkbox", { name: "Sunflowers" }));

  await fireEvent(modalProvider, "insetsChange", {
    nativeEvent: {
      frame: { x: 0, y: 0, width: 402, height: 874 },
      insets: { top: 62, bottom: 34, left: 0, right: 0 },
    },
  });
  expect(screen.getByRole("checkbox", { name: "Sunflowers" })).toHaveStyle({ width: 178 });
  expect(screen.getByRole("checkbox", { name: "Sunflowers" })).toBeChecked();
  await fireEvent.press(screen.getByRole("button", { name: "Add 1 artwork to wall" }));
  expect(onAdd).toHaveBeenLastCalledWith(["a"]);
});

it("lets the search and filters scroll with the artworks in landscape, keeping the search", async () => {
  await render(<Picker />);
  await fireEvent.changeText(screen.getByLabelText("Search artworks"), "monet");
  expect(() => scrollViewHolding(screen.getByLabelText("Search artworks"))).toThrow("Not inside a scroll view");

  await act(() => Dimensions.set({ window: { ...originalWindow, width: 874, height: 402, fontScale: 1 } }));
  const grid = scrollViewHolding(screen.getByRole("checkbox", { name: "Water Lilies" }));
  expect(scrollViewHolding(screen.getByLabelText("Search artworks"))).toBe(grid);
  expect(screen.getByLabelText("Search artworks")).toHaveProp("value", "monet");
  expect(scrollViewHolding(screen.getByRole("button", { name: "Filter & Sort" }))).toBe(grid);
});

it("keeps review, clear and add working after enlarging landscape text", async () => {
  Dimensions.set({ window: { ...originalWindow, width: 874, height: 402, fontScale: 1 } });
  await render(<Picker />);
  await fireEvent.press(screen.getByRole("checkbox", { name: "Sunflowers" }));
  await act(() => Dimensions.set({ window: { ...originalWindow, width: 874, height: 402, fontScale: 1.6 } }));

  await fireEvent.press(screen.getByRole("button", { name: "Review selected artworks" }));
  expect(screen.getByRole("checkbox", { name: "Sunflowers" })).toBeChecked();
  expect(screen.queryByRole("checkbox", { name: "Water Lilies" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Clear selection" }));
  expect(screen.getByRole("button", { name: "Add artworks to wall" })).toBeDisabled();

  await fireEvent.press(screen.getByRole("button", { name: "Library" }));
  await fireEvent.press(screen.getByRole("checkbox", { name: "Water Lilies" }));
  await fireEvent.press(screen.getByRole("button", { name: "Add 1 artwork to wall" }));
  expect(onAdd).toHaveBeenLastCalledWith(["b"]);
});

it("limits selection to remaining wall space and releases space when unchecked", async () => {
  jest.mocked(playToggleHaptic).mockClear();
  await render(<Picker count={LIMITS.wallItems - 1} />);
  expect(screen.getByRole("button", { name: "Add artworks to wall" })).toBeDisabled();
  await fireEvent.press(screen.getByRole("checkbox", { name: "Sunflowers" }));
  expect(screen.getByRole("checkbox", { name: "Sunflowers" })).toBeChecked();
  expect(playToggleHaptic).toHaveBeenLastCalledWith(true);
  expect(screen.getByRole("checkbox", { name: "Water Lilies" })).toBeDisabled();
  await fireEvent.press(screen.getByRole("checkbox", { name: "Sunflowers" }));
  expect(playToggleHaptic).toHaveBeenLastCalledWith(false);
  expect(screen.getByRole("checkbox", { name: "Water Lilies" })).toBeEnabled();
});

it("keeps selections across searches, visit filters, sorting, and review", async () => {
  await render(<Picker />);
  await fireEvent.press(screen.getByRole("checkbox", { name: "Sunflowers" }));
  await fireEvent.changeText(screen.getByLabelText("Search artworks"), "monet");
  expect(screen.queryByRole("checkbox", { name: "Sunflowers" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Filter & Sort" }));
  await fireEvent.press(screen.getByRole("button", { name: "Orsay · Sep 20, 2026" }));
  await fireEvent.press(screen.getByRole("button", { name: "Title" }));
  await fireEvent.press(screen.getByRole("button", { name: "Show 1 artwork" }));
  expect(screen.getByRole("button", { name: "Filter & Sort" })).toHaveAccessibilityValue({
    text: "Not on Wall, Orsay · Sep 20, 2026, Sort by Title",
  });
  await fireEvent.press(screen.getByRole("checkbox", { name: "Water Lilies" }));
  await fireEvent.press(screen.getByRole("button", { name: "Review selected artworks" }));
  expect(screen.getByRole("checkbox", { name: "Sunflowers" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "Water Lilies" })).toBeChecked();
  await fireEvent.press(screen.getByRole("checkbox", { name: "Sunflowers" }));
  await fireEvent.press(screen.getByRole("button", { name: "Library" }));
  expect(screen.getByLabelText("Search artworks")).toHaveProp("value", "monet");
  expect(screen.getByRole("checkbox", { name: "Water Lilies" })).toBeChecked();
  await fireEvent.press(screen.getByRole("button", { name: "Add 1 artwork to wall" }));
  expect(onAdd).toHaveBeenLastCalledWith(["b"]);
});

it("discards uncommitted filters and applies a reset without losing the selection", async () => {
  await render(<Picker />);
  const press = (name: string) => fireEvent.press(screen.getByRole("button", { name }));
  await fireEvent.press(screen.getByRole("checkbox", { name: "Sunflowers" }));
  await press("Filter & Sort");
  await press("Orsay · Sep 20, 2026");
  expect(screen.getByRole("button", { name: "Show 1 artwork" })).toBeEnabled();
  await press("Close");
  expect(screen.getByRole("checkbox", { name: "Sunflowers" })).toBeChecked();
  await press("Filter & Sort");
  expect(screen.getByRole("button", { name: "All Visits" })).toBeSelected();
  await press("Orsay · Sep 20, 2026");
  await press("Show 1 artwork");
  expect(screen.queryByRole("checkbox", { name: "Sunflowers" })).toBeNull();
  await press("Filter & Sort");
  await press("Reset");
  await press("Show 2 artworks");
  expect(screen.getByRole("button", { name: "Filter & Sort" })).toHaveAccessibilityValue({
    text: "Not on Wall, All Visits, Sort by Recently Saved",
  });
  expect(screen.getByRole("checkbox", { name: "Sunflowers" })).toBeChecked();
});

it("searches artworks beyond the initially rendered rows", async () => {
  const many = Array.from({ length: 250 }, (_, index) =>
    work(`work-${index}`, `Artwork ${index}`, "Painter", 250 - index),
  );
  many.push(work("last", "Evening light", "Georgia O’Keeffe", 0));
  await render(<Picker artworks={many} />);
  expect(screen.queryByRole("checkbox", { name: "Evening light" })).toBeNull();
  await fireEvent.changeText(screen.getByLabelText("Search artworks"), "Georgia");
  expect(screen.getByRole("checkbox", { name: "Evening light" })).toBeEnabled();
});

it("hides hung artworks by default and prevents adding hung or unsynced artworks", async () => {
  await render(
    <Picker
      pieces={[{ saveLocalId: "a" } as WallPiece]}
      artworks={[...works, { ...work("c", "New painting", "Artist"), syncedBy: null }]}
    />,
  );
  expect(screen.queryByRole("checkbox", { name: "Sunflowers" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Filter & Sort" }));
  await fireEvent.press(screen.getByRole("button", { name: "All Artworks" }));
  await fireEvent.press(screen.getByRole("button", { name: "Show 3 artworks" }));
  expect(screen.getByRole("checkbox", { name: "Sunflowers" })).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Sunflowers" })).toBeChecked();
  expect(screen.getByRole("checkbox", { name: "New painting" })).toBeDisabled();
});

it("resets a search and visit with zero matches to the available library", async () => {
  await render(<Picker pieces={[{ saveLocalId: "b" } as WallPiece]} />);
  const press = (name: string) => fireEvent.press(screen.getByRole("button", { name }));
  await fireEvent.changeText(screen.getByLabelText("Search artworks"), "water");
  await press("Filter & Sort");
  await press("Orsay · Sep 20, 2026");
  await press("Show 0 artworks");
  await press("Reset search and filters");
  expect(screen.getByLabelText("Search artworks")).toHaveProp("value", "");
  expect(screen.getByRole("checkbox", { name: "Sunflowers" })).toBeEnabled();
  expect(screen.queryByRole("checkbox", { name: "Water Lilies" })).toBeNull();
});

it("offers the complete library when every work is already hung", async () => {
  await render(<Picker pieces={works.map((work) => ({ saveLocalId: work.localId }) as WallPiece)} />);
  await fireEvent.press(screen.getByRole("button", { name: "Show all artworks" }));
  expect(screen.getByRole("checkbox", { name: "Sunflowers" })).toBeDisabled();
  expect(screen.getByRole("checkbox", { name: "Water Lilies" })).toBeDisabled();
});

it("clears selection from review without changing the library filters", async () => {
  await render(<Picker />);
  await fireEvent.changeText(screen.getByLabelText("Search artworks"), "sunflowers");
  await fireEvent.press(screen.getByRole("checkbox", { name: "Sunflowers" }));
  await fireEvent.press(screen.getByRole("button", { name: "Review selected artworks" }));
  await fireEvent.press(screen.getByRole("button", { name: "Clear selection" }));
  expect(screen.getByText("No artworks selected.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Add artworks to wall" })).toBeDisabled();
  await fireEvent.press(screen.getByRole("button", { name: "Library" }));
  expect(screen.getByLabelText("Search artworks")).toHaveProp("value", "sunflowers");
});

it("offers recovery when the artwork library could not load", async () => {
  const retry = jest.fn();
  await render(
    <WallArtworkPicker
      works={[]}
      pieces={[]}
      selectedIds={[]}
      count={0}
      signedIn={false}
      disabled={false}
      error="Your collection could not load. Try again."
      onRetry={retry}
      onChange={jest.fn()}
      onDismiss={jest.fn()}
      onAdd={jest.fn()}
    />,
  );
  expect(screen.getByRole("alert")).toHaveTextContent(/Your collection could not load/);
  expect(screen.queryByText("No saved artworks yet.")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(retry).toHaveBeenCalledTimes(1);
});
