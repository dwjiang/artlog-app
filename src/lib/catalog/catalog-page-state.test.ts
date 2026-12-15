import { catalogPageState } from "./catalog-page-state";

const online = { offline: false };
const offline = { offline: true };
const deviceFailed = { offline: false, error: new Error("device_banned") };
const readFailed = new Error("Server Error");

it("keeps a loaded artwork or an unavailable answer on screen through a dropped connection", () => {
  expect(catalogPageState({ data: { title: "Water Lilies" } }, offline)).toBe("loaded");
  expect(catalogPageState({ data: null }, offline)).toBe("unavailable");
});

it("says the phone is offline only while nothing has loaded, even when a check also failed", () => {
  expect(catalogPageState({ data: undefined }, offline)).toBe("offline");
  expect(catalogPageState({ data: undefined, error: readFailed }, { ...deviceFailed, offline: true })).toBe("offline");
});

it("offers the failure state when the device check or the read fails online", () => {
  expect(catalogPageState({ data: undefined }, deviceFailed)).toBe("error");
  expect(catalogPageState({ data: undefined, error: readFailed }, online)).toBe("error");
});

it("loads while the device registers and the read is pending", () => {
  expect(catalogPageState({ data: undefined }, online)).toBe("loading");
});
