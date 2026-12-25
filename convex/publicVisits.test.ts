import { expect, it } from "vitest";

import { api } from "./_generated/api";
import { setVisitVisibility, socialUser, socialVisit } from "./lib/socialTestFixtures";
import { harness } from "./test.helpers";

const notFound = { data: { code: "not_found" } };

it("paginates public visits with tied dates and filters blocked authors", async () => {
  const t = harness();
  const author = await socialUser(t);
  const viewer = await socialUser(t);
  const ids: string[] = [];
  for (let i = 0; i < 3; i++) {
    const draft = await socialVisit(t, author);
    const state = await author.as.action(api.sharedVisits.publish, {
      ...draft.selection,
      audience: "public",
    });
    ids.push(state.postId!);
  }
  const first = await t.query(api.sharedVisits.listPublic, { limit: 1 });
  const second = await t.query(api.sharedVisits.listPublic, {
    limit: 2,
    cursor: first.cursor,
  });
  expect([...first.page, ...second.page].map((post) => post.postId)).toEqual(ids.sort().reverse());
  await viewer.as.mutation(api.friendships.block, {
    scope: viewer.scope,
    profileId: author.profileId,
  });
  expect((await viewer.as.query(api.sharedVisits.listPublic, {})).page).toEqual([]);
  await expect(viewer.as.query(api.sharedVisits.get, { postId: ids[0] })).rejects.toMatchObject(notFound);
  const blocked = await socialUser(t);
  await author.as.mutation(api.friendships.block, {
    scope: author.scope,
    profileId: blocked.profileId,
  });
  for (const user of [viewer, blocked]) {
    expect(
      await user.as.query(api.sharedVisits.listByProfile, {
        profileId: author.profileId,
        limit: 1,
      }),
    ).toEqual({ page: [], cursor: null, isDone: true });
  }
});

it("does not reveal private history through public profile pagination cursors", async () => {
  const t = harness();
  const author = await socialUser(t);
  const draft = await socialVisit(t, author, 0);
  await setVisitVisibility(t, author, draft.visit._id, "private");
  await t.run(async (ctx) => {
    for (let i = 0; i < 55; i++) {
      const localId = crypto.randomUUID();
      const { _id: _visitId, _creationTime: _created, ...visit } = draft.visit;
      const visitId = await ctx.db.insert("visits", { ...visit, localId });
      await ctx.db.insert("sharedVisits", {
        profileId: author.profileId,
        postId: crypto.randomUUID(),
        visitId,
        visitLocalId: localId,
        visitedOn: draft.visit.visitedOn,
        audience: "public",
        status: "private",
        reflection: "",
        publishedAt: 1,
        updatedAt: 1,
        publicationRevision: 1,
      });
    }
  });
  expect(
    await t.query(api.sharedVisits.listByProfile, {
      profileId: author.profileId,
      limit: 1,
    }),
  ).toEqual({ page: [], cursor: null, isDone: true });
});
