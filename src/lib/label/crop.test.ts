import type { ImageRef } from "expo-image-manipulator";

import { loadLocalImage } from "@/lib/files/local-image";

import { CONTRIBUTION_CROP_QUALITY, removeFile, resizeCropForContribution } from "./crop";

const mockDelete = jest.fn();
const mockExisting = new Set<string>();

jest.mock("@/lib/files/local-image", () => ({ loadLocalImage: jest.fn() }));
jest.mock("expo-file-system", () => ({
  File: class {
    uri: string;
    constructor(uri: string) {
      this.uri = uri;
    }
    get exists() {
      return mockExisting.has(this.uri);
    }
    delete() {
      mockDelete(this.uri);
      mockExisting.delete(this.uri);
    }
  },
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockExisting.clear();
});

it("resizes the letterboxed crop to 256 px JPEG 0.85 without base64", async () => {
  const saved = { uri: "file:///cache/out.jpg", width: 256, height: 256 };
  const release = jest.fn();
  const saveAsync = jest.fn(async () => {
    await Promise.resolve();
    expect(release).not.toHaveBeenCalled();
    return saved;
  });
  jest.mocked(loadLocalImage).mockResolvedValue({ saveAsync, release } as unknown as ImageRef);
  expect(await resizeCropForContribution("file:///documents/crops/c1.jpg")).toBe(saved);
  expect(loadLocalImage).toHaveBeenCalledWith("file:///documents/crops/c1.jpg", 256);
  expect(saveAsync).toHaveBeenCalledWith({
    format: "jpeg",
    compress: CONTRIBUTION_CROP_QUALITY,
  });
  expect(release).toHaveBeenCalledTimes(1);
  expect(mockDelete).not.toHaveBeenCalled();
});

it("removes only existing files", () => {
  removeFile("file:///missing.jpg");
  expect(mockDelete).not.toHaveBeenCalled();
  mockExisting.add("file:///present.jpg");
  removeFile("file:///present.jpg");
  expect(mockDelete).toHaveBeenCalledWith("file:///present.jpg");
});
