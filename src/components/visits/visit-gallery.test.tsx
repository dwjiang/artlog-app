import { render, screen } from "@testing-library/react-native";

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
