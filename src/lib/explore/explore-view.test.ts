import { exploreView } from "./explore-view";

const read = (error?: Error) => ({ error, refresh: jest.fn() });

it("shows loaded data offline, and the offline state only while nothing has loaded", () => {
  expect(exploreView("catalog", [read()], { offline: true })).toMatchObject({ status: "ready", data: "catalog" });
  expect(exploreView(undefined, [read(new Error("failed"))], { offline: true }).status).toBe("offline");
});

it("lets a failed read outrank loaded data and an empty region list", () => {
  const view = exploreView("catalog", [read(), read(new Error("failed"))], { offline: false, empty: true });
  expect(view).toEqual({ status: "error", retry: expect.any(Function) });
});

it("tells an empty region list from one still loading", () => {
  expect(exploreView(undefined, [read()], { offline: false, empty: true }).status).toBe("empty");
  expect(exploreView(undefined, [read()], { offline: false }).status).toBe("loading");
});

it("retries every failed read at once, leaving the rest subscribed", () => {
  const reads = [read(new Error("regions")), read(), read(new Error("catalog"))];
  exploreView(undefined, reads, { offline: false }).retry();
  expect(reads.map(({ refresh }) => refresh.mock.calls.length)).toEqual([1, 0, 1]);
});
