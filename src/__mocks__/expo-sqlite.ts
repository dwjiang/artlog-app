// expo-sqlite needs the native runtime. Jest gets a stub so modules that open the database can load;
// tests that query call `jest.mock("@/db/client")`, which swaps in src/db/__mocks__/client.ts.
function unavailable(): never {
  throw new Error('expo-sqlite is unavailable under Jest; call jest.mock("@/db/client")');
}

export function openDatabaseSync(databaseName: string) {
  return {
    databasePath: databaseName,
    prepareSync: unavailable,
    getFirstSync: unavailable,
    execSync() {},
    runSync: unavailable,
  };
}

export const changeListeners = new Set<(event: { tableName: string }) => void>();

export function addDatabaseChangeListener(listener: (event: { tableName: string }) => void) {
  changeListeners.add(listener);
  return { remove: () => changeListeners.delete(listener) };
}

/** The in-memory database announces no writes; call this inside `act` after one that a live query should see. */
export function announceChange(tableName: string) {
  for (const listener of changeListeners) listener({ tableName });
}
