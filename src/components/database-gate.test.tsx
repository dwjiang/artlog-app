import { render, screen } from "@testing-library/react-native";
import { Text } from "react-native";

import { DatabaseGate } from "./database-gate";

jest.mock("@/db/use-database-migrations", () => ({
  useDatabaseMigrations: () => ({ status: "migrating" }),
}));
jest.mock("@/lib/observability", () => ({
  reportError: jest.fn(),
  addBreadcrumb: jest.fn(),
}));

it("holds the app until migrations finish", async () => {
  await render(
    <DatabaseGate>
      <Text>App ready</Text>
    </DatabaseGate>,
  );
  expect(screen.queryByText("App ready")).toBeNull();
  expect(screen.getByRole("progressbar", { name: "Opening your collection" })).toBeOnTheScreen();
  expect(screen.queryByText("Opening your collection…")).toBeNull();
});
