import { fireEvent, render, screen } from "@testing-library/react-native";

import { WallToolbar } from "./wall-toolbar";

const props = { count: 4, onEdit: jest.fn(), onAllArtworks: jest.fn(), disabled: false, refreshing: false };

beforeEach(() => jest.clearAllMocks());

it("names All Artworks with the saved count and opens it", async () => {
  await render(<WallToolbar {...props} />);
  await fireEvent.press(screen.getByRole("button", { name: "All Artworks, 4 artworks" }));
  expect(props.onAllArtworks).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall" }));
  expect(props.onEdit).toHaveBeenCalledTimes(1);
});

it("holds Edit Wall’s place while the wall opens and hides it when there is no wall to edit", async () => {
  const view = await render(<WallToolbar {...props} count={1} onEdit={undefined} opening />);
  expect(screen.getByRole("button", { name: "Edit Wall" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "All Artworks, 1 artwork" })).toBeEnabled();
  await view.rerender(<WallToolbar {...props} count={1} onEdit={undefined} />);
  expect(screen.queryByRole("button", { name: "Edit Wall" })).toBeNull();
  expect(screen.getByRole("button", { name: "All Artworks, 1 artwork" })).toBeEnabled();
});

it("blocks both buttons while the wall is busy and announces a refresh", async () => {
  await render(<WallToolbar {...props} disabled refreshing />);
  await fireEvent.press(screen.getByRole("button", { name: "Edit Wall", disabled: true }));
  await fireEvent.press(screen.getByRole("button", { name: "All Artworks, 4 artworks", disabled: true }));
  expect(props.onEdit).not.toHaveBeenCalled();
  expect(props.onAllArtworks).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Refreshing wall")).toBeOnTheScreen();
});
