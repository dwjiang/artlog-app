import { decodeJwt, errors, exportPKCS8, generateKeyPair } from "jose";
import { beforeAll, beforeEach, expect, it, vi } from "vitest";

import type { JournalOwner } from "../shared/journal/contracts";
import { api, internal } from "./_generated/api";
import { revokeAppleAuthorization } from "./lib/appleRevocation";
import { verifyAppleIdentityToken } from "./lib/appleToken";
import { fileStorage } from "./lib/fileStorage";
import { verifyGoogleIdentityToken } from "./lib/googleToken";
import { limitDevice } from "./lib/rateLimits";
import { readyFiles, seedDevice, seedJournalVisit, seedMuseum, seedSave, seedScan } from "./lib/testFactories";
import type { AccountProvider } from "./lib/validators";
import { harness, signIn, stubSentry, type Harness } from "./test.helpers";

vi.mock("./lib/appleToken", () => ({ verifyAppleIdentityToken: vi.fn<typeof verifyAppleIdentityToken>() }));
vi.mock("./lib/appleRevocation", () => ({ revokeAppleAuthorization: vi.fn<typeof revokeAppleAuthorization>() }));
vi.mock("./lib/googleToken", () => ({ verifyGoogleIdentityToken: vi.fn<typeof verifyGoogleIdentityToken>() }));
let privateKey: string;
beforeAll(async () => {
  privateKey = await exportPKCS8((await generateKeyPair("RS256", { extractable: true })).privateKey);
});
beforeEach(() => {
  vi.stubEnv("JWT_PRIVATE_KEY", privateKey);
  vi.stubEnv("APP_ATTEST_REQUIRED", "false");
  vi.mocked(verifyAppleIdentityToken).mockResolvedValue({
    sub: "apple-user",
    email: "me@example.com",
  });
  vi.mocked(verifyGoogleIdentityToken).mockResolvedValue({ sub: "google-user", email: "me@example.com" });
  vi.mocked(revokeAppleAuthorization).mockReset();
});

async function nativeSignIn(device: Awaited<ReturnType<typeof seedDevice>>, provider: AccountProvider = "apple") {
  const { nonce } = await device.as.mutation(api.devices.createChallenge, { purpose: provider });
  return device.as.action(api.auth.signIn, {
    provider: `${provider}-native`,
    params: { identityToken: "verified-token", nonce },
  });
}

async function link(
  device: Awaited<ReturnType<typeof seedDevice>>,
  provider: AccountProvider = "apple",
  providerUserId = `${provider}-user`,
) {
  const { nonce } = await device.as.mutation(api.devices.createChallenge, {
    purpose: "assert",
  });
  return device.as.mutation(api.accounts.linkAccount, {
    provider,
    providerUserId,
    nonce,
    assertionBase64: "",
  });
}

const ownedRows = (t: Harness, table: "visits" | "collections" | "artworkPhotos", owner: JournalOwner) =>
  t.run((ctx) =>
    ctx.db
      .query(table)
      .withIndex("by_owner_localId", (q) => q.eq("owner", owner))
      .collect(),
  );

const providers = [
  { provider: "apple", other: "google", verifyToken: verifyAppleIdentityToken },
  { provider: "google", other: "apple", verifyToken: verifyGoogleIdentityToken },
] as const;

it.each(providers)(
  "links two $provider devices to one journal while preserving their device sessions",
  async ({ provider }) => {
    const t = harness();
    const devices = [await seedDevice(t), await seedDevice(t)];
    for (const device of [...devices, devices[0]]) {
      const result = await nativeSignIn(device, provider);
      expect(decodeJwt(result.tokens!.token).sub?.split("|")[0]).toBe(device.userId);
      expect((await device.as.query(api.devices.me, {}))?.deviceId).toBe(device.deviceId);
      await link(device, provider);
    }
    const a = await devices[0].as.query(api.accounts.me, {});
    expect(await devices[1].as.query(api.accounts.me, {})).toMatchObject({
      accountId: a.accountId,
      deviceCount: 2,
      linked: true,
      email: "me@example.com",
    });
    expect(await t.run((ctx) => ctx.db.query("authAccounts").collect())).toHaveLength(1);
  },
);

it("keeps Apple and Google accounts separate even with matching subjects and emails", async () => {
  const t = harness();
  vi.mocked(verifyGoogleIdentityToken).mockResolvedValueOnce({ sub: "apple-user", email: "me@example.com" });
  const apple = await seedDevice(t);
  const google = await seedDevice(t);
  await nativeSignIn(apple);
  await nativeSignIn(google, "google");
  const appleId = await link(apple);
  const googleId = await link(google, "google", "apple-user");
  expect(googleId).not.toBe(appleId);
  expect(await t.run((ctx) => ctx.db.query("authAccounts").collect())).toHaveLength(2);
});

it.each(providers)(
  "rejects invalid $provider tokens, forged subjects and proofs from another provider",
  async ({ provider, other, verifyToken }) => {
    const t = harness();
    const device = await seedDevice(t);
    await expect(
      t.action(api.auth.signIn, {
        provider: `${provider}-native`,
        params: { identityToken: "token", nonce: "nonce" },
      }),
    ).rejects.toThrow("unauthenticated");
    vi.mocked(verifyToken).mockRejectedValueOnce(new Error("wrong audience"));
    await expect(nativeSignIn(device, provider)).rejects.toThrow("wrong audience");
    await expect(link(device, provider)).rejects.toThrow("sign_in_required");
    await nativeSignIn(device, provider);
    await expect(link(device, provider, "forged")).rejects.toThrow("sign_in_required");
    await expect(link(device, other, `${provider}-user`)).rejects.toThrow("sign_in_required");
    expect((await device.as.query(api.accounts.me, {})).linked).toBe(false);
  },
);

it.each(providers)(
  "answers $provider tokens jose rejects with a sign-in code instead of a bare server error",
  async ({ provider, verifyToken }) => {
    const t = harness();
    const device = await seedDevice(t);
    vi.mocked(verifyToken).mockRejectedValueOnce(
      new errors.JWTClaimValidationFailed("unexpected aud", {}, "aud", "check_failed"),
    );
    await expect(nativeSignIn(device, provider)).rejects.toThrow(
      new RegExp(`invalid_${provider}_identity.*ERR_JWT_CLAIM_VALIDATION_FAILED`),
    );
    expect((await device.as.query(api.accounts.me, {})).linked).toBe(false);
  },
);

// The phone's old session is refused, so it signs in again and registers as a new device.
async function expectRetired(t: Harness, device: Awaited<ReturnType<typeof seedDevice>>) {
  expect(await device.as.query(api.devices.me, {})).toBeNull();
  expect(await device.as.query(api.devices.sessionRevoked, {})).toBe(true);
  await expect(device.as.mutation(api.devices.registerDevice, { platform: "ios" })).rejects.toThrow("session_revoked");
  const row = await t.run((ctx) => ctx.db.get("devices", device.deviceId));
  expect(row).toHaveProperty("retiredAt");
  expect(row).not.toHaveProperty("authUserId");
  expect(row).not.toHaveProperty("accountId");
  expect(await t.run((ctx) => ctx.db.get("users", device.userId))).toBeNull();
}

it("purges every sign-in association without touching another device", async () => {
  vi.useFakeTimers();
  const t = harness();
  const device = await seedDevice(t);
  const other = await seedDevice(t);
  const otherAuthAccount = await t.run(async (ctx) => {
    for (let i = 0; i < 61; i++) {
      await ctx.db.insert("authAccounts", {
        userId: device.userId,
        provider: i % 2 === 0 ? "apple-native" : "google-native",
        providerAccountId: `previous-identity-${i}`,
      });
    }
    return ctx.db.insert("authAccounts", {
      userId: other.userId,
      provider: "anonymous",
      providerAccountId: "other-installation",
    });
  });

  await device.as.mutation(api.accounts.deleteAccount, {});
  await expectRetired(t, device);
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  expect(
    await t.run((ctx) =>
      ctx.db
        .query("authAccounts")
        .withIndex("userIdAndProvider", (q) => q.eq("userId", device.userId))
        .collect(),
    ),
  ).toEqual([]);
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("authSessions")
        .withIndex("userId", (q) => q.eq("userId", device.userId))
        .collect(),
    ),
  ).toEqual([]);
  expect(await t.run((ctx) => ctx.db.get("authAccounts", otherAuthAccount))).not.toBeNull();
  expect((await other.as.query(api.devices.me, {}))?.deviceId).toBe(other.deviceId);
});

async function pair(t: Harness, provider: AccountProvider = "apple") {
  const a = await seedDevice(t);
  const b = await seedDevice(t);
  for (const device of [a, b]) {
    await nativeSignIn(device, provider);
    await link(device, provider);
    const { scope } = await device.as.query(api.accounts.me, {});
    while (!(await device.as.mutation(api.journalClaims.resume, { scope })).complete) {}
  }
  return { a, b };
}

it.each(providers)(
  "consumes $provider challenges and rejects replay, expiration and another device’s or provider’s challenge",
  async ({ provider, other }) => {
    const t = harness();
    const a = await seedDevice(t);
    const b = await seedDevice(t);
    const { nonce } = await a.as.mutation(api.devices.createChallenge, { purpose: provider });
    const args = { provider, sub: "native-user", nonce };
    const record = internal.nativeLogin.recordVerifiedIdentity;
    await expect(b.as.mutation(record, args)).rejects.toThrow("challenge_invalid");
    await expect(a.as.mutation(record, { ...args, provider: other })).rejects.toThrow("challenge_invalid");
    await a.as.mutation(record, args);
    await expect(a.as.mutation(record, args)).rejects.toThrow("challenge_invalid");
    await t.run((ctx) =>
      ctx.db.patch("devices", a.deviceId, { accountLinkProof: { provider, sub: "native-user", expiresAt: 0 } }),
    );
    await expect(link(a, provider, "native-user")).rejects.toThrow("sign_in_required");
  },
);

it("links idempotently and reports two devices without exposing the Apple subject", async () => {
  const t = harness();
  const { a, b } = await pair(t);
  await link(a);
  const me = await b.as.query(api.accounts.me, {});
  expect(me).toMatchObject({
    linked: true,
    deviceCount: 2,
    provider: "apple",
    email: "me@example.com",
  });
  expect(me).not.toHaveProperty("providerUserId");
});

it("spends the proof of a repeat sign-in to the account the device already uses", async () => {
  const t = harness();
  const { a } = await pair(t);
  const { accountId, scope } = await a.as.query(api.accounts.me, {});
  await nativeSignIn(a);
  expect(await link(a)).toBe(accountId);
  expect(await t.run((ctx) => ctx.db.get("devices", a.deviceId))).not.toHaveProperty("accountLinkProof");
  expect((await a.as.query(api.accounts.me, {})).scope).toBe(scope);
});

it("links a device whose account row is gone as a guest and moves its scope", async () => {
  const t = harness();
  const { a } = await pair(t);
  const { accountId } = await a.as.query(api.accounts.me, {});
  await t.run((ctx) => ctx.db.delete("accounts", accountId!));
  const dangling = await a.as.query(api.accounts.me, {});
  expect(dangling).toMatchObject({ linked: false, scope: `device:${a.deviceId}:1` });

  await nativeSignIn(a);
  const relinked = await link(a);
  expect(relinked).not.toBe(accountId);
  expect(await a.as.query(api.accounts.me, {})).toMatchObject({
    linked: true,
    accountId: relinked,
    scope: `account:${relinked}:2`,
  });
});

it("leaves rate limits per device on linking", async () => {
  const t = harness();
  const a = await seedDevice(t);
  const b = await seedDevice(t);
  await nativeSignIn(a);
  await link(a);
  await nativeSignIn(b);
  await link(b);
  vi.spyOn(Date, "now").mockReturnValue(Date.now());
  for (let i = 0; i < 60; i++) {
    await t.run((ctx) => limitDevice(ctx, "sync", a.deviceId));
  }
  await expect(t.run((ctx) => limitDevice(ctx, "sync", a.deviceId))).rejects.toThrow("rate_limited");
  await expect(t.run((ctx) => limitDevice(ctx, "sync", b.deviceId))).resolves.toBeNull();
});

it("reports the usable profile and whether sign-in still moves the journal, so social screens skip the wall", async () => {
  const t = harness();
  const device = await seedDevice(t);
  expect(await device.as.query(api.accounts.me, {})).toMatchObject({ profileId: null, claimComplete: true });
  await nativeSignIn(device);
  await link(device);
  const { scope, ...linked } = await device.as.query(api.accounts.me, {});
  expect(linked).toMatchObject({ linked: true, hasProfile: false, profileId: null, claimComplete: false });
  while (!(await device.as.mutation(api.journalClaims.resume, { scope })).complete) {}
  expect(await device.as.query(api.accounts.me, {})).toMatchObject({ profileId: null, claimComplete: true });
  const { profileId } = await device.as.action(api.profiles.create, { username: "first_reader", name: "Reader" });
  expect((await device.as.query(api.accounts.me, {})).profileId).toBe(profileId);
  await t.run((ctx) => ctx.db.patch("profiles", profileId, { active: false }));
  expect(await device.as.query(api.accounts.me, {})).toMatchObject({ hasProfile: true, profileId: null });
});

const unregistered = {
  linked: false,
  deviceCount: 0,
  accountId: null,
  provider: null,
  email: null,
  hasProfile: false,
  profileId: null,
  claimComplete: true,
  safetyChecks: null,
  scope: "",
};

it("answers a first launch before its device registers, then with the registered device's scope", async () => {
  const t = harness();
  const user = await signIn(t);
  expect(await user.as.query(api.accounts.me, {})).toEqual(unregistered);
  const { deviceId } = await user.as.mutation(api.devices.registerDevice, { platform: "ios" });
  expect(await user.as.query(api.accounts.me, {})).toEqual({ ...unregistered, scope: `device:${deviceId}:0` });
  await t.run((ctx) => ctx.db.patch("devices", deviceId, { banned: true }));
  await expect(user.as.query(api.accounts.me, {})).rejects.toMatchObject({ data: { code: "device_banned" } });
  await expect(t.query(api.accounts.me, {})).rejects.toMatchObject({ data: { code: "unauthenticated" } });
});

it("keeps one safety-checks answer per account, which an `ifUnset` answer never overrides", async () => {
  const t = harness();
  const { a, b } = await pair(t);
  expect(await a.as.query(api.accounts.me, {})).toMatchObject({ safetyChecks: null });
  expect(await a.as.mutation(api.accounts.setSafetyChecks, { enabled: true, ifUnset: true })).toBe(true);
  expect(await b.as.mutation(api.accounts.setSafetyChecks, { enabled: false, ifUnset: true })).toBe(true);
  expect(await b.as.query(api.accounts.me, {})).toMatchObject({ safetyChecks: true });
  await b.as.mutation(api.accounts.setSafetyChecks, { enabled: false });
  expect(await a.as.query(api.accounts.me, {})).toMatchObject({ safetyChecks: false });
  const guest = await seedDevice(t);
  expect(await guest.as.query(api.accounts.me, {})).toMatchObject({ safetyChecks: null });
  await expect(guest.as.mutation(api.accounts.setSafetyChecks, { enabled: true })).rejects.toMatchObject({
    data: { code: "sign_in_required" },
  });
});

it("unlink removes only this device and clears pending proof so it cannot silently relink", async () => {
  const t = harness();
  const { a, b } = await pair(t);
  await a.as.mutation(api.accounts.unlink, {});
  expect(await a.as.query(api.accounts.me, {})).toMatchObject({
    linked: false,
    deviceCount: 0,
  });
  expect(await b.as.query(api.accounts.me, {})).toMatchObject({
    linked: true,
    deviceCount: 1,
  });
  await expect(link(a)).rejects.toThrow("sign_in_required");
  expect(await t.run((ctx) => ctx.db.get("devices", a.deviceId))).toMatchObject({
    authUserId: a.userId,
  });
});

it("deleting an account retires every device and removes its Apple auth association", async () => {
  const t = harness();
  const { a, b } = await pair(t);
  const other = await seedDevice(t);
  await a.as.mutation(api.accounts.deleteAccount, {});
  for (const device of [a, b]) await expectRetired(t, device);
  expect(await t.run((ctx) => ctx.db.query("accounts").collect())).toHaveLength(0);
  expect(await t.run((ctx) => ctx.db.query("authAccounts").collect())).toHaveLength(0);
  expect((await other.as.query(api.devices.me, {}))?.deviceId).toBe(other.deviceId);
  expect(await other.as.query(api.devices.sessionRevoked, {})).toBe(false);
});

it("revokes Sign in with Apple with the fresh code after deletion commits, keeping the deletion if Apple fails", async () => {
  vi.useFakeTimers();
  // convex-test logs the failed job.
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.mocked(revokeAppleAuthorization).mockRejectedValue(new Error("Apple unavailable"));
  const t = harness();
  const { a } = await pair(t);
  await a.as.mutation(api.accounts.deleteAccount, { appleAuthorizationCode: "fresh-code" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  expect(revokeAppleAuthorization).toHaveBeenCalledExactlyOnceWith("fresh-code", "apple-user");
  expect(await t.run((ctx) => ctx.db.query("accounts").collect())).toHaveLength(0);
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(jobs.find((job) => job.name === "accounts:revokeApple")?.state.kind).toBe("failed");
});

it("asks Apple to revoke nothing without a fresh code or for a Google account", async () => {
  vi.useFakeTimers();
  const t = harness();
  const { a } = await pair(t);
  await a.as.mutation(api.accounts.deleteAccount, {});
  const { a: google } = await pair(t, "google");
  await google.as.mutation(api.accounts.deleteAccount, { appleAuthorizationCode: "fresh-code" });
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  expect(revokeAppleAuthorization).not.toHaveBeenCalled();
  expect(await t.run((ctx) => ctx.db.query("accounts").collect())).toHaveLength(0);
});

it("checks every claim on deletion and forgets a device’s claim once it unlinks", async () => {
  const t = harness();
  const { a, b } = await pair(t);
  const accountId = (await a.as.query(api.accounts.me, {})).accountId!;
  for (let i = 0; i < 25; i++) {
    const { deviceId } = await seedDevice(t);
    await t.run((ctx) => ctx.db.insert("journalClaims", { deviceId, accountId, phase: "complete", completedAt: 1 }));
  }
  await b.as.mutation(api.accounts.unlink, {});
  await nativeSignIn(b);
  await link(b);
  await expect(a.as.mutation(api.accounts.deleteAccount, {})).rejects.toThrow("claim_required");
  const { scope } = await b.as.query(api.accounts.me, {});
  while (!(await b.as.mutation(api.journalClaims.resume, { scope })).complete) {}
  await b.as.mutation(api.accounts.unlink, {});
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("journalClaims")
        .withIndex("by_deviceId", (q) => q.eq("deviceId", b.deviceId))
        .collect(),
    ),
  ).toEqual([]);
  await a.as.mutation(api.accounts.deleteAccount, {});
  expect(await t.run((ctx) => ctx.db.query("journalClaims").collect())).toEqual([]);
});

it("purges the deleted account’s journal, photos and sync state without extra monitoring jobs", async () => {
  vi.useFakeTimers();
  vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
  const t = harness();
  const { a } = await pair(t);
  const accountId = (await a.as.query(api.accounts.me, {})).accountId!;
  const owner = { kind: "account" as const, accountId };
  await t.run(async (ctx) => {
    const venueId = await seedMuseum(ctx);
    const stored = await fileStorage.store(ctx, new Blob([new Uint8Array([0xff, 0xd8, 0xff])]));
    await ctx.db.insert("journalSyncState", { owner, version: 70 });
    for (let i = 0; i < 5; i++) {
      await seedJournalVisit(ctx, a.deviceId, venueId, { owner, changeVersion: i + 1 });
    }
    for (let i = 0; i < 60; i++) {
      await seedSave(ctx, a.deviceId, { owner, changeVersion: i + 6, ...(i === 0 ? { cropStorageId: stored } : {}) });
    }
  });
  await a.as.mutation(api.accounts.deleteAccount, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(new Set(jobs.map((job) => job.name))).toEqual(
    new Set(["accounts:purgeJournal", "accounts:advancePurge", "files:expire", "files:sweep"]),
  );
  expect(await ownedRows(t, "collections", owner)).toEqual([]);
  expect(await ownedRows(t, "visits", owner)).toEqual([]);
  expect(await t.run((ctx) => ctx.db.query("journalSyncState").collect())).toEqual([]);
  expect(await readyFiles(t)).toEqual([]);
});

it("restarts a purge that stopped from its recorded phase once it has stalled for an hour, and reports the stall", async () => {
  vi.useFakeTimers();
  const sentry = stubSentry();
  const t = harness();
  const guest = await seedDevice(t);
  const owner = { kind: "device" as const, deviceId: guest.deviceId };
  await t.run(async (ctx) => {
    const venueId = await seedMuseum(ctx);
    await seedJournalVisit(ctx, guest.deviceId, venueId);
  });
  await guest.as.mutation(api.accounts.deleteAccount, {});
  // The chain stops as it would after a batch throws.
  await t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
      if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
    }
  });
  const jobs = () => t.run((ctx) => ctx.db.query("purgeJobs").collect());
  expect(await jobs()).toMatchObject([{ progress: { kind: "device", deviceId: guest.deviceId, phase: "sessions" } }]);

  await t.action(internal.accounts.resumePurges, {});
  expect(sentry).not.toHaveBeenCalled();

  vi.setSystemTime(Date.now() + 60 * 60_000 + 1);
  await t.action(internal.accounts.resumePurges, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await jobs()).toEqual([]);
  expect(await ownedRows(t, "visits", owner)).toEqual([]);
  expect(sentry).toHaveBeenCalledOnce();
  expect(JSON.parse(String(sentry.mock.calls[0][1]?.body).split("\n")[2]).tags).toMatchObject({
    operation: "accounts.resume_purges",
    error_code: "purge_stalled",
  });
});

it("finishes a guest's deletion that was queued before a deploy", async () => {
  vi.useFakeTimers();
  const t = harness();
  const { deviceId, userId } = await seedDevice(t);
  await t.run(async (ctx) => {
    await seedJournalVisit(ctx, deviceId, await seedMuseum(ctx));
    await ctx.db.patch("devices", deviceId, { authUserId: undefined, retiredAt: Date.now() });
    await ctx.scheduler.runAfter(0, internal.accounts.purgeRetiredDevice, { deviceId, userId, phase: "sessions" });
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await ownedRows(t, "visits", { kind: "device", deviceId })).toEqual([]);
  expect(await t.run((ctx) => ctx.db.query("authSessions").collect())).toEqual([]);
});

it("deleting a guest's data purges its backup and push token, unlinks what it shared and leaves other guests alone", async () => {
  vi.useFakeTimers();
  const t = harness();
  const guest = await seedDevice(t);
  const other = await seedDevice(t);
  const owner = { kind: "device" as const, deviceId: guest.deviceId };
  const seeded = await t.run(async (ctx) => {
    const venueId = await seedMuseum(ctx);
    const crop = await fileStorage.store(ctx, new Blob([new Uint8Array([0xff, 0xd8, 0xff])]));
    const photo = await fileStorage.store(ctx, new Blob([new Uint8Array([0xff, 0xd8, 0xfe])]));
    const visitId = await seedJournalVisit(ctx, guest.deviceId, venueId);
    const otherVisitId = await seedJournalVisit(ctx, other.deviceId, venueId);
    const savedLocalId = crypto.randomUUID();
    const saveId = await seedSave(ctx, guest.deviceId, {
      localId: savedLocalId,
      changeVersion: 2,
      cropStorageId: crop,
    });
    const otherSaveId = await seedSave(ctx, other.deviceId, { localId: savedLocalId, changeVersion: 2 });
    const album = { kind: "full" as const, capturedAt: 1, updatedAt: 1, changeVersion: 3 };
    await ctx.db.insert("artworkPhotos", {
      ...album,
      owner,
      localId: crypto.randomUUID(),
      savedLocalId,
      saveId,
      storageId: photo,
    });
    // A claim moves only live album rows; a deleted one stays with the device even when its save moved on.
    await ctx.db.insert("artworkPhotos", {
      ...album,
      owner,
      localId: crypto.randomUUID(),
      savedLocalId,
      saveId: otherSaveId,
      deletedAt: 1,
    });
    await ctx.db.insert("journalSyncState", { owner, version: 3 });
    await ctx.db.insert("pushTokens", { deviceId: guest.deviceId, token: "push", friends: true, reactions: true });
    const feedbackId = await ctx.db.insert("appFeedback", { owner, message: "Hi", appVersion: "1", osVersion: "26" });
    const scanId = await seedScan(ctx, { deviceId: guest.deviceId, venueId, visitId });
    return { crop, photo, visitId, otherVisitId, otherSaveId, feedbackId, scanId };
  });

  await guest.as.mutation(api.accounts.deleteAccount, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);

  await expectRetired(t, guest);
  for (const table of ["visits", "collections", "artworkPhotos"] as const) {
    expect(await ownedRows(t, table, owner)).toEqual([]);
  }
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("journalSyncState")
        .withIndex("by_owner", (q) => q.eq("owner", owner))
        .collect(),
    ),
  ).toEqual([]);
  for (const id of [seeded.crop, seeded.photo]) {
    expect(await t.run((ctx) => fileStorage.getMetadata(ctx, id))).toBeNull();
  }
  expect(await t.run((ctx) => ctx.db.query("pushTokens").collect())).toEqual([]);
  expect(await t.run((ctx) => ctx.db.get("appFeedback", seeded.feedbackId))).not.toHaveProperty("owner");
  expect(await t.run((ctx) => ctx.db.get("scans", seeded.scanId))).toMatchObject({ deviceId: guest.deviceId });
  expect(await t.run((ctx) => ctx.db.get("visits", seeded.otherVisitId))).not.toBeNull();
  expect(await t.run((ctx) => ctx.db.get("collections", seeded.otherSaveId))).not.toBeNull();
  expect((await other.as.query(api.devices.me, {}))?.deviceId).toBe(other.deviceId);
});
