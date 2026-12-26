import { maintainStoredPhotos } from "./photo-maintenance";

const mockSaved = jest.fn();
const mockKeep = jest.fn();
const mockCleanup = jest.fn();
const mockReportError = jest.fn();
jest.mock("@/db/repos/kept-photos", () => ({ listKeptPhotos: () => mockSaved() }));
jest.mock("./kept-photos", () => ({
  keepStoredPhotos: (...args: unknown[]) => mockKeep(...args),
}));
jest.mock("./camera-temp", () => ({ cleanupCameraTempFiles: () => mockCleanup() }));
jest.mock("@/lib/observability", () => ({ reportError: (...args: unknown[]) => mockReportError(...args) }));

beforeEach(() => {
  jest.clearAllMocks();
  mockSaved.mockReturnValue([]);
});

it("cleans up camera files and keeps exactly the saved photos", async () => {
  const saved = [
    { path: "photos/scan.jpeg", kind: "label" },
    { path: "artwork-photos/detail.jpg", kind: "detail" },
  ];
  mockSaved.mockReturnValue(saved);
  await maintainStoredPhotos();
  expect(mockCleanup).toHaveBeenCalledTimes(1);
  expect(mockKeep.mock.calls).toEqual([[saved]]);
});

it("coalesces overlapping foreground runs and retries after an unexpected failure", async () => {
  let finish!: () => void;
  mockKeep.mockImplementationOnce(
    () =>
      new Promise<void>((resolve) => {
        finish = resolve;
      }),
  );
  const first = maintainStoredPhotos();
  expect(maintainStoredPhotos()).toBe(first);
  finish();
  await first;
  mockSaved.mockImplementationOnce(() => {
    throw new Error("Database unavailable");
  });
  await maintainStoredPhotos();
  expect(mockReportError).toHaveBeenCalledWith(expect.any(Error), "photos.startup_maintenance", { level: "warning" });
  await maintainStoredPhotos();
  expect(mockKeep).toHaveBeenCalledTimes(2);
});
