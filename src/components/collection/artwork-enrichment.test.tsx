import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { DOCENT_FAILED } from "@/components/scan/result/docent-section";
import { DOCENT_WAIT_MS } from "@/shared/docent/timing";

import type { Id } from "../../../convex/_generated/dataModel";
import { ScanEnrichment } from "./artwork-enrichment";

const mockToast = jest.fn();
const mockRetry = jest.fn();
let mockScan: unknown;

jest.mock("convex/react", () => ({ useMutation: () => mockRetry }));
jest.mock("@/lib/result/use-scan", () => ({ useScan: () => mockScan }));
jest.mock("@/lib/use-artwork-enrichment", () => ({ useArtworkEnrichment: () => undefined }));
jest.mock("@/lib/use-artwork-research", () => ({ useArtworkResearch: () => ({ retry: jest.fn() }) }));
jest.mock("@/hooks/use-screen-active", () => ({ useScreenActive: () => true }));
jest.mock("@/lib/ui/toast", () => ({ showErrorToast: (...args: unknown[]) => mockToast(...args) }));
jest.mock("expo-router", () => ({ router: { push: jest.fn() } }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: jest.fn() }));

const work = { title: "Water Lilies", artist: "Claude Monet", date: null };
const confirmed = { source: "manual", fields: { title: "Water Lilies", artist: "Claude Monet" }, confirmedAt: 1 };

beforeEach(() => {
  mockToast.mockReset();
  mockRetry.mockReset().mockResolvedValue(null);
  jest.useFakeTimers();
});
afterEach(() => jest.useRealTimers());

it("keeps a confirmed scan's description writing for as long as the backend runs it", async () => {
  mockScan = { confirmed, docentStatus: "writing" };
  await render(<ScanEnrichment scanId={"scan-7" as Id<"scans">} work={work} />);
  await act(() => {
    jest.advanceTimersByTime(DOCENT_WAIT_MS * 5);
  });
  expect(screen.getByText("About this work")).toBeOnTheScreen();
  expect(screen.getByLabelText("Loading artwork information…")).toBeOnTheScreen();
  expect(screen.queryByText("Couldn’t load background information for this work.")).toBeNull();
  expect(mockToast).not.toHaveBeenCalled();
});

it("offers Try again on a confirmed scan's description that failed, as the result card does", async () => {
  mockScan = { confirmed, docentStatus: "failed" };
  const view = await render(<ScanEnrichment scanId={"scan-7" as Id<"scans">} work={work} />);
  expect(screen.getByText("About this work")).toBeOnTheScreen();
  expect(screen.getByText("Couldn’t load background information for this work.")).toBeOnTheScreen();
  expect(mockToast).toHaveBeenCalledWith(DOCENT_FAILED, expect.any(Function), { quiet: true });

  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(mockRetry).toHaveBeenCalledWith({ scanId: "scan-7" });
  mockScan = { confirmed, docentStatus: "writing" };
  await view.rerender(<ScanEnrichment scanId={"scan-7" as Id<"scans">} work={work} />);
  expect(screen.getByLabelText("Loading artwork information…")).toBeOnTheScreen();
});

it("leaves out a confirmed scan's description the backend could not write anything for", async () => {
  mockScan = { confirmed, docentStatus: "unavailable" };
  await render(<ScanEnrichment scanId={"scan-7" as Id<"scans">} work={work} />);
  expect(screen.queryByText("About this work")).toBeNull();
});
