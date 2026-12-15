import { fireEvent, render, screen } from "@testing-library/react-native";

import { AdjustCropScreen } from "./adjust-crop-screen";

type Query = { data: unknown[]; updatedAt?: Date; error?: Error };
let mockQueries: Record<"works" | "photos", Query>;

jest.mock("drizzle-orm/expo-sqlite", () => ({
  useLiveQuery: (query: "works" | "photos") => mockQueries[query],
}));
jest.mock("@/db/repos/saved-works", () => ({ selectSavedWork: () => "works" }));
jest.mock("@/db/repos/artwork-album", () => ({ selectArtworkPhotos: () => "photos" }));
jest.mock("@/lib/account/owner-store", () => ({ useLocalOwner: () => "device:guest" }));
jest.mock("@/lib/capture/edit-crop", () => ({ saveEditedArtworkCrop: jest.fn() }));
jest.mock("@/components/scan/crop-editor", () => {
  const { Text } = jest.requireActual("react-native");
  return { CropEditor: ({ photoPath }: { photoPath: string }) => <Text>Cropping {photoPath}</Text> };
});
jest.mock("expo-router", () => ({
  router: { back: jest.fn() },
  useRouter: () => ({ back: jest.fn() }),
}));

const work = {
  localId: "artwork",
  owner: "device:guest",
  deletedAt: null,
  photoPath: "photos/full.jpg",
  cropPhotoLocalId: "photo",
  cropCorners: null,
};
const photo = {
  localId: "photo",
  savedLocalId: "artwork",
  owner: "device:guest",
  deletedAt: null,
  kind: "full",
  path: "photos/full.jpg",
};

beforeEach(() => {
  mockQueries = { works: { data: [] }, photos: { data: [] } };
});

it("offers Try again when its photo can't be read, instead of loading forever, and opens the editor after", async () => {
  const view = await render(<AdjustCropScreen savedId="artwork" />);
  expect(screen.getByText("Loading your photo…")).toBeOnTheScreen();
  mockQueries = { works: { data: [], error: new Error("Read failed") }, photos: { data: [], updatedAt: new Date() } };
  await view.rerender(<AdjustCropScreen savedId="artwork" />);
  expect(screen.getByText("Couldn’t load this photo.")).toBeOnTheScreen();
  expect(screen.queryByText("Loading your photo…")).toBeNull();
  mockQueries = {
    works: { data: [work], updatedAt: new Date() },
    photos: { data: [photo], updatedAt: new Date() },
  };
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(screen.getByText("Cropping photos/full.jpg")).toBeOnTheScreen();
});

it("explains a missing full photo once both reads have answered", async () => {
  mockQueries = {
    works: { data: [{ ...work, photoPath: null }], updatedAt: new Date() },
    photos: { data: [], updatedAt: new Date() },
  };
  await render(<AdjustCropScreen savedId="artwork" />);
  expect(
    screen.getByText("The full photo needs to be on this iPhone before you can adjust its crop."),
  ).toBeOnTheScreen();
});
