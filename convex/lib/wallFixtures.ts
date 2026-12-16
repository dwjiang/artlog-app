import { api } from "../_generated/api";
import type { Id } from "../_generated/dataModel";
import type { Harness } from "../test.helpers";
import { fileStorage } from "./fileStorage";
import { socialUser, socialVisit } from "./socialTestFixtures";
import { seedDevice } from "./testFactories";

let readers = 0;
// Sequential defaults keep random hex out of usernames, where the profanity filter reads it as leetspeak.
export async function wallFixture(t: Harness, sub = String(++readers)) {
  const device = await seedDevice(t);
  await t.run((ctx) =>
    ctx.db.patch("devices", device.deviceId, {
      accountLinkProof: { provider: "apple", sub, expiresAt: Date.now() + 10000 },
    }),
  );
  const accountId = await device.as.mutation(api.accounts.linkAccount, {
    provider: "apple",
    providerUserId: sub,
    nonce: (
      await device.as.mutation(api.devices.createChallenge, {
        purpose: "assert",
      })
    ).nonce,
    assertionBase64: "",
  });
  const { scope } = await device.as.query(api.accounts.me, {});
  while (!(await device.as.mutation(api.journalClaims.resume, { scope })).complete) {
    /* Finish the fixture's claim. */
  }
  const profile = await device.as.action(api.profiles.create, {
    username: `reader_${sub}`,
    name: "Reader",
  });
  const saveLocalId = crypto.randomUUID();
  const saveId = await t.run((ctx) =>
    ctx.db.insert("collections", {
      owner: { kind: "account", accountId },
      localId: saveLocalId,
      snapshot: {
        title: "Saved title",
        artist: "Saved artist",
        date: "1900",
        medium: "Oil",
      },
      savedAt: 1,
      updatedAt: 1,
      updatedBy: device.deviceId,
      changeVersion: 1,
    }),
  );
  const layout = { x: 0, y: 0, width: 0.5, layer: 0, frame: "oak" as const };
  const selection = { placementId: crypto.randomUUID(), saveLocalId, layout };
  const input = { scope, revision: 0, color: "#45524B", items: [selection] };
  return {
    ...device,
    accountId,
    scope,
    profile,
    saveId,
    saveLocalId,
    layout,
    selection,
    input,
  };
}

/** An owner whose public wall hangs one of three album photos of a saved artwork, and a signed-in viewer. */
export async function photoWallFixture(t: Harness) {
  const owner = await socialUser(t);
  const viewer = await socialUser(t);
  const visit = await socialVisit(t, owner, 1);
  const save = visit.saves[0];
  const photos = await t.run(async (ctx) => {
    const rows: { id: Id<"artworkPhotos">; localId: string; storageId: Id<"files"> }[] = [];
    for (const kind of ["full", "detail", "label"] as const) {
      const localId = crypto.randomUUID();
      const storageId = await fileStorage.store(ctx, new Blob([kind], { type: "image/jpeg" }));
      const id = await ctx.db.insert("artworkPhotos", {
        owner: { kind: "account", accountId: owner.accountId },
        saveId: save.id,
        savedLocalId: save.localId,
        localId,
        kind,
        visitLocalId: visit.visit.localId,
        capturedAt: rows.length + 1,
        storageId,
        width: 400,
        height: 600,
        updatedAt: 1,
        changeVersion: 1,
      });
      rows.push({ id, localId, storageId });
    }
    return rows;
  });
  const input = {
    scope: owner.scope,
    revision: 0,
    color: "#FCFCF9",
    items: [
      {
        placementId: crypto.randomUUID(),
        saveLocalId: save.localId,
        photoLocalId: photos[0].localId,
        layout: { x: 0, y: 0, width: 0.4, layer: 0, frame: "black" as const },
      },
    ],
  };
  const wall = await owner.as.mutation(api.walls.setLayout, input);
  return { t, owner, viewer, visit, save, photos, wall, input, itemId: wall.items[0].itemId };
}
