import { render, screen } from "@testing-library/react-native";
import { Text } from "react-native";

import type { MigrationState } from "@/db/use-database-migrations";
import { reportError } from "@/lib/observability";

import { DatabaseGate } from "./database-gate";

let mockState: MigrationState = { status: "migrating" };

jest.mock("@/db/use-database-migrations", () => ({
  useDatabaseMigrations: () => mockState,
}));
jest.mock("@/lib/observability", () => ({
  reportError: jest.fn(),
  addBreadcrumb: jest.fn(),
}));

function renderGate() {
  return render(
    <DatabaseGate>
      <Text>App ready</Text>
    </DatabaseGate>,
  );
}

it("holds the app until migrations finish", async () => {
  mockState = { status: "migrating" };
  await renderGate();
  expect(screen.queryByText("App ready")).toBeNull();
  expect(screen.getByRole("progressbar", { name: "Opening your collection" })).toBeOnTheScreen();
  expect(screen.queryByText("Opening your collection…")).toBeNull();
});

it("renders the app once the store is migrated", async () => {
  mockState = { status: "ready" };
  await renderGate();
  expect(screen.getByText("App ready")).toBeTruthy();
});

it("explains a migration failure instead of rendering the app", async () => {
  const error = new Error("disk I/O error");
  mockState = {
    status: "failed",
    error,
    diagnostics: { step: "migrate", applied_migrations: 12, bundled_migrations: 14 },
  };
  await renderGate();
  expect(screen.getByText("Could not open the local database")).toBeTruthy();
  expect(screen.getByText("disk I/O error")).toBeTruthy();
  expect(screen.queryByText("App ready")).toBeNull();
  expect(reportError).toHaveBeenCalledWith(error, "database.initialize", {
    data: { step: "migrate", applied_migrations: 12, bundled_migrations: 14 },
  });
});
