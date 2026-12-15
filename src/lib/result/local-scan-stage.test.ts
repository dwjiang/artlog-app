import { MAX_IDENTIFY_ATTEMPTS } from "@/db/repos/pending-scans";

import type { Id } from "../../../convex/_generated/dataModel";
import { localScanStage } from "./local-scan-stage";

jest.mock("@/db/client", () => ({ db: {} }));

const scanId = "scan-1" as Id<"scans">;
const capture = { labelCapture: false };

it("opens a label-only capture on its label whatever its identification status", () => {
  expect(localScanStage({ status: "identified", scanId, attempts: 0 }, { labelCapture: true })).toEqual({
    kind: "label",
  });
});

it.each(["queued", "identifying"] as const)(
  "keeps a %s capture waiting even when an earlier attempt left a scan",
  (status) => {
    expect(localScanStage({ status, scanId, attempts: 0 }, capture)).toEqual({ kind: "waiting", status });
  },
);

it("hands an identified capture to its server scan", () => {
  expect(localScanStage({ status: "identified", scanId, attempts: 0 }, capture)).toEqual({ kind: "answered", scanId });
});

it("hands a capture the server answered as unsupported to its server scan", () => {
  expect(localScanStage({ status: "failed", scanId, attempts: 2 }, capture)).toEqual({ kind: "answered", scanId });
});

it("keeps a capture whose retries ran out on this phone, even with a scan left from an earlier attempt", () => {
  expect(localScanStage({ status: "failed", scanId, attempts: MAX_IDENTIFY_ATTEMPTS }, capture)).toEqual({
    kind: "failed",
  });
  expect(localScanStage({ status: "failed", scanId: null, attempts: 0 }, capture)).toEqual({ kind: "failed" });
});
