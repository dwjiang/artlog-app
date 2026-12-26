const actual = jest.requireActual<typeof import("@/lib/files/photos")>("@/lib/files/photos");

// Paths read as they were stored, and a scan always has its preview.
module.exports = {
  ...actual,
  captureFileUri: (path: string) => `file:///documents/${path}`,
  scanDisplayPath: actual.scanPreviewPath,
};
