import { eraseLocalData, hasPendingErase } from "./erase-local-data";

const mockSteps: string[] = [];
const mockForget = jest.fn();
const mockDeleteRows = jest.fn();
const mockClearImages = jest.fn();
const mockExistingFolders = new Set<string>();
let mockPendingErase: boolean;

jest.mock("@/lib/device-identity", () => ({
  forgetDeviceIdentity: () => mockForget(),
}));
jest.mock("@/lib/installation-storage", () => ({
  startNewInstallation: () => {
    mockSteps.push("rotate");
    return "install-b";
  },
}));
jest.mock("./owner-store", () => ({
  initializeOwner: (installationId: string) => mockSteps.push(`owner:${installationId}`),
}));
jest.mock("@/db/repos/local-data", () => ({ deleteAllLocalData: () => mockDeleteRows() }));
jest.mock("@/lib/image-cache", () => ({ clearImageCaches: () => mockClearImages() }));
jest.mock("expo-file-system", () => ({
  Paths: { document: "documents", cache: "caches" },
  File: class {
    get exists() {
      return mockPendingErase;
    }
    writeSync() {
      mockPendingErase = true;
    }
    delete() {
      mockPendingErase = false;
    }
  },
  Directory: class {
    name: string;
    constructor(parent: string, name: string) {
      this.name = parent === "documents" ? name : `${parent}/${name}`;
    }
    get exists() {
      return mockExistingFolders.has(this.name);
    }
    delete() {
      mockSteps.push(`folder:${this.name}`);
    }
  },
}));

beforeEach(() => {
  jest.resetAllMocks();
  mockPendingErase = false;
  mockSteps.length = 0;
  mockExistingFolders.clear();
  mockExistingFolders.add("photos");
  mockForget.mockImplementation(async () => {
    mockSteps.push("forget");
  });
  mockDeleteRows.mockImplementation(() => mockSteps.push("rows"));
  mockClearImages.mockImplementation(async () => {
    mockSteps.push("images");
  });
});

it("retires the device identity and installation before erasing the journal, photos and caches", async () => {
  mockExistingFolders.add("caches/crops");
  await eraseLocalData();
  expect(hasPendingErase()).toBe(false);
  expect(mockSteps).toEqual([
    "forget",
    "rotate",
    "owner:install-b",
    "rows",
    "folder:photos",
    "folder:caches/crops",
    "images",
  ]);
});

it("deletes museum packages, which only the erased journal could find", async () => {
  mockExistingFolders.add("museum-downloads");
  await eraseLocalData();
  expect(mockSteps).toContain("folder:museum-downloads");
});

it("leaves the installation rotated when erasing the journal fails", async () => {
  const failure = new Error("database is locked");
  mockDeleteRows.mockImplementation(() => {
    throw failure;
  });
  await expect(eraseLocalData()).rejects.toBe(failure);
  expect(hasPendingErase()).toBe(true);
  expect(mockSteps).toEqual(["forget", "rotate", "owner:install-b", "folder:photos", "images"]);
});

it("rotates and erases the journal, photos and caches even if the old keychain items cannot be removed", async () => {
  const failure = new Error("keychain unavailable");
  mockForget.mockRejectedValue(failure);
  await expect(eraseLocalData()).rejects.toBe(failure);
  expect(hasPendingErase()).toBe(false);
  expect(mockSteps).toEqual(["rotate", "owner:install-b", "rows", "folder:photos", "images"]);
});
