import { expect, it } from "vitest";

import { api } from "./_generated/api";
import { socialUser, socialVisit } from "./lib/socialTestFixtures";
import { harness } from "./test.helpers";

it("defaults publishing to public and exposes notes only after publishing the visit", async () => {
  const t = harness();
  const owner = await socialUser(t);
  const draft = await socialVisit(t, owner, 0);
  const input = { ...draft.journalInput, visibility: "public" as const, reflection: "The afternoon light" };
  const visit = await owner.as.mutation(api.visits.upsertJournal, {
    scope: owner.scope,
    visit: input,
  });
  expect((await t.query(api.sharedVisits.listPublic, {})).page).toEqual([]);
  const state = await owner.as.query(api.sharedVisits.getState, {
    visitLocalId: visit.localId,
  });
  expect(state).toMatchObject({ audience: "public", status: "private" });
  expect(state.reflection).toBe(input.reflection);
  const selection = {
    ...draft.selection,
    audience: "public" as const,
    reflection: state.reflection,
  };
  expect((await t.query(api.sharedVisits.listPublic, {})).page).toEqual([]);
  const published = await owner.as.action(api.sharedVisits.publish, selection);
  expect((await t.query(api.sharedVisits.get, { postId: published.postId! })).reflection).toBe(input.reflection);
});

it("refuses a stale note preview and accepts one that matches the edited note", async () => {
  const t = harness();
  const owner = await socialUser(t);
  const draft = await socialVisit(t, owner, 0);
  const input = { ...draft.journalInput, visibility: "public" as const, reflection: "First draft" };
  await owner.as.mutation(api.visits.upsertJournal, {
    scope: owner.scope,
    visit: input,
  });
  const selection = {
    ...draft.selection,
    audience: "public" as const,
    reflection: input.reflection,
  };
  await owner.as.mutation(api.visits.upsertJournal, {
    scope: owner.scope,
    visit: { ...input, reflection: "Edited draft" },
  });
  await expect(owner.as.action(api.sharedVisits.publish, selection)).rejects.toMatchObject({
    data: { code: "conflict" },
  });
  await owner.as.action(api.sharedVisits.publish, {
    ...selection,
    reflection: "Edited draft",
  });
});
