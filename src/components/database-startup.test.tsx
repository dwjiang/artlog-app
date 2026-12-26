import { act, render, screen } from "@testing-library/react-native";
import { sql } from "drizzle-orm";
import { Text } from "react-native";

import { db } from "@/db/client";
import { bundledMigrationCount } from "@/db/migrate-database";
import { setSetting } from "@/db/repos/settings";
import { savedWorks } from "@/db/schema";
import { createTestDatabase } from "@/db/test-db";
import { eraseLocalData } from "@/lib/account/erase-local-data";
import { getLocalOwner } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";

import { DatabaseGate } from "./database-gate";

let mockDb: ReturnType<typeof createTestDatabase>;
let mockInstallationId: string;
let mockPendingErase: boolean;

jest.mock("@/db/client", () => ({
  get db() {
    return mockDb;
  },
}));
jest.mock("@/lib/installation-storage", () => ({
  getInstallationId: () => mockInstallationId,
  startNewInstallation: () => (mockInstallationId = "fresh"),
}));
jest.mock("@/lib/device-identity", () => ({ forgetDeviceIdentity: jest.fn() }));
jest.mock("@/lib/image-cache", () => ({ clearImageCaches: jest.fn() }));
jest.mock("expo-file-system", () => ({
  Paths: { document: "documents" },
  Directory: class {
    exists = false;
  },
  File: class {
    get exists() {
      return mockPendingErase;
    }
    writeSync() {
      mockPendingErase = true;
    }
    delete() {
      mockPendingErase = false;
    }
  },
}));
jest.mock("@/lib/observability", () => ({
  reportError: jest.fn(),
  addBreadcrumb: jest.fn(),
}));

function Collection() {
  const work = db.select().from(savedWorks).get();
  return <Text>Photo timestamp: {work?.photoUpdatedAt}</Text>;
}

function App() {
  return (
    <DatabaseGate>
      <Collection />
    </DatabaseGate>
  );
}

beforeEach(() => {
  jest.clearAllMocks();
  mockInstallationId = "test-installation";
  mockPendingErase = false;
  mockDb = createTestDatabase();
  db.run(sql`INSERT INTO savedWorks (owner, localId, savedAt, title, artist)
    VALUES ('device:test-installation', 'work', 1, 'Test painting', 'Test artist')`);
});

afterEach(() => {
  jest.restoreAllMocks();
  mockDb.$client.close();
});

it("finishes a failed account erase offline before reopening the journal, then preserves fresh saves", async () => {
  await setSetting("activeJournalOwner", "account:old");
  db.run(sql`UPDATE savedWorks SET owner = 'account:old'`);
  const app = await render(<App />);
  expect(getLocalOwner()).toBe("account:old");
  db.run(sql`CREATE TRIGGER fail_wipe BEFORE DELETE ON savedWorks BEGIN SELECT RAISE(ABORT, 'locked'); END`);
  await act(async () => {
    await expect(eraseLocalData()).rejects.toThrow("locked");
  });
  expect(screen.queryByText(/Photo timestamp:/)).toBeNull();
  await app.unmount();

  const blocked = await render(<App />);
  expect(screen.getByText("Could not finish erasing data")).toBeOnTheScreen();
  expect(screen.queryByText(/Photo timestamp:/)).toBeNull();
  await blocked.unmount();

  db.run(sql`DROP TRIGGER fail_wipe`);
  const recovered = await render(<App />);
  expect(screen.getByText(/Photo timestamp:/)).toBeOnTheScreen();
  expect(getLocalOwner()).toBe("device:fresh");
  expect(db.select().from(savedWorks).all()).toEqual([]);
  db.insert(savedWorks)
    .values({ owner: getLocalOwner(), localId: "fresh", savedAt: 2, title: "New work", artist: "Artist" })
    .run();
  await recovered.unmount();

  await render(<App />);
  expect(screen.getByText("Photo timestamp: 0")).toBeOnTheScreen();
  expect(db.select().from(savedWorks).get()?.title).toBe("New work");
});

it("keeps consumers behind the gate after a failed launch and recovers on relaunch without losing the collection", async () => {
  const error = new Error("disk I/O error");
  jest.spyOn(db, "select").mockImplementationOnce(() => {
    throw error;
  });
  const view = await render(<App />);

  expect(screen.getByText("Could not open the local database")).toBeOnTheScreen();
  expect(screen.getByText("disk I/O error")).toBeOnTheScreen();
  expect(screen.queryByText(/Photo timestamp:/)).toBeNull();
  expect(reportError).toHaveBeenCalledWith(error, "database.initialize", {
    data: {
      step: "owner_setting",
      applied_migrations: bundledMigrationCount,
      bundled_migrations: bundledMigrationCount,
    },
  });
  expect(db.get(sql`SELECT title FROM savedWorks`)).toEqual({ title: "Test painting" });

  const ledger = db.all(sql`SELECT * FROM __drizzle_migrations`);
  await view.unmount();
  await render(<App />);

  expect(screen.getByText("Photo timestamp: 0")).toBeOnTheScreen();
  expect(db.get(sql`SELECT title FROM savedWorks`)).toEqual({ title: "Test painting" });
  expect(db.all(sql`SELECT * FROM __drizzle_migrations`)).toEqual(ledger);
  expect(reportError).toHaveBeenCalledTimes(1);
});

it("reports a migration that fails as the migrate step", async () => {
  db.run(sql`DELETE FROM __drizzle_migrations`);
  await render(<App />);
  expect(screen.getByText("Could not open the local database")).toBeOnTheScreen();
  expect(reportError).toHaveBeenCalledWith(expect.any(Error), "database.initialize", {
    data: { step: "migrate", applied_migrations: 0, bundled_migrations: bundledMigrationCount },
  });
});
