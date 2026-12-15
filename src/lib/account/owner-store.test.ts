import {
  anonymousOwner,
  captureOwner,
  getLocalOwner,
  initializeOwner,
  invalidateOwnerIdentity,
  subscribeOwnerSwitch,
  switchOwner,
} from "./owner-store";

const switched = jest.fn();
let unsubscribe: () => void;

beforeEach(() => {
  initializeOwner("test-installation");
  switchOwner(anonymousOwner(), "scope-a");
  switched.mockClear();
  unsubscribe = subscribeOwnerSwitch(switched);
});

afterEach(() => unsubscribe());

it("invalidates pending account work on an auth pause without announcing a switch of owner", () => {
  const pending = captureOwner();
  invalidateOwnerIdentity();
  expect(pending.isOwnerCurrent()).toBe(false);
  expect(pending.isCurrent()).toBe(false);
  expect(captureOwner().scope).toBeUndefined();
  expect(getLocalOwner()).toBe("device:test-installation");
  expect(switched).not.toHaveBeenCalled();
});

it("announces a switch only when the owner changes, not when the scope does", () => {
  switchOwner(anonymousOwner(), "scope-b");
  switchOwner(anonymousOwner());
  expect(switched).not.toHaveBeenCalled();
  switchOwner("account:a", "scope-a");
  expect(switched).toHaveBeenCalledTimes(1);
  switchOwner(anonymousOwner());
  expect(switched).toHaveBeenCalledTimes(2);
});

it("announces a new installation, but not a restore of the same owner", () => {
  initializeOwner("test-installation");
  expect(switched).not.toHaveBeenCalled();
  initializeOwner("erased-installation");
  expect(getLocalOwner()).toBe("device:erased-installation");
  expect(switched).toHaveBeenCalledTimes(1);
});
