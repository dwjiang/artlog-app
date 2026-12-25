import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { DeviceEventEmitter, StyleSheet } from "react-native";

import { ToastLayer } from "@/components/toast";
import { dismissToast, showErrorToast } from "@/lib/ui/toast";

import { VisitActionBar } from "./visit-action-bar";

jest.mock("expo-router", () => ({ useSegments: () => ["journal", "[visitId]"] }));
jest.mock("expo-router/react-navigation", () => ({ useIsFocused: () => true }));
jest.mock("expo-status-bar", () => ({ useVerticalBarEdgeIOS: () => null }));
jest.mock("@/lib/audio/use-listening", () => ({ useHasListeningTrack: () => false }));

afterEach(() => dismissToast());

function toastBottom(message: string) {
  let node = screen.getByText(message).parent;
  while (node && StyleSheet.flatten(node.props.style)?.bottom === undefined) node = node.parent;
  return StyleSheet.flatten(node?.props.style)?.bottom;
}

it("keeps a message and its Retry above Save & end visit until the keyboard hides the buttons", async () => {
  await render(
    <>
      <VisitActionBar saving={false} disabled={false} onSave={jest.fn()} onDiscard={jest.fn()} />
      <ToastLayer />
    </>,
  );
  await fireEvent(screen.getByRole("button", { name: "Save & end visit" }), "layout", {
    nativeEvent: { layout: { x: 0, y: 700, width: 402, height: 152 } },
  });
  await act(() => showErrorToast("Couldn’t discard the visit.", jest.fn()));
  expect(toastBottom("Couldn’t discard the visit.")).toBeGreaterThan(152);
  await act(() => DeviceEventEmitter.emit("keyboardWillShow", { endCoordinates: {} }));
  expect(screen.queryByRole("button", { name: "Save & end visit" })).toBeNull();
  expect(toastBottom("Couldn’t discard the visit.")).toBeLessThan(152);
});
