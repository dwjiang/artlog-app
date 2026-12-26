import { render, screen } from "@testing-library/react-native";
import { StyleSheet } from "react-native";

import { VisitGalleryArtwork } from "./visit-gallery";

jest.mock("@/lib/files/photos", () => ({
  captureFileUri: (path: string) => `file:///${path}`,
}));
jest.mock("expo-image", () => ({
  Image: (props: object) => {
    const { View } = jest.requireActual("react-native");
    return <View {...props} />;
  },
}));

jest.mock("@/lib/files/read-image-header", () => ({
  readImageHeaderSize: () => ({ width: 1200, height: 1600 }),
}));

it.each([
  [0, "No photos"],
  [3, "3 photos"],
] as const)("shows the title, artist fallback and badge for %s visit photos", async (photoCount, badge) => {
  await render(
    <VisitGalleryArtwork title="Untitled study" artist={null} photoCount={photoCount} width={180} path={null} />,
  );

  expect(screen.getByText("Untitled study")).toBeOnTheScreen();
  expect(screen.getByText("Artist unknown")).toBeOnTheScreen();
  expect(screen.getByText(badge)).toBeOnTheScreen();
});

it("omits the photo badge for a single photo", async () => {
  await render(<VisitGalleryArtwork title="Garden" artist="Artist" photoCount={1} width={180} path="garden.jpg" />);
  expect(screen.queryByText(/photos/)).not.toBeOnTheScreen();
});

it("fills the tile with the photo, cropped equally above and below", async () => {
  await render(<VisitGalleryArtwork title="Garden" artist="Artist" photoCount={1} width={156} path="garden.jpg" />);
  const image = screen.getByLabelText("Your photo of Garden");
  expect(image.props).toMatchObject({ enforceEarlyResizing: true, contentFit: "contain", contentPosition: "top left" });
  // The tile is 156 by 150. This 3:4 photo is drawn 156 by 208, from the top left of a square.
  expect(StyleSheet.flatten(image.props.style)).toMatchObject({ width: 208, height: 208, left: 0, top: -29 });
});
