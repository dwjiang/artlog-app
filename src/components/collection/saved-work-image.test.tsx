import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { clearCropDownloadFailure, recordCropDownloadFailure } from "@/lib/account/crop-download-failures";

import { SavedWorkImage } from "./saved-work-image";

let mockOnline = true;
jest.mock("expo-network", () => ({
  useNetworkState: () => ({
    isConnected: mockOnline,
    isInternetReachable: mockOnline,
  }),
}));
beforeEach(() => {
  mockOnline = true;
});

jest.mock("@/lib/files/photos", () => ({
  captureFileUri: (path: string) => `file:///${path}`,
}));
jest.mock("@/lib/files/read-image-header", () => ({
  readImageHeaderSize: (uri: string) => (uri === "file:///kept.jpg" ? { width: 1920, height: 2560 } : undefined),
}));

it("shows an unavailable image instead of the download ghost after the crop download fails, until it succeeds", async () => {
  await render(
    <SavedWorkImage path={null} title="Water Lilies" syncing="cloud-crop" style={{ width: 240, height: 240 }} />,
  );
  await act(() => recordCropDownloadFailure("cloud-crop"));
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByRole("image", { name: "Water Lilies: image unavailable" })).toBeOnTheScreen();
  expect(screen.getByText("Image unavailable")).toBeOnTheScreen();
  await act(() => clearCropDownloadFailure("cloud-crop"));
  expect(screen.getByRole("progressbar", { name: "Downloading photo: Water Lilies" })).toBeOnTheScreen();
});

it("shows a labeled artwork placeholder, not a transfer, for a work without a photo", async () => {
  await render(<SavedWorkImage path={null} title="Water Lilies" style={{ width: 240, height: 240 }} />);
  expect(screen.getByRole("image", { name: "Water Lilies: no photo" })).toBeOnTheScreen();
  expect(screen.queryByRole("progressbar")).toBeNull();
});

it("measures percentage-sized thumbnails before deciding whether failure text fits", async () => {
  await render(<SavedWorkImage path="broken.jpg" title="Water Lilies" style={{ width: "100%", height: "100%" }} />);
  await fireEvent(screen.getByLabelText("Your photo of Water Lilies"), "error", {
    nativeEvent: { error: "Image could not load" },
  });
  const placeholder = screen.getByRole("image", { name: "Water Lilies: image unavailable" });
  await fireEvent(placeholder, "layout", {
    nativeEvent: { layout: { width: 32, height: 32 } },
  });
  expect(screen.queryByText("Image unavailable")).toBeNull();
  await fireEvent(placeholder, "layout", {
    nativeEvent: { layout: { width: 240, height: 240 } },
  });
  expect(screen.getByText("Image unavailable")).toBeOnTheScreen();
});

it("keeps artwork identity visible when an image fails and tries a changed photo path", async () => {
  const onError = jest.fn();
  const view = await render(
    <SavedWorkImage path="broken.jpg" title="Water Lilies" style={{ width: 100, height: 100 }} onError={onError} />,
  );
  await fireEvent(screen.getByLabelText("Your photo of Water Lilies"), "error", {
    nativeEvent: { error: "Image could not load" },
  });
  expect(onError).toHaveBeenCalledTimes(1);
  expect(screen.getByLabelText("Water Lilies: image unavailable")).toBeOnTheScreen();
  await view.rerender(<SavedWorkImage path="new.jpg" title="Water Lilies" style={{ width: 100, height: 100 }} />);
  expect(screen.getByLabelText("Your photo of Water Lilies")).toBeOnTheScreen();
  expect(screen.queryByText("Image unavailable")).toBeNull();
});

it("shows an offline status instead of endless animation without a connection", async () => {
  mockOnline = false;
  await render(
    <SavedWorkImage path={null} title="Water Lilies" syncing="cloud-crop" style={{ width: 240, height: 240 }} />,
  );
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByText("Photo available when online")).toBeOnTheScreen();
});

it.each([
  ["at its drawn size", "kept.jpg", true],
  ["whole when the file's size can't be read", "scan.heic", undefined],
] as const)("decodes a thumbnail %s", async (_, path, enforceEarlyResizing) => {
  await render(<SavedWorkImage thumbnail path={path} title="Garden" style={{ width: 60, height: 60 }} />);
  expect(screen.getByLabelText("Your photo of Garden").props.enforceEarlyResizing).toBe(enforceEarlyResizing);
});
