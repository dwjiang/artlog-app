import { sqliteOpenFailureStorage } from "./sqlite-open-failure-storage";

it("preserves collection sync's synchronous inspection exception", () => {
  const inspectionFailure = new Error("inspection failed");
  const error = Object.defineProperty(new Error("sync failed"), "code", {
    get: () => {
      throw inspectionFailure;
    },
  });
  expect(() => sqliteOpenFailureStorage(error)).toThrow(inspectionFailure);
});
