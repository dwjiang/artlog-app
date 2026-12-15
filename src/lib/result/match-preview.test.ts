import { renderHook } from "@testing-library/react-native";

import { bridge, haystacks } from "@/components/scan/result/__fixtures__/scan";

import { chooseMatchPreview, getMatchPreview, storeMatchPreview, useMatchPreview } from "./match-preview";

const mockPush = jest.fn();
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));

beforeEach(() => jest.clearAllMocks());

const openedId = () => (mockPush.mock.lastCall as [{ params: { id: string } }])[0].params.id;

it("hands the chosen candidate to its opener once, then treats the preview as closed", () => {
  const onChoose = jest.fn();
  const id = storeMatchPreview({ candidate: bridge, onChoose });
  expect(chooseMatchPreview(id)).toBe(true);
  expect(onChoose).toHaveBeenCalledWith(bridge);
  expect(chooseMatchPreview(id)).toBe(false);
  expect(onChoose).toHaveBeenCalledTimes(1);
  expect(getMatchPreview(id)).toBeUndefined();
});

it("refuses a choice from a preview that a newer one replaced", () => {
  const stale = jest.fn();
  const id = storeMatchPreview({ candidate: bridge, onChoose: stale });
  storeMatchPreview({ candidate: haystacks, onChoose: jest.fn() });
  expect(chooseMatchPreview(id)).toBe(false);
  expect(stale).not.toHaveBeenCalled();
});

it("closes an open preview when the screen that opened it goes away", async () => {
  const onChoose = jest.fn();
  const opener = await renderHook(() => useMatchPreview({ photo: () => "file:///crop.jpg", onChoose }));
  opener.result.current(bridge);
  const id = openedId();
  expect(getMatchPreview(id)).toMatchObject({ candidate: bridge, photoUri: "file:///crop.jpg" });
  await opener.unmount();
  expect(getMatchPreview(id)).toBeUndefined();
  expect(chooseMatchPreview(id)).toBe(false);
  expect(onChoose).not.toHaveBeenCalled();
});

it("leaves another screen's newer preview open when an earlier opener goes away", async () => {
  const earlier = await renderHook(() => useMatchPreview({ photo: () => undefined, onChoose: jest.fn() }));
  earlier.result.current(bridge);
  const later = await renderHook(() => useMatchPreview({ photo: () => undefined, onChoose: jest.fn() }));
  later.result.current(haystacks);
  const id = openedId();
  await earlier.unmount();
  expect(getMatchPreview(id)?.candidate).toEqual(haystacks);
});
