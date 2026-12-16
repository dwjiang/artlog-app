import { decodeJwt, errors, exportPKCS8, generateKeyPair } from "jose";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";

import { api, internal } from "./_generated/api";
import { revokeAppleAuthorization } from "./lib/appleRevocation";
import { verifyAppleIdentityToken } from "./lib/appleToken";
import { fileStorage } from "./lib/fileStorage";
import { verifyGoogleIdentityToken } from "./lib/googleToken";
import { limitDevice } from "./lib/rateLimits";
import { seedDevice, seedJournalVisit, seedMuseum, seedScan } from "./lib/testFactories";
import { harness, signIn, type Harness } from "./test.helpers";

vi.mock("./lib/appleToken", () => ({ verifyAppleIdentityToken: vi.fn<typeof verifyAppleIdentityToken>() }));
vi.mock("./lib/appleRevocation", () => ({ revokeAppleAuthorization: vi.fn<typeof revokeAppleAuthorization>() }));
vi.mock("./lib/googleToken", () => ({ verifyGoogleIdentityToken: vi.fn<typeof verifyGoogleIdentityToken>() }));
let privateKey: string;
beforeAll(async () => {
  privateKey = await exportPKCS8((await generateKeyPair("RS256", { extractable: true })).privateKey);
});
beforeEach(() => {
  vi.stubEnv("JWT_PRIVATE_KEY", privateKey);
  vi.stubEnv("CONVEX_SITE_URL", "https://test.convex.site");
  vi.stubEnv("APP_ATTEST_REQUIRED", "false");
  vi.mocked(verifyAppleIdentityToken).mockResolvedValue({
    sub: "apple-user",
    email: "me@example.com",
  });
  vi.mocked(verifyGoogleIdentityToken).mockResolvedValue({ sub: "google-user", email: "me@example.com" });
  vi.mocked(revokeAppleAuthorization).mockReset();
});
afterEach(() => vi.unstubAllEnvs());

async function appleSignIn(device: Awaited<ReturnType<typeof seedDevice>>) {
  const { nonce } = await device.as.mutation(api.devices.createChallenge, {
    purpose: "apple",
  });
  return device.as.action(api.auth.signIn, {
    provider: "apple-native",
    params: { identityToken: "verified-token", nonce },
  });
}

async function link(
  device: Awaited<ReturnType<typeof seedDevice>>,
  providerUserId = "apple-user",
  provider: "apple" | "google" = "apple",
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

async function googleSignIn(device: Awaited<ReturnType<typeof seedDevice>>) {
  const { nonce } = await device.as.mutation(api.devices.createChallenge, { purpose: "google" });
  return device.as.action(api.auth.signIn, {
    provider: "google-native",
    params: { identityToken: "google-token", nonce },
  });
}

it("links two Google devices to one journal while preserving their device sessions", async () => {
  const t = harness();
  const devices = [await seedDevice(t), await seedDevice(t)];
  for (const device of [...devices, devices[0]]) {
    const result = await googleSignIn(device);
    expect(decodeJwt(result.tokens!.token).sub?.split("|")[0]).toBe(device.userId);
    await link(device, "google-user", "google");
  }
  const a = await devices[0].as.query(api.accounts.me, {});
  expect(await devices[1].as.query(api.accounts.me, {})).toMatchObject({
    accountId: a.accountId,
    deviceCount: 2,
    linked: true,
    email: "me@example.com",
  });
  expect(await t.run((ctx) => ctx.db.query("authAccounts").collect())).toHaveLength(1);
});

it("keeps Apple and Google accounts separate even with matching subjects and emails", async () => {
  const t = harness();
  vi.mocked(verifyGoogleIdentityToken).mockResolvedValueOnce({ sub: "apple-user", email: "me@example.com" });
  const apple = await seedDevice(t);
  const google = await seedDevice(t);
  await appleSignIn(apple);
  await googleSignIn(google);
  const appleId = await link(apple);
  const googleId = await link(google, "apple-user", "google");
  expect(googleId).not.toBe(appleId);
  expect(await t.run((ctx) => ctx.db.query("authAccounts").collect())).toHaveLength(2);
});

it("rejects invalid Google tokens, forged subjects and proofs from another provider", async () => {
  const t = harness();
  const device = await seedDevice(t);
  await expect(
    t.action(api.auth.signIn, { provider: "google-native", params: { identityToken: "token", nonce: "nonce" } }),
  ).rejects.toThrow("unauthenticated");
  vi.mocked(verifyGoogleIdentityToken).mockRejectedValueOnce(new Error("wrong audience"));
  await expect(googleSignIn(device)).rejects.toThrow("wrong audience");
  await expect(link(device, "google-user", "google")).rejects.toThrow("sign_in_required");
  await googleSignIn(device);
  await expect(link(device, "forged", "google")).rejects.toThrow("sign_in_required");
  await expect(link(device, "google-user", "apple")).rejects.toThrow("sign_in_required");
  expect((await device.as.query(api.accounts.me, {})).linked).toBe(false);
});

it("names a token jose rejected with a sign-in code instead of a bare server error", async () => {
  const t = harness();
  const device = await seedDevice(t);
  vi.mocked(verifyGoogleIdentityToken).mockRejectedValueOnce(
    new errors.JWTClaimValidationFailed("unexpected aud", {}, "aud", "check_failed"),
  );
  await expect(googleSignIn(device)).rejects.toThrow(/invalid_google_identity.*ERR_JWT_CLAIM_VALIDATION_FAILED/);
  expect((await device.as.query(api.accounts.me, {})).linked).toBe(false);
});

it("rejects Google challenge replay, another device's challenge and a challenge for Apple", async () => {
  const t = harness();
  const a = await seedDevice(t);
  const b = await seedDevice(t);
  const { nonce } = await a.as.mutation(api.devices.createChallenge, { purpose: "google" });
  const args = { provider: "google" as const, sub: "google-user", nonce };
  await expect(b.as.mutation(internal.nativeLogin.recordVerifiedIdentity, args)).rejects.toThrow("challenge_invalid");
  await a.as.mutation(internal.nativeLogin.recordVerifiedIdentity, args);
  await expect(a.as.mutation(internal.nativeLogin.recordVerifiedIdentity, args)).rejects.toThrow("challenge_invalid");
  const apple = await a.as.mutation(api.devices.createChallenge, { purpose: "apple" });
  await expect(
    a.as.mutation(internal.nativeLogin.recordVerifiedIdentity, { ...args, nonce: apple.nonce }),
  ).rejects.toThrow("challenge_invalid");
});

it("deletes Google's auth association and retires every device after the journal claims complete", async () => {
  const t = harness();
  const devices = [await seedDevice(t), await seedDevice(t)];
  for (const device of devices) {
    await googleSignIn(device);
    await link(device, "google-user", "google");
    const { scope } = await device.as.query(api.accounts.me, {});
    while (!(await device.as.mutation(api.journalClaims.resume, { scope })).complete) {}
  }
  await devices[0].as.mutation(api.accounts.deleteAccount, {});
  for (const device of devices) await expectRetired(t, device);
  expect(await t.run((ctx) => ctx.db.query("authAccounts").collect())).toHaveLength(0);
});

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

it.each(["guest", "linked"] as const)(
  "purges every %s sign-in association without touching another device",
  async (kind) => {
    vi.useFakeTimers();
    try {
      const t = harness();
      const device = kind === "guest" ? await seedDevice(t) : (await pair(t)).a;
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
    } finally {
      vi.useRealTimers();
    }
  },
);

async function pair(t: Harness) {
  const a = await seedDevice(t);
  const b = await seedDevice(t);
  await appleSignIn(a);
  await appleSignIn(b);
  await link(a);
  await link(b);
  for (const device of [a, b]) {
    const { scope } = await device.as.query(api.accounts.me, {});
    while (!(await device.as.mutation(api.journalClaims.resume, { scope })).complete) {}
  }
  return { a, b };
}

it("keeps distinct device users when both sign into the same Apple account, including repeat sign-in", async () => {
  const t = harness();
  const a = await seedDevice(t);
  const b = await seedDevice(t);
  for (const device of [a, b, a]) {
    const result = await appleSignIn(device);
    expect(decodeJwt(result.tokens!.token).sub?.split("|")[0]).toBe(device.userId);
    expect((await device.as.query(api.devices.me, {}))?.deviceId).toBe(device.deviceId);
  }
  expect(await t.run((ctx) => ctx.db.query("authAccounts").collect())).toHaveLength(1);
});

it("requires a device session and a valid Apple token", async () => {
  const t = harness();
  await expect(
    t.action(api.auth.signIn, {
      provider: "apple-native",
      params: { identityToken: "token", nonce: "nonce" },
    }),
  ).rejects.toThrow("unauthenticated");
  const device = await seedDevice(t);
  vi.mocked(verifyAppleIdentityToken).mockRejectedValueOnce(new Error("wrong audience"));
  await expect(appleSignIn(device)).rejects.toThrow("wrong audience");
  await expect(link(device)).rejects.toThrow("sign_in_required");
});

it("rejects a forged Apple subject even with a valid device assertion", async () => {
  const t = harness();
  const device = await seedDevice(t);
  await appleSignIn(device);
  await expect(link(device, "someone-else")).rejects.toThrow("sign_in_required");
  expect((await device.as.query(api.accounts.me, {})).linked).toBe(false);
});

it("consumes Apple challenges and rejects replay, expiration and another device’s challenge", async () => {
  const t = harness();
  const a = await seedDevice(t);
  const b = await seedDevice(t);
  const { nonce } = await a.as.mutation(api.devices.createChallenge, {
    purpose: "apple",
  });
  const args = { provider: "apple" as const, sub: "apple-user", nonce };
  await expect(b.as.mutation(internal.nativeLogin.recordVerifiedIdentity, args)).rejects.toThrow("challenge_invalid");
  await a.as.mutation(internal.nativeLogin.recordVerifiedIdentity, args);
  await expect(a.as.mutation(internal.nativeLogin.recordVerifiedIdentity, args)).rejects.toThrow("challenge_invalid");
  await t.run((ctx) =>
    ctx.db.patch("devices", a.deviceId, {
      accountLinkProof: { provider: "apple", sub: "apple-user", expiresAt: 0 },
    }),
  );
  await expect(link(a)).rejects.toThrow("sign_in_required");
});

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
  await appleSignIn(a);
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

  await appleSignIn(a);
  const relinked = await link(a);
  expect(relinked).not.toBe(accountId);
  expect(await a.as.query(api.accounts.me, {})).toMatchObject({
    linked: true,
    accountId: relinked,
    scope: `account:${relinked}:2`,
  });
});

it("aggregates trust on linking while leaving rate limits per device", async () => {
  const t = harness();
  const a = await seedDevice(t);
  const b = await seedDevice(t);
  await t.run((ctx) => ctx.db.patch("devices", a.deviceId, { trustWeight: 0.9 }));
  await appleSignIn(a);
  await link(a);
  await appleSignIn(b);
  await link(b);
  expect(await t.run((ctx) => ctx.db.get("devices", b.deviceId))).toMatchObject({
    trustWeight: 0.9,
  });
  for (let i = 0; i < 10; i++) {
    await t.run((ctx) => limitDevice(ctx, "sync", a.deviceId));
  }
  await expect(t.run((ctx) => limitDevice(ctx, "sync", a.deviceId))).rejects.toThrow("rate_limited");
  await expect(t.run((ctx) => limitDevice(ctx, "sync", b.deviceId))).resolves.toBeNull();
});

it("reports whether the linked account has a profile so first sign-in can offer setup", async () => {
  const t = harness();
  const { a, b } = await pair(t);
  expect(await a.as.query(api.accounts.me, {})).toMatchObject({ linked: true, hasProfile: false });
  await a.as.action(api.profiles.create, { username: "first_reader", name: "Reader" });
  expect(await b.as.query(api.accounts.me, {})).toMatchObject({ linked: true, hasProfile: true });
  const guest = await seedDevice(t);
  expect(await guest.as.query(api.accounts.me, {})).toMatchObject({ linked: false, hasProfile: false });
});

it("reports the usable profile and whether sign-in still moves the journal, so social screens skip the wall", async () => {
  const t = harness();
  const device = await seedDevice(t);
  expect(await device.as.query(api.accounts.me, {})).toMatchObject({ profileId: null, claimComplete: true });
  await appleSignIn(device);
  await link(device);
  const { scope, ...linked } = await device.as.query(api.accounts.me, {});
  expect(linked).toMatchObject({ linked: true, profileId: null, claimComplete: false });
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

it("tells a phone retired by another device's deletion nothing about the deleted account", async () => {
  const t = harness();
  const { a, b } = await pair(t);
  await a.as.action(api.profiles.create, { username: "first_reader", name: "Reader" });
  await a.as.mutation(api.accounts.deleteAccount, {});
  expect(await b.as.query(api.accounts.me, {})).toEqual(unregistered);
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
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  try {
    vi.mocked(revokeAppleAuthorization).mockRejectedValue(new Error("Apple unavailable"));
    const t = harness();
    const { a } = await pair(t);
    await a.as.mutation(api.accounts.deleteAccount, { appleAuthorizationCode: "fresh-code" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(revokeAppleAuthorization).toHaveBeenCalledExactlyOnceWith("fresh-code", "apple-user");
    expect(await t.run((ctx) => ctx.db.query("accounts").collect())).toHaveLength(0);
    const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
    expect(jobs.find((job) => job.name === "accounts:revokeApple")?.state.kind).toBe("failed");
  } finally {
    logged.mockRestore();
    vi.useRealTimers();
  }
});

it("asks Apple to revoke nothing without a fresh code or for a Google account", async () => {
  vi.useFakeTimers();
  try {
    const t = harness();
    const { a } = await pair(t);
    await a.as.mutation(api.accounts.deleteAccount, {});
    const google = await seedDevice(t);
    await googleSignIn(google);
    await link(google, "google-user", "google");
    const { scope } = await google.as.query(api.accounts.me, {});
    while (!(await google.as.mutation(api.journalClaims.resume, { scope })).complete) {}
    await google.as.mutation(api.accounts.deleteAccount, { appleAuthorizationCode: "fresh-code" });
    await t.finishAllScheduledFunctions(vi.runAllTimers);

    expect(revokeAppleAuthorization).not.toHaveBeenCalled();
    expect(await t.run((ctx) => ctx.db.query("accounts").collect())).toHaveLength(0);
  } finally {
    vi.useRealTimers();
  }
});

it("keeps interrupted claims linked until they can finish without stranding parents", async () => {
  const t = harness();
  const device = await seedDevice(t);
  await appleSignIn(device);
  await link(device);
  await expect(device.as.mutation(api.accounts.unlink, {})).rejects.toThrow("claim_required");
  await expect(device.as.mutation(api.accounts.deleteAccount, {})).rejects.toThrow("claim_required");
  expect((await device.as.query(api.accounts.me, {})).linked).toBe(true);
});

it("checks every claim on deletion and forgets a device’s claim once it unlinks", async () => {
  const t = harness();
  const { a, b } = await pair(t);
  const accountId = (await a.as.query(api.accounts.me, {})).accountId!;
  await t.run(async (ctx) => {
    for (let i = 0; i < 25; i++) {
      const deviceId = await ctx.db.insert("devices", {
        firstSeenAt: 1,
        trustWeight: 0,
        banned: false,
        platform: "simulator",
        attestCounter: 0,
        scopeRevision: 0,
      });
      await ctx.db.insert("journalClaims", {
        deviceId,
        accountId,
        phase: "complete",
        completedAt: 1,
      });
    }
  });
  await b.as.mutation(api.accounts.unlink, {});
  await appleSignIn(b);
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
    const venueId = await ctx.db.insert("museums", {
      key: "v",
      name: "Museum",
      lat: 0,
      lng: 0,
      seedSource: "manual",
      region: "US",
      optOut: false,
      contributionRevision: 0,
    });
    const stored = await fileStorage.store(ctx, new Blob([new Uint8Array([0xff, 0xd8, 0xff])]));
    await ctx.db.insert("journalSyncState", { owner, version: 70 });
    for (let i = 0; i < 5; i++) {
      await ctx.db.insert("visits", {
        visibility: "public" as const,
        owner,
        localId: crypto.randomUUID(),
        venueId,
        venueName: "Museum",
        visitedOn: "2026-09-01",
        timeZone: "UTC",
        updatedAt: 1,
        updatedBy: a.deviceId,
        changeVersion: i + 1,
      });
    }
    for (let i = 0; i < 60; i++) {
      await ctx.db.insert("collections", {
        owner,
        localId: crypto.randomUUID(),
        snapshot: { title: "Work", artist: "" },
        savedAt: 1,
        updatedAt: 1,
        updatedBy: a.deviceId,
        changeVersion: i + 6,
        ...(i === 0 ? { cropStorageId: stored } : {}),
      });
    }
  });
  await a.as.mutation(api.accounts.deleteAccount, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const jobs = await t.run((ctx) => ctx.db.system.query("_scheduled_functions").collect());
  expect(new Set(jobs.map((job) => job.name))).toEqual(
    new Set([
      "accounts:purgeJournal",
      "accounts:purgeRetiredDevice",
      "accounts:advancePurge",
      "files:discard",
      "files:deleteRemote",
    ]),
  );
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("collections")
        .withIndex("by_owner_localId", (q) => q.eq("owner", owner))
        .collect(),
    ),
  ).toEqual([]);
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("visits")
        .withIndex("by_owner_localId", (q) => q.eq("owner", owner))
        .collect(),
    ),
  ).toEqual([]);
  expect(await t.run((ctx) => ctx.db.query("journalSyncState").collect())).toEqual([]);
  expect(
    await t.run((ctx) =>
      ctx.db
        .query("files")
        .collect()
        .then((files) => files.filter((file) => file.state === "ready")),
    ),
  ).toEqual([]);
  vi.useRealTimers();
});

it("restarts a purge that stopped from its recorded phase once it has stalled for an hour, and reports the stall", async () => {
  vi.useFakeTimers();
  vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
  const envelopes: string[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn<typeof fetch>(async (_input, init) => {
      envelopes.push(String(init?.body));
      return new Response("{}", { status: 200 });
    }),
  );
  try {
    const t = harness();
    const guest = await seedDevice(t);
    const owner = { kind: "device" as const, deviceId: guest.deviceId };
    await t.run(async (ctx) => {
      const venueId = await seedMuseum(ctx);
      await seedJournalVisit(ctx, guest.deviceId, venueId);
    });
    await guest.as.mutation(api.accounts.deleteAccount, {});
    vi.runOnlyPendingTimers();
    await t.finishInProgressScheduledFunctions();
    // The chain stops as it would after a batch throws.
    await t.run(async (ctx) => {
      for (const job of await ctx.db.system.query("_scheduled_functions").collect()) {
        if (job.state.kind === "pending") await ctx.scheduler.cancel(job._id);
      }
    });
    const jobs = () => t.run((ctx) => ctx.db.query("purgeJobs").collect());
    expect(await jobs()).toMatchObject([{ progress: { kind: "device", deviceId: guest.deviceId, phase: "sessions" } }]);

    await t.action(internal.accounts.resumePurges, {});
    expect(envelopes).toEqual([]);

    vi.setSystemTime(Date.now() + 60 * 60_000 + 1);
    await t.action(internal.accounts.resumePurges, {});
    await t.finishAllScheduledFunctions(vi.runAllTimers);
    expect(await jobs()).toEqual([]);
    expect(
      await t.run((ctx) =>
        ctx.db
          .query("visits")
          .withIndex("by_owner_localId", (q) => q.eq("owner", owner))
          .collect(),
      ),
    ).toEqual([]);
    expect(envelopes).toHaveLength(1);
    expect(JSON.parse(envelopes[0].split("\n")[2]).tags).toMatchObject({ operation: "accounts.resume_purges" });
  } finally {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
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
    const save = {
      localId: crypto.randomUUID(),
      snapshot: { title: "Work", artist: "" },
      savedAt: 1,
      updatedAt: 1,
      changeVersion: 2,
    };
    const saveId = await ctx.db.insert("collections", {
      ...save,
      owner,
      updatedBy: guest.deviceId,
      cropStorageId: crop,
    });
    const otherSaveId = await ctx.db.insert("collections", {
      ...save,
      owner: { kind: "device", deviceId: other.deviceId },
      updatedBy: other.deviceId,
    });
    const album = { kind: "full" as const, capturedAt: 1, updatedAt: 1, changeVersion: 3 };
    await ctx.db.insert("artworkPhotos", {
      ...album,
      owner,
      localId: crypto.randomUUID(),
      savedLocalId: save.localId,
      saveId,
      storageId: photo,
    });
    // A claim moves only live album rows; a deleted one stays with the device even when its save moved on.
    await ctx.db.insert("artworkPhotos", {
      ...album,
      owner,
      localId: crypto.randomUUID(),
      savedLocalId: save.localId,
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
    expect(
      await t.run((ctx) =>
        ctx.db
          .query(table)
          .withIndex("by_owner_localId", (q) => q.eq("owner", owner))
          .collect(),
      ),
    ).toEqual([]);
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
  vi.useRealTimers();
});
