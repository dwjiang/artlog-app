import { getRandomBytesAsync } from "expo-crypto";

import { installationStorage } from "@/lib/installation-storage";

import { getDeviceAuthSecret } from "./device-credentials";

jest.mock("expo-crypto", () => ({ getRandomBytesAsync: jest.fn() }));
jest.mock("@/lib/installation-storage", () => ({
  installationStorage: { getItem: jest.fn(), setItem: jest.fn() },
}));

const randomBytes = jest.mocked(getRandomBytesAsync);
const getItem = jest.mocked(installationStorage.getItem);
const setItem = jest.mocked(installationStorage.setItem);

beforeEach(() => jest.resetAllMocks());

it("persists a 256-bit credential on this device before returning it for sign-in", async () => {
  getItem.mockResolvedValue(null);
  randomBytes.mockResolvedValue(new Uint8Array(32).fill(0xa1));
  let finishWrite!: () => void;
  setItem.mockImplementation(
    () =>
      new Promise<void>((resolve) => {
        finishWrite = resolve;
      }),
  );
  let returned = false;
  const pending = getDeviceAuthSecret().then((secret) => {
    returned = true;
    return secret;
  });
  await Promise.resolve();
  await Promise.resolve();

  expect(randomBytes).toHaveBeenCalledWith(32);
  expect(setItem).toHaveBeenCalledWith("deviceAuthSecret", "a1".repeat(32));
  expect(returned).toBe(false);
  finishWrite();
  await expect(pending).resolves.toBe("a1".repeat(32));
});

it("propagates a keychain read failure without replacing the identity", async () => {
  getItem.mockRejectedValue(new Error("keychain unavailable"));
  await expect(getDeviceAuthSecret()).rejects.toThrow("keychain unavailable");
  expect(randomBytes).not.toHaveBeenCalled();
  expect(setItem).not.toHaveBeenCalled();
});
