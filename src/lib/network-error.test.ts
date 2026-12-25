import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { ConvexError } from "convex/values";

import { OfflineError, isBackendError, isNetworkError, isTransientError } from "./network-error";

it.each([
  "Unable to upload a file: The Internet connection appears to be offline.",
  "Unable to download a file: Network request timed out",
])("recognizes the native transfer transport failure %s", (message) => {
  const error = new Error(message);
  expect(isNetworkError(error)).toBe(true);
  expect(isTransientError(error)).toBe(true);
});

it.each(["Photo upload failed with HTTP 429", "Unable to download a file: response has status 429"])(
  "retries a rate-limited transfer without classifying it as offline: %s",
  (message) => {
    const error = new Error(message);
    expect(isNetworkError(error)).toBe(false);
    expect(isTransientError(error)).toBe(true);
  },
);

it.each([
  new Error("Photo upload failed with HTTP 404"),
  new Error("Photo upload failed with HTTP 413"),
  new Error("Unable to download a file: response has status 404"),
  new Error("Unable to upload a file: File does not exist"),
  new Error("Unable to download a file: response has status 503"),
  new Error("Unable to download a file: No space left on device"),
  new Error("Unable to download a file: Cannot write file"),
  new Error("Destination already exists"),
  new ConvexError({ code: "invalid_photo", message: "Network request failed" }),
  new ConvexError("Photo upload failed with HTTP 429"),
])("keeps item and server validation failures distinct from offline transport", (error) => {
  expect(isNetworkError(error)).toBe(false);
  expect(isTransientError(error)).toBe(false);
});

it.each([
  "fetch failed: The Internet connection appears to be offline.",
  "fetch failed: The request timed out.",
  "fetch failed: The network connection was lost.",
  "fetch failed: Could not connect to the server.",
  "The network connection was lost.",
  "Network request timed out",
])("recognizes an expo/fetch or response body transport failure: %s", (message) => {
  expect(isNetworkError(new Error(message))).toBe(true);
});

describe("on a phone in any language", () => {
  // What iOS gave the app on simulators set to German, Japanese and English.
  it.each([
    [
      "server not reachable",
      ["Verbindung zum Server konnte nicht hergestellt werden.", "サーバに接続できませんでした。"],
    ],
    ["connection cut", ["Die Netzwerkverbindung wurde unterbrochen.", "ネットワーク接続が切れました。"]],
    ["request timed out", ["Zeitüberschreitung bei der Anforderung.", "リクエストがタイムアウトになりました。"]],
    [
      "host not found",
      [
        "Es wurde kein Server mit dem angegebenen Hostnamen gefunden.",
        "指定されたホスト名のサーバが見つかりませんでした。",
      ],
    ],
    [
      "secure connection failed",
      [
        "Aufgrund eines TLS-Fehlers ist die sichere Verbindung fehlgeschlagen.",
        "TLSエラーが起きたため、セキュリティ保護された接続を確立できませんでした。",
        "A TLS error caused the secure connection to fail.",
      ],
    ],
  ])("recognizes a transfer that lost its connection: %s", (_failure, reasons) => {
    for (const context of ["fetch failed", "Unable to upload a file", "Unable to download a file"]) {
      for (const reason of reasons) {
        const error = new Error(`${context}: ${reason}`);
        expect([error.message, isNetworkError(error), isTransientError(error)]).toEqual([error.message, true, true]);
      }
    }
  });

  // These follow an answer, a cancellation or a missing file. A text missing here would be retried forever.
  it("tells the transfer libraries' own failures from a lost connection", () => {
    const source = (name: string, file: string) =>
      readFileSync(join(dirname(require.resolve(`${name}/package.json`)), file), "utf8");
    const texts = (code: string, pattern: RegExp) => [...code.matchAll(pattern)].map(([, text]) => text);
    const download = texts(
      source("expo-file-system", "ios/FileSystemDownload.swift"),
      /UnableToDownloadException\((?:.* \?\? )?"([^"\\]+)/g,
    );
    const upload = texts(
      source("expo-file-system", "ios/FileSystemUploadTask.swift"),
      /UnableToUploadException\("([^"\\]+)/g,
    );
    const fetch = [
      ...texts(source("expo", "ios/Expo/Fetch/FetchExceptions.swift"), /String \{\s*"([^"]+)/g),
      ...texts(source("expo", "src/winter/fetch/fetch.ts"), /new FetchError\('([^']+)/g),
    ];
    expect([download, upload, fetch].map((found) => found.length > 0)).toEqual([true, true, true]);
    const messages = [
      ...download.map((text) => `Unable to download a file: ${text}`),
      ...upload.map((text) => `Unable to upload a file: ${text}`),
      ...fetch.map((text) => `fetch failed: ${text}`),
    ];
    expect(messages.filter((message) => isNetworkError(new Error(message)))).toEqual([]);
  });
});

it.each([
  "fetch failed: Fetch request has been canceled",
  "fetch failed: The operation was aborted.",
  "fetch failed: Unknown error",
  "fetch failed: Redirect is not allowed when redirect mode is 'error'",
  "fetch failed: The resource could not be loaded because the App Transport Security policy requires the use of a secure connection.",
  "fetch failed: unsupported URL",
  "Narration download failed.",
])("keeps cancellations and request failures distinct from offline transport: %s", (message) => {
  expect(isNetworkError(new Error(message))).toBe(false);
});

describe("failures the backend reports itself", () => {
  it.each([
    ["a coded server error", new ConvexError({ code: "narration_provider_failed" })],
    [
      "an unexpected action error",
      new Error("[CONVEX A(narration:render)] [Request ID: 1a2b] Server Error\n  Called by client"),
    ],
    [
      "an unexpected mutation error",
      new Error("[CONVEX M(artworks:research)] [Request ID: 1a2b] Server Error\n  Called by client"),
    ],
  ])("include %s", (_name, error) => {
    expect(isBackendError(error)).toBe(true);
  });

  it.each([
    [
      "a dropped action connection",
      new Error("[CONVEX A(narration:render)] Connection lost while action was in flight\n  Called by client"),
    ],
    ["a download timeout", new Error("fetch failed: The request timed out.")],
    ["a failure on the phone", new Error("Narration transcript is invalid.")],
    ["a request skipped offline", new OfflineError()],
  ])("exclude %s", (_name, error) => {
    expect(isBackendError(error)).toBe(false);
  });
});
