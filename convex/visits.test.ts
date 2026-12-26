import { expect, it } from "vitest";

import { api } from "./_generated/api";
import { seedDevice, seedMuseum } from "./lib/testFactories";
import { harness } from "./test.helpers";

async function fixture() {
  const t = harness();
  const user = await seedDevice(t);
  const venueId = await t.run(seedMuseum);
  const visit = {
    visibility: "public" as const,
    localId: crypto.randomUUID(),
    venueId,
    visitedOn: "2026-09-01",
    timeZone: "America/Los_Angeles",
    startedAt: Date.parse("2026-09-01T20:00:00Z"),
  };
  const upsert = (overrides = {}) =>
    user.as.mutation(api.visits.upsertJournal, {
      scope: user.scope,
      visit: { ...visit, ...overrides },
    });
  return { t, user, visit, upsert };
}

it("preserves capture dates, real times, empty visits, and UUID idempotence", async () => {
  const { t, visit, upsert } = await fixture();
  const first = await upsert();
  expect(await upsert()).toEqual(first);
  const endedAt = visit.startedAt + 60_000;
  expect(await upsert({ endedAt })).toMatchObject({
    _id: first._id,
    visitedOn: visit.visitedOn,
    startedAt: visit.startedAt,
    endedAt,
  });
  const second = await upsert({ localId: crypto.randomUUID() });
  expect(second._id).not.toBe(first._id);
  expect(await t.run((ctx) => ctx.db.query("visits").collect())).toHaveLength(2);
  expect(await t.run((ctx) => ctx.db.query("collections").collect())).toEqual([]);
});

it("supports a manual visit without inventing timestamps", async () => {
  const { upsert } = await fixture();
  const row = await upsert({ startedAt: undefined });
  expect(row).not.toHaveProperty("startedAt");
});

it.each([{ localId: "" }, { endedAt: 1 }, { startedAt: NaN }])("validates visit input %j", async (invalid) => {
  const { upsert } = await fixture();
  await expect(upsert(invalid)).rejects.toMatchObject({
    data: { code: "invalid_visit" },
  });
});

it("isolates owners and lets an existing visit move to another museum", async () => {
  const { t, user, visit, upsert } = await fixture();
  const first = await upsert();
  const other = await seedDevice(t);
  const second = await other.as.mutation(api.visits.upsertJournal, {
    scope: other.scope,
    visit,
  });
  expect(second._id).not.toBe(first._id);
  await expect(other.as.mutation(api.visits.upsertJournal, { scope: user.scope, visit })).rejects.toMatchObject({
    data: { code: "sync_scope_changed" },
  });
  const venueId = await t.run(seedMuseum);
  const museum = await t.run((ctx) => ctx.db.get("museums", venueId));
  expect(await upsert({ venueId })).toMatchObject({ _id: first._id, venueId, venueName: museum!.name });
});

it("clears gallery context from the previous museum when moving a visit", async () => {
  const { t, upsert } = await fixture();
  const first = await upsert();
  await t.run((ctx) => ctx.db.patch("visits", first._id, { lastConfidentAt: Date.now(), lastConfidentGallery: "4" }));
  const venueId = await t.run(seedMuseum);
  const moved = await upsert({ venueId });
  expect(moved.lastConfidentGallery).toBeUndefined();
  expect(moved.lastConfidentAt).toBeUndefined();
});
