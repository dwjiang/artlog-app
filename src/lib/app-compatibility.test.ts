import { getInfoAsync, readAsStringAsync, writeAsStringAsync } from "expo-file-system/legacy";

import model from "@/shared/model/model-version.json";

import { cachePolicy, fetchPolicy, readCachedPolicy } from "./app-compatibility";
import { installationStorage } from "./installation-storage";
import { reportError } from "./observability";

jest.mock("expo-file-system", () => ({ Paths: { document: { uri: "file:///documents" } } }));
jest.mock("expo-file-system/legacy", () => ({
  getInfoAsync: jest.fn(),
  readAsStringAsync: jest.fn(),
  writeAsStringAsync: jest.fn(),
}));
jest.mock("./installation-storage", () => ({
  getInstallationId: jest.fn(() => "installation-a"),
  installationStorage: { getItem: jest.fn(), setItem: jest.fn() },
}));
jest.mock("./observability", () => ({ reportError: jest.fn() }));

const policy = { minimum: "42", modelSupported: true };
const getItem = jest.mocked(installationStorage.getItem);
const setItem = jest.mocked(installationStorage.setItem);
const info = jest.mocked(getInfoAsync);
const read = jest.mocked(readAsStringAsync);
const write = jest.mocked(writeAsStringAsync);
const cacheUri = "file:///documents/app-compatibility.json";

beforeEach(() => {
  jest.clearAllMocks();
  getItem.mockResolvedValue(null);
  setItem.mockResolvedValue();
  info.mockResolvedValue({ exists: false, uri: cacheUri, isDirectory: false });
  read.mockResolvedValue("");
  write.mockResolvedValue();
});
afterEach(() => jest.restoreAllMocks());

it("fetches the current policy without authentication and passes cancellation to the transport", async () => {
  const transport = jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(JSON.stringify({ status: "success", value: policy, logLines: [] }), { status: 200 }),
    );
  const controller = new AbortController();
  expect(await fetchPolicy(controller.signal)).toEqual(policy);
  const [url, options] = transport.mock.calls[0];
  expect(url).toBe(`${process.env.EXPO_PUBLIC_CONVEX_URL}/api/query`);
  const request = JSON.parse(String(options?.body));
  expect(request.path).toBe("appCompatibility:check");
  expect(request.args).toContainEqual({ modelVersion: model.modelVersion });
  expect(options?.signal).toBe(controller.signal);
  expect(new Headers(options?.headers).has("Authorization")).toBe(false);
});

it("rejects an invalid response so it cannot overwrite a cached requirement", async () => {
  jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(
        JSON.stringify({ status: "success", value: { minimum: "latest", modelSupported: true }, logLines: [] }),
        { status: 200 },
      ),
    );
  await expect(fetchPolicy(new AbortController().signal)).rejects.toThrow("Invalid app compatibility response");
});

it.each([undefined, null, "guideStreaming"])("accepts a server whose switched-off list is %p", async (off) => {
  jest
    .spyOn(globalThis, "fetch")
    .mockResolvedValue(
      new Response(JSON.stringify({ status: "success", value: { ...policy, off }, logLines: [] }), { status: 200 }),
    );
  expect(await fetchPolicy(new AbortController().signal)).toEqual({ ...policy, off });
});

it("persists requirements, rollbacks and switched-off features for the next offline launch", async () => {
  for (const answer of [
    policy,
    { minimum: null, modelSupported: false },
    { minimum: null, modelSupported: true, off: ["guideStreaming"] },
    { minimum: null, modelSupported: true, off: [] },
  ]) {
    await cachePolicy(answer);
    expect(write).toHaveBeenLastCalledWith(cacheUri, expect.any(String));
    info.mockResolvedValue({ exists: true, uri: cacheUri, isDirectory: false, size: 1, modificationTime: 0 });
    read.mockResolvedValue(write.mock.calls.at(-1)![1]);
    expect(await readCachedPolicy()).toEqual(answer);
  }
});

it("has no saved answer before the first check or for a different deployment", async () => {
  expect(await readCachedPolicy()).toBeUndefined();
  getItem.mockResolvedValue(JSON.stringify({ deployment: "https://other.convex.cloud", minimum: "42" }));
  expect(await readCachedPolicy()).toBeUndefined();
});

it.each(["broken json", JSON.stringify({ deployment: process.env.EXPO_PUBLIC_CONVEX_URL, minimum: "latest" })])(
  "reports corrupt cache without crashing startup",
  async (cached) => {
    getItem.mockResolvedValue(cached);
    expect(await readCachedPolicy()).toBeUndefined();
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), "app-update.read-cache");
  },
);

it("reports storage failure without disrupting the compatibility decision", async () => {
  write.mockRejectedValue(new Error("storage unavailable"));
  await expect(cachePolicy(policy)).resolves.toBeUndefined();
  expect(reportError).toHaveBeenCalledWith(expect.any(Error), "app-update.write-cache");
});

it("ignores a prior installation's file and does not use an older Keychain value", async () => {
  info.mockResolvedValue({ exists: true, uri: cacheUri, isDirectory: false, size: 1, modificationTime: 0 });
  read.mockResolvedValue(
    JSON.stringify({ installation: "installation-b", deployment: process.env.EXPO_PUBLIC_CONVEX_URL, minimum: "42" }),
  );
  expect(await readCachedPolicy()).toBeUndefined();
  expect(getItem).not.toHaveBeenCalled();
});

it("still reads the old cache when no file has been written yet", async () => {
  getItem.mockResolvedValue(JSON.stringify({ deployment: process.env.EXPO_PUBLIC_CONVEX_URL, minimum: "42" }));
  const saved = await readCachedPolicy();
  expect(saved).toEqual(policy);
  expect(saved?.off).toBeUndefined();
});

it("does not carry a retired model block over to a replacement model or lose the build minimum", async () => {
  info.mockResolvedValue({ exists: true, uri: cacheUri, isDirectory: false, size: 1, modificationTime: 0 });
  await cachePolicy({ minimum: "42", modelSupported: false });
  const cached = JSON.parse(write.mock.calls.at(-1)![1]);
  read.mockResolvedValue(JSON.stringify({ ...cached, modelVersion: "other-model" }));
  expect(await readCachedPolicy()).toEqual(policy);
});
