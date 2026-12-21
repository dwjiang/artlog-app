import { fireEvent, render, screen } from "@testing-library/react-native";

import { CardHeader, CardStatus } from "./card-header";

it("keeps the artwork identity visible when its local image cannot load", async () => {
  await render(
    <>
      <CardHeader cropUri="file:///missing.jpg" artworkTitle="Water Lilies" />
      <CardStatus kind="soft" />
    </>,
  );
  await fireEvent(screen.getByLabelText("Your photo of this painting"), "error", {
    nativeEvent: { error: "Missing file" },
  });
  expect(screen.getByText("Photo unavailable")).toBeOnTheScreen();
  expect(screen.getByText("Water Lilies")).toBeOnTheScreen();
  expect(screen.getByText("Maybe")).toBeOnTheScreen();
});

it("recovers the image when a different capture replaces a missing image", async () => {
  const view = await render(<CardHeader cropUri="file:///missing.jpg" />);
  await fireEvent(screen.getByLabelText("Your photo of this painting"), "error", {
    nativeEvent: { error: "Missing file" },
  });
  await view.rerender(<CardHeader cropUri="file:///new.jpg" />);
  expect(screen.queryByText("Photo unavailable")).toBeNull();
  expect(screen.getByLabelText("Your photo of this painting")).toBeOnTheScreen();
});

it("opens the photo full screen from the card and closes it again", async () => {
  await render(<CardHeader cropUri="file:///crop.jpg" />);
  expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "View photo" }));
  expect(screen.getByRole("image", { name: "Your photo of this painting" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("button", { name: "Close" })).toBeNull();
  expect(screen.getByRole("button", { name: "View photo" })).toBeOnTheScreen();
});

it("offers no viewer for a photo that couldn't load", async () => {
  await render(<CardHeader cropUri="file:///missing.jpg" />);
  await fireEvent(screen.getByLabelText("Your photo of this painting"), "error", {
    nativeEvent: { error: "Missing file" },
  });
  expect(screen.queryByRole("button", { name: "View photo" })).toBeNull();
});
