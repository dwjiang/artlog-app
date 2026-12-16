import { act, renderHook } from "@testing-library/react-native";
import { Alert, type AlertButton } from "react-native";

import { useAdjustCrop } from "./use-adjust-crop";

afterEach(() => jest.restoreAllMocks());

function pressAlertButton(text: string) {
  const buttons = jest.mocked(Alert.alert).mock.lastCall?.[2] as AlertButton[];
  return act(() => buttons.find((button) => button.text === text)?.onPress?.());
}

it("opens the crop editor at once when the card holds no edits, and closes it on cancel", async () => {
  const alert = jest.spyOn(Alert, "alert");
  const { result } = await renderHook(() => useAdjustCrop({ hasEdits: false, discardEdits: jest.fn() }));
  await act(() => result.current.adjustCrop());
  expect(alert).not.toHaveBeenCalled();
  expect(result.current.editingCrop).toBe(true);
  await act(() => result.current.cancelCrop());
  expect(result.current.editingCrop).toBe(false);
});

it("asks before discarding edits and keeps the card when the owner keeps editing", async () => {
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const discardEdits = jest.fn();
  const { result } = await renderHook(() => useAdjustCrop({ hasEdits: true, discardEdits }));
  await act(() => result.current.adjustCrop());
  expect(Alert.alert).toHaveBeenCalledWith("Adjust this crop?", expect.any(String), expect.any(Array));
  await pressAlertButton("Keep Editing");
  expect(result.current.editingCrop).toBe(false);
  expect(discardEdits).not.toHaveBeenCalled();
});

it("discards the edits it warned about before opening the crop editor", async () => {
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const discardEdits = jest.fn();
  const { result } = await renderHook(() => useAdjustCrop({ hasEdits: true, discardEdits }));
  await act(() => result.current.adjustCrop());
  await pressAlertButton("Adjust Crop");
  expect(discardEdits).toHaveBeenCalledTimes(1);
  expect(result.current.editingCrop).toBe(true);
});
