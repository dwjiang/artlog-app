import { fireEvent, render, screen } from "@testing-library/react-native";
import { ScrollView } from "react-native";

import { ArtBand } from "./art-band";

jest.mock("@/components/collection/wall-frame", () => ({ WallFrame: () => null }));

afterEach(() => jest.restoreAllMocks());

it("reaches a distant selection before its cell loads and leaves the row alone after a drag", async () => {
  const scroll = jest.spyOn(ScrollView.prototype, "scrollTo");
  const artworks = Array.from({ length: 50 }, (_, index) => ({
    key: String(index),
    title: String(index),
    artist: null,
    selected: index === 49,
    renderImage: () => null,
  }));
  await render(<ArtBand inset={16} wallpaper={{ color: "#FCFCF9" }} artworks={artworks} />);
  const row = screen.getByTestId("art-band");
  await fireEvent(row, "layout", { nativeEvent: { layout: { width: 360, height: 170, x: 0, y: 0 } } });
  await fireEvent(row, "contentSizeChange", 7520, 170);
  // Center the 50th square after the leading padding and 49 gaps.
  expect(scroll).toHaveBeenLastCalledWith(expect.objectContaining({ x: 20 + 49 * (130 + 20) - (360 - 130) / 2 }));
  scroll.mockClear();
  await fireEvent(row, "scrollBeginDrag", { nativeEvent: { contentOffset: { x: 1000, y: 0 } } });
  await fireEvent(row, "contentSizeChange", 7600, 170);
  expect(scroll).not.toHaveBeenCalled();
});
