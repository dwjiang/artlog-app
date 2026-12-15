import { requireOptionalNativeModule } from "expo";

import { optionalNativeModule } from "./optional-native-module";

jest.mock("expo", () => ({ requireOptionalNativeModule: jest.fn() }));

beforeEach(() => jest.clearAllMocks());

it("waits for the first call to look the module up", () => {
  optionalNativeModule("CoremlEmbed");
  expect(requireOptionalNativeModule).not.toHaveBeenCalled();
});

it("keeps the module it finds", () => {
  const native = { embed: jest.fn() };
  jest.mocked(requireOptionalNativeModule).mockReturnValue(native);
  const lookUp = optionalNativeModule("CoremlEmbed");
  expect(lookUp()).toBe(native);
  expect(lookUp()).toBe(native);
  expect(requireOptionalNativeModule).toHaveBeenCalledTimes(1);
  expect(requireOptionalNativeModule).toHaveBeenCalledWith("CoremlEmbed");
});

it("looks a module missing from the build up only once", () => {
  jest.mocked(requireOptionalNativeModule).mockReturnValue(null);
  const lookUp = optionalNativeModule("LookAround");
  expect(lookUp()).toBeNull();
  expect(lookUp()).toBeNull();
  expect(requireOptionalNativeModule).toHaveBeenCalledTimes(1);
});
