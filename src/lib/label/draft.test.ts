import { claimLocalJournal } from "@/db/repos/journal-claim";
import { setSetting } from "@/db/repos/settings";
import { anonymousOwner, getLocalOwner, switchOwner } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";

import type { Id } from "../../../convex/_generated/dataModel";
import { clearLabelDraft, loadLabelDraft, saveLabelDraft } from "./draft";
import { formStateFromFlow, setFieldValue, toSubmittedFields } from "./fields";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));

const reading = formStateFromFlow({
  stage: "verified",
  moderation: "clear",
  evidence: ["wikidata"],
  warnings: [],
  updatedAt: 1,
  fields: {
    title: { value: "Water Lilies", evidence: "wikidata", locked: true },
    artist: { value: "Claude Monet", evidence: "wikidata", locked: true },
  },
});

beforeEach(() => jest.clearAllMocks());

it("persists edit provenance per scan and clears it for a new label", async () => {
  const first = "scan-first" as Id<"scans">;
  const second = "scan-second" as Id<"scans">;
  const draft = setFieldValue(reading, "title", "Water Lilies (Morning)");
  expect(await loadLabelDraft(first)).toBeUndefined();
  await saveLabelDraft(first, draft);
  await saveLabelDraft(second, draft);
  const restored = await loadLabelDraft(first);
  expect(restored).toEqual(draft);
  expect(toSubmittedFields(restored!)?.title.edited).toBe(true);
  await clearLabelDraft(first);
  expect(await loadLabelDraft(first)).toBeUndefined();
  expect(await loadLabelDraft(second)).toEqual(draft);
});

it("claims anonymous label edits and hides account drafts after sign-out", async () => {
  const scanId = "scoped-draft" as Id<"scans">;
  const state = formStateFromFlow({
    stage: "verified",
    moderation: "clear",
    evidence: [],
    warnings: [],
    updatedAt: 1,
    fields: {
      title: { value: "Private title", evidence: "ocr", locked: false },
    },
  });
  await saveLabelDraft(scanId, state);
  await claimLocalJournal(anonymousOwner(), "account:a", "claim-draft");
  expect(await loadLabelDraft(scanId)).toBeUndefined();
  switchOwner("account:a");
  expect(await loadLabelDraft(scanId)).toEqual(state);
  switchOwner(anonymousOwner());
  expect(await loadLabelDraft(scanId)).toBeUndefined();
});

it.each([
  ["unreadable JSON", '{"state":'],
  ["a draft without a form", JSON.stringify({})],
  ["a form missing a field", JSON.stringify({ state: { title: reading.title } })],
  ["a field without its reading", JSON.stringify({ state: { ...reading, artist: { value: "Claude Monet" } } })],
])("treats %s as no draft, so the form opens on the reading", async (_case, stored) => {
  const scanId = "corrupt-draft" as Id<"scans">;
  await setSetting(`labelDraft:${getLocalOwner()}:${scanId}`, stored);
  await expect(loadLabelDraft(scanId)).resolves.toBeUndefined();
  expect(reportError).toHaveBeenCalledWith(expect.any(Error), "label.restore_draft", { level: "warning" });
});

it("restores a draft stored with lock flags as its values and readings", async () => {
  const scanId = "flagged-draft" as Id<"scans">;
  const flagged = Object.fromEntries(
    Object.entries(reading).map(([name, field]) => [name, { ...field, locked: true, unlocked: true }]),
  );
  await setSetting(`labelDraft:${getLocalOwner()}:${scanId}`, JSON.stringify({ state: flagged }));
  const restored = await loadLabelDraft(scanId);
  expect(restored?.title).toStrictEqual({ value: "Water Lilies", original: "Water Lilies", evidence: "wikidata" });
  expect(toSubmittedFields(restored!)?.title.edited).toBe(false);
  expect(reportError).not.toHaveBeenCalled();
});
