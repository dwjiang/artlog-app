import { renderHook } from "@testing-library/react-native";

const mockAuth = { isAuthenticated: false };
const mockStart = jest.fn();
const mockStop = jest.fn();
const mockStartShares = jest.fn();
const mockStopShares = jest.fn();

jest.mock("convex/react", () => ({ useConvexAuth: () => mockAuth }));
jest.mock("@/db/repos/pending-scans", () => ({
  pendingScansQuery: () => "query",
}));
jest.mock("./queue", () => ({ startQueueFlusher: () => mockStart() }));
jest.mock("@/lib/label/share-saved-label", () => ({
  startPendingShareFlusher: () => mockStartShares(),
}));

// oxlint-disable-next-line import/first
import { useQueueFlusher } from "./use-queue";

beforeEach(() => {
  jest.clearAllMocks();
  mockAuth.isAuthenticated = false;
  mockStart.mockReturnValue(mockStop);
  mockStartShares.mockReturnValue(mockStopShares);
});

it("starts the scan and share flushers only once the session is authenticated and stops both on unmount", async () => {
  const hook = await renderHook(useQueueFlusher);
  expect(mockStart).not.toHaveBeenCalled();
  expect(mockStartShares).not.toHaveBeenCalled();
  mockAuth.isAuthenticated = true;
  await hook.rerender(undefined);
  expect(mockStart).toHaveBeenCalledTimes(1);
  expect(mockStartShares).toHaveBeenCalledTimes(1);
  await hook.unmount();
  expect(mockStop).toHaveBeenCalledTimes(1);
  expect(mockStopShares).toHaveBeenCalledTimes(1);
});
