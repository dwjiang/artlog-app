import { fireEvent, render, screen } from "@testing-library/react-native";

import { CollectionWallEmpty } from "./collection-wall-empty";

const wallpaper = { color: "#45524B", pattern: "trellis" } as const;

it("offers scanning when there are no saved artworks", async () => {
  const onPress = jest.fn();
  await render(
    <CollectionWallEmpty
      hasSavedArt={false}
      signedIn={false}
      loadRequired={false}
      disabled={false}
      onPress={onPress}
      wallpaper={wallpaper}
    />,
  );

  expect(screen.getByRole("header", { name: "No artworks on your wall yet." })).toBeOnTheScreen();
  expect(screen.getByText("Scan an artwork to add it to your collection.")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Scan Artwork" }));
  expect(onPress).toHaveBeenCalledTimes(1);
});

it("mentions public visibility only when choosing art for a signed-in wall", async () => {
  const props = { hasSavedArt: true, loadRequired: false, wallpaper, onPress: jest.fn() };
  await render(<CollectionWallEmpty {...props} signedIn={false} disabled={false} />);
  expect(screen.getByText("Choose saved artworks for your wall.")).toBeOnTheScreen();

  await screen.rerender(<CollectionWallEmpty {...props} signedIn disabled />);
  expect(screen.getByText("Choose saved artworks for your public wall.")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Choose Artworks", disabled: true }));
  expect(props.onPress).not.toHaveBeenCalled();
});
