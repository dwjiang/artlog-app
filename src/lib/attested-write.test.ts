import { ConvexError } from "convex/values";

import { canAttest, signPayload } from "./attested-write";

const mockGetItem = jest.fn();
const mockSetItem = jest.fn();
const mockMutation = jest.fn();
const mockAction = jest.fn();
const mockGenerateKey = jest.fn();
const mockAttestKey = jest.fn();
const mockAssertion = jest.fn();
const mockGetAppAttest = jest.fn();

jest.mock("@/lib/installation-storage", () => ({
  installationStorage: {
    getItem: (...args: unknown[]) => mockGetItem(...args),
    setItem: (...args: unknown[]) => mockSetItem(...args),
  },
}));
jest.mock("@/lib/device-credentials", () => ({ getDeviceAuthSecret: async () => "device-secret" }));
jest.mock("@/lib/convex-client", () => ({
  convex: {
    mutation: (...args: unknown[]) => mockMutation(...args),
    action: (...args: unknown[]) => mockAction(...args),
  },
}));
jest.mock("@/lib/app-attest", () => ({
  APP_ATTEST_KEY_ID: "appAttestKeyId",
  getAppAttest: () => mockGetAppAttest(),
}));
jest.mock("../../convex/_generated/api", () => ({
  api: { devices: { createChallenge: "challenge", attestDevice: "attest" } },
}));
jest.mock("expo-device", () => ({
  get isDevice() {
    return mockIsDevice;
  },
}));
let mockIsDevice = true;

beforeEach(() => {
  jest.resetAllMocks();
  mockIsDevice = true;
  mockGetItem.mockResolvedValue("saved-key");
  mockMutation.mockResolvedValue({ nonce: "server-nonce" });
  mockAssertion.mockResolvedValue("base64-assertion");
  mockGetAppAttest.mockReturnValue({
    generateKey: mockGenerateKey,
    attestKey: mockAttestKey,
    generateAssertion: mockAssertion,
  });
});

it("signs the stored key with the exact nonce.payloadJson contract", async () => {
  expect(await signPayload({ z: 2, a: { c: 1 } })).toEqual({
    nonce: "server-nonce",
    assertionBase64: "base64-assertion",
    payloadJson: '{"a":{"c":1},"z":2}',
  });
  expect(mockGetItem).toHaveBeenCalledWith("appAttestKeyId");
  expect(mockMutation).toHaveBeenCalledWith("challenge", { purpose: "assert" });
  expect(mockAssertion).toHaveBeenCalledWith("saved-key", 'server-nonce.{"a":{"c":1},"z":2}');
});

it("returns null only for unsupported physical devices without requesting a challenge", async () => {
  mockGetAppAttest.mockReturnValue(null);
  expect(canAttest()).toBe(false);
  expect(await signPayload({ a: 1 })).toBeNull();
  expect(mockGetItem).not.toHaveBeenCalled();
  expect(mockMutation).not.toHaveBeenCalled();
});

it("sends a challenge with an empty assertion from a simulator, where attestation is unsupported", async () => {
  mockGetAppAttest.mockReturnValue(null);
  mockIsDevice = false;
  expect(canAttest()).toBe(true);
  expect(await signPayload({ a: 1 })).toEqual({
    nonce: "server-nonce",
    assertionBase64: "",
    payloadJson: '{"a":1}',
  });
  expect(mockGetItem).not.toHaveBeenCalled();
  expect(mockMutation).toHaveBeenCalledWith("challenge", { purpose: "assert" });
});

it("requires a saved key before requesting a challenge", async () => {
  mockGetItem.mockResolvedValue(null);
  const failure = signPayload({});
  await expect(failure).rejects.toBeInstanceOf(ConvexError);
  await expect(failure).rejects.toMatchObject({ data: { code: "device_not_attested" } });
  expect(mockMutation).not.toHaveBeenCalled();
});

it.each(["keychain", "challenge", "assertion"])(
  "propagates %s errors instead of returning an unsigned fallback",
  async (stage) => {
    const call = stage === "keychain" ? mockGetItem : stage === "challenge" ? mockMutation : mockAssertion;
    call.mockRejectedValueOnce(new Error("unavailable"));
    await expect(signPayload({})).rejects.toThrow("unavailable");
    expect(mockAssertion).toHaveBeenCalledTimes(stage === "assertion" ? 1 : 0);
  },
);

describe("when the phone no longer holds the saved key", () => {
  let savedKey: string;
  let heldKeys: Set<string>;

  beforeEach(() => {
    savedKey = "lost-key";
    heldKeys = new Set();
    mockGetItem.mockImplementation(async () => savedKey);
    mockSetItem.mockImplementation(async (_key: string, value: string) => {
      savedKey = value;
    });
    mockMutation.mockImplementation(async (_ref: string, { purpose }: { purpose: string }) => ({
      nonce: `${purpose}-nonce`,
    }));
    let made = 0;
    mockGenerateKey.mockImplementation(async () => `fresh-key-${++made}`);
    mockAttestKey.mockResolvedValue("attestation");
    mockAction.mockImplementation(async (_ref: string, { keyId }: { keyId: string }) => {
      heldKeys.add(keyId);
    });
    mockAssertion.mockImplementation(async (keyId: string) => {
      if (heldKeys.has(keyId)) return `signed-by-${keyId}`;
      throw Object.assign(new Error("Invalid key provided"), { code: "ERR_APP_INTEGRITY_INVALID_KEY" });
    });
  });

  it("attests a new key with the device secret and signs with it", async () => {
    expect(await signPayload({ a: 1 })).toEqual({
      nonce: "assert-nonce",
      assertionBase64: "signed-by-fresh-key-1",
      payloadJson: '{"a":1}',
    });
    expect(mockAttestKey).toHaveBeenCalledWith("fresh-key-1", "attest-nonce");
    expect(mockAction).toHaveBeenCalledWith("attest", {
      keyId: "fresh-key-1",
      attestationBase64: "attestation",
      nonce: "attest-nonce",
      deviceSecret: "device-secret",
    });
    expect(savedKey).toBe("fresh-key-1");

    await signPayload({ a: 2 });
    expect(mockGenerateKey).toHaveBeenCalledTimes(1);
  });

  it("makes one new key for writes signed at the same time", async () => {
    const signed = await Promise.all([signPayload({ a: 1 }), signPayload({ a: 2 })]);
    expect(signed.map((write) => write?.assertionBase64)).toEqual(["signed-by-fresh-key-1", "signed-by-fresh-key-1"]);
    expect(mockGenerateKey).toHaveBeenCalledTimes(1);
  });

  it("reports a failed replacement and starts over on the next write", async () => {
    mockAction.mockRejectedValueOnce(new Error("offline"));
    await expect(signPayload({ a: 1 })).rejects.toThrow("offline");
    expect(savedKey).toBe("lost-key");
    expect((await signPayload({ a: 1 }))?.assertionBase64).toBe("signed-by-fresh-key-2");
  });

  it("gives up when the phone refuses the new key too", async () => {
    mockAction.mockResolvedValue(undefined);
    await expect(signPayload({})).rejects.toMatchObject({ code: "ERR_APP_INTEGRITY_INVALID_KEY" });
    expect(mockGenerateKey).toHaveBeenCalledTimes(1);
  });
});

it("keeps the saved key when signing fails for another reason", async () => {
  mockAssertion.mockRejectedValue(Object.assign(new Error("down"), { code: "ERR_APP_INTEGRITY_SYSTEM_FAILURE" }));
  await expect(signPayload({})).rejects.toThrow("down");
  expect(mockGenerateKey).not.toHaveBeenCalled();
});

it("signs a pre-serialized payload verbatim", async () => {
  expect((await signPayload('{"operation":"rejectMatch","scanId":"s"}'))?.payloadJson).toBe(
    '{"operation":"rejectMatch","scanId":"s"}',
  );
  expect(mockAssertion).toHaveBeenCalledWith("saved-key", 'server-nonce.{"operation":"rejectMatch","scanId":"s"}');
});

it("rejects non-JSON payloads before contacting the server", async () => {
  await expect(signPayload({ value: BigInt(1) })).rejects.toThrow(TypeError);
  expect(mockMutation).not.toHaveBeenCalled();
});
