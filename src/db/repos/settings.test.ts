import * as repo from "./settings";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));

it("writes a compared setting only while it still holds the value the caller read", async () => {
  expect(await repo.compareAndSetSetting("avatar", undefined, "klee")).toBe("klee");
  expect(await repo.compareAndSetSetting("avatar", undefined, "vermeer")).toBe("klee");
  expect(await repo.compareAndSetSetting("avatar", "retired", "vermeer")).toBe("klee");
  expect(await repo.compareAndSetSetting("avatar", "klee", "vermeer")).toBe("vermeer");
  expect(await repo.getSetting("avatar")).toBe("vermeer");
});
