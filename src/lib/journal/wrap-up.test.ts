import { act, renderHook, waitFor } from "@testing-library/react-native";

import { db } from "@/db/client";
import { getSetting } from "@/db/repos/settings";
import { discardVisit, patchVisit, upsertVisit } from "@/db/repos/visits";
import { settings, visits } from "@/db/schema";

import { clearWrapUp, markWrapUp, usePendingWrapUp } from "./wrap-up";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
const mockDatabaseListeners = new Set<(event: { tableName: string }) => void>();
jest.mock("expo-sqlite", () => ({
  addDatabaseChangeListener: (listener: (event: { tableName: string }) => void) => {
    mockDatabaseListeners.add(listener);
    return { remove: () => mockDatabaseListeners.delete(listener) };
  },
}));

const changed = (tableName: string) =>
  act(async () => {
    for (const listener of mockDatabaseListeners) listener({ tableName });
  });

beforeEach(async () => {
  await db.delete(settings);
  await db.delete(visits);
});

it("persists a pending visit and dismisses it idempotently", async () => {
  await markWrapUp("account:me", "visit-1");
  expect(await getSetting("wrapUpVisit:account:me")).toBe("visit-1");
  await clearWrapUp("account:me", "visit-1");
  await clearWrapUp("account:me", "visit-1");
  expect(await getSetting("wrapUpVisit:account:me")).toBeUndefined();
});

it("keeps a newer pending visit and another owner's prompt when an old sheet closes", async () => {
  await markWrapUp("account:me", "visit-1");
  await markWrapUp("account:me", "visit-2");
  await markWrapUp("account:other", "visit-1");
  await clearWrapUp("account:me", "visit-1");
  expect(await getSetting("wrapUpVisit:account:me")).toBe("visit-2");
  expect(await getSetting("wrapUpVisit:account:other")).toBe("visit-1");
});

it("preserves a newer review when an older visit retries closing on a later launch", async () => {
  const owner = "account:me";
  const older = "e7257140-7164-58eb-88ac-f010276ded02";
  const newer = "0b1e4c8a-2d3f-4e5a-9b6c-7d8e9f0a1b2c";
  for (const localId of [older, newer]) {
    await upsertVisit(
      {
        localId,
        venueId: "museum" as never,
        venueName: "Museum",
        visitedOn: "2026-09-01",
        timeZone: "UTC",
        startedAt: Date.UTC(2026, 8, 1, localId === older ? 10 : 11),
      },
      owner,
    );
    await markWrapUp(owner, localId);
  }
  await patchVisit(newer, { endedAt: Date.UTC(2026, 8, 1, 12) }, owner, { sync: false });
  await markWrapUp(owner, older);
  expect(await getSetting("wrapUpVisit:account:me")).toBe(newer);
});

it("offers a queued review only once its visit has closed, and not for a discarded or missing visit", async () => {
  const localId = "e7257140-7164-58eb-88ac-f010276ded02";
  await upsertVisit(
    {
      localId,
      venueId: "museum" as never,
      venueName: "Museum",
      visitedOn: "2026-09-01",
      timeZone: "UTC",
      startedAt: Date.UTC(2026, 8, 1, 10),
    },
    "account:me",
  );
  await markWrapUp("account:me", localId);
  const { result } = await renderHook(() => usePendingWrapUp("account:me"));
  await changed("settings");
  expect(result.current).toBeUndefined();

  await patchVisit(localId, { endedAt: Date.UTC(2026, 8, 1, 12) }, "account:me", { sync: false });
  await changed("visits");
  await waitFor(() => expect(result.current).toBe(localId));

  discardVisit(localId, "account:me");
  await changed("visits");
  await waitFor(() => expect(result.current).toBeUndefined());

  await markWrapUp("account:me", "0b1e4c8a-2d3f-4e5a-9b6c-7d8e9f0a1b2c");
  await changed("settings");
  expect(result.current).toBeUndefined();
});
