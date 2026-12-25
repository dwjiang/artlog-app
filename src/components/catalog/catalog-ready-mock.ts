/** What `useCatalogReady` answers: load this file in place of the hook, and call `resetCatalog` before each test. */
export const mockCatalog: { offline: boolean; error?: Error; retry: jest.Mock } = { offline: false, retry: jest.fn() };

export function resetCatalog() {
  mockCatalog.offline = false;
  mockCatalog.error = undefined;
  mockCatalog.retry.mockClear();
}

export const useCatalogReady = () => ({ ...mockCatalog, ready: !mockCatalog.error, scope: "catalog" });
