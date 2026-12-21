import { fireEvent, render, screen } from "@testing-library/react-native";
import { Dimensions } from "react-native";

import { CardHeader } from "./card-header";

it("keeps the artwork identity visible when its local image cannot load", async () => {
  await render(<CardHeader cropUri="file:///missing.jpg" artworkTitle="Water Lilies" kind="soft" />);
  await fireEvent(screen.getByLabelText("Your photo of this painting"), "error", {
    nativeEvent: { error: "Missing file" },
  });
  expect(screen.getByText("Photo unavailable")).toBeOnTheScreen();
  expect(screen.getByText("Water Lilies")).toBeOnTheScreen();
  expect(screen.getByText("Maybe")).toBeOnTheScreen();
});

it("recovers the image when a different capture replaces a missing image", async () => {
  const view = await render(<CardHeader cropUri="file:///missing.jpg" kind="confident" />);
  await fireEvent(screen.getByLabelText("Your photo of this painting"), "error", {
    nativeEvent: { error: "Missing file" },
  });
  await view.rerender(<CardHeader cropUri="file:///new.jpg" kind="confident" />);
  expect(screen.queryByText("Photo unavailable")).toBeNull();
  expect(screen.getByLabelText("Your photo of this painting")).toBeOnTheScreen();
});

it("opens the photo full screen from the card and closes it again", async () => {
  await render(<CardHeader cropUri="file:///crop.jpg" kind="confident" />);
  expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "View photo" }));
  expect(screen.getByRole("image", { name: "Your photo of this painting" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  expect(screen.getByRole("button", { name: "View photo" })).toBeOnTheScreen();
});

it("keeps a full tap target for a narrow scan in landscape", async () => {
  const window = Dimensions.get("window");
  Dimensions.set({ window: { ...window, width: 844, height: 390, fontScale: 1 } });
  try {
    const view = await render(<CardHeader cropUri="file:///narrow.jpg" frame="oak" kind="confident" />);
    await fireEvent(screen.getByLabelText("Your photo of this painting"), "load", {
      nativeEvent: { source: { width: 300, height: 1000 } },
    });
    const button = screen.getByRole("button", { name: "View photo" });
    expect(button).toHaveStyle({ minWidth: 44, minHeight: 44 });
    await fireEvent.press(button);
    expect(screen.getByRole("button", { name: "Close" })).toBeOnTheScreen();
    await view.unmount();
  } finally {
    Dimensions.set({ window });
  }
});

it("offers no viewer for a photo that couldn't load", async () => {
  await render(<CardHeader cropUri="file:///missing.jpg" kind="confident" />);
  await fireEvent(screen.getByLabelText("Your photo of this painting"), "error", {
    nativeEvent: { error: "Missing file" },
  });
  expect(screen.queryByRole("button", { name: "View photo" })).toBeNull();
});
