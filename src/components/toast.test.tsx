import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useEffect, type ReactNode } from "react";
import { AccessibilityInfo, StyleSheet } from "react-native";

import { BottomTabInset, Spacing } from "@/constants/theme";
import type { ListeningController } from "@/lib/audio/listening-controller";
import { ListeningContext } from "@/lib/audio/use-listening";
import { dismissToast, showErrorToast, showToast, useLiftToasts } from "@/lib/ui/toast";

import { dockedPlayerHeight } from "./audio/docked-player";
import { MINI_PLAYER_HEIGHT } from "./audio/mini-player";
import { ToastLayer, toastLayerBottom } from "./toast";
import { ToastPill } from "./toast-pill";

let mockSegments: string[] = [];
let mockVerticalBarEdge: "leading" | "trailing" | null = null;
jest.mock("expo-router", () => ({ useSegments: () => mockSegments }));
jest.mock("expo-status-bar", () => ({ useVerticalBarEdgeIOS: () => mockVerticalBarEdge }));

afterEach(() => {
  mockSegments = [];
  mockVerticalBarEdge = null;
  dismissToast();
});

function listening(track: boolean) {
  const controller = {
    subscribe: () => () => {},
    snapshot: () => ({ current: track ? {} : undefined }),
  } as unknown as ListeningController;
  return ({ children }: { children: ReactNode }) => <ListeningContext value={controller}>{children}</ListeningContext>;
}

function layerBottom(text: string) {
  let node = screen.getByText(text).parent;
  while (node && StyleSheet.flatten(node.props.style)?.bottom === undefined) node = node.parent;
  return StyleSheet.flatten(node?.props.style)?.bottom;
}

const resting = 54;

it("rests toasts at the bottom without a lift, and above a bottom bar that leaves no room under it", () => {
  expect(toastLayerBottom(resting, undefined, undefined)).toBe(resting);
  expect(toastLayerBottom(resting, { height: 96, room: 0 }, undefined)).toBe(104);
});

it("keeps toasts in the room under a raised bar once they are measured to fit, and lifts them above it otherwise", () => {
  const raised = { height: 300, room: 180 };
  expect(toastLayerBottom(resting, raised, undefined)).toBeUndefined();
  expect(toastLayerBottom(resting, raised, 118)).toBe(resting);
  expect(toastLayerBottom(resting, raised, 119)).toBe(308);
});

it("keeps an Undo pill mounted while transient messages arrive, replace one another, and dismiss", async () => {
  const mount = jest.fn();
  const undo = jest.fn();
  function UndoPill() {
    useEffect(mount, []);
    return <ToastPill message="Artwork removed" actions={[{ label: "Undo", onPress: undo }]} />;
  }
  await render(
    <ToastLayer offset={0}>
      <UndoPill />
    </ToastLayer>,
  );
  await act(() => showToast("Saved"));
  await act(() => showToast("Copied"));
  expect(screen.getByText("Copied")).toBeOnTheScreen();
  expect(screen.queryByText("Saved")).toBeNull();
  await act(() => dismissToast());
  expect(mount).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole("button", { name: "Undo" }));
  expect(undo).toHaveBeenCalledTimes(1);
});

it("speaks a toast once, even while a sheet's layer and the root layer both show it", async () => {
  const speak = jest.spyOn(AccessibilityInfo, "announceForAccessibilityWithOptions").mockClear();
  await render(
    <>
      <ToastLayer offset={0} />
      <ToastLayer offset={0} />
    </>,
  );
  await act(() => showErrorToast("Couldn’t save the visit.", jest.fn()));
  expect(screen.getAllByText("Couldn’t save the visit.")).toHaveLength(2);
  expect(speak.mock.calls).toEqual([["Couldn’t save the visit.", { priority: "low" }]]);
  // The same failure after a Retry is news again.
  await act(() => showErrorToast("Couldn’t save the visit.", jest.fn()));
  expect(speak).toHaveBeenCalledTimes(2);
});

it.each([
  [["(tabs)"], null, BottomTabInset],
  [["(tabs)"], "leading" as const, 0],
  [["settings"], null, 0],
])("clears the tab bar only while it sits at the bottom: %j, vertical bar %s", async (segments, edge, offset) => {
  mockSegments = segments;
  mockVerticalBarEdge = edge;
  await render(<ToastLayer />, { wrapper: listening(false) });
  await act(() => showToast("Saved"));
  expect(layerBottom("Saved")).toBe(offset + Spacing.content);
});

it.each([
  [["(tabs)"], BottomTabInset],
  [["saved"], 0],
])("clears the mini player above the tab bar or along a pushed screen: %j", async (segments, bar) => {
  mockSegments = segments;
  await render(<ToastLayer />, { wrapper: listening(true) });
  await act(() => showToast("Added to your Metropolitan Museum of Art visit."));
  expect(layerBottom("Added to your Metropolitan Museum of Art visit.")).toBe(
    bar + MINI_PLAYER_HEIGHT + Spacing.two + Spacing.content,
  );
});

it("clears a pushed screen's own bar where it stands on the docked mini player", async () => {
  mockSegments = ["journal"];
  function BottomBar() {
    useLiftToasts(120, true);
    return null;
  }
  await render(
    <>
      <BottomBar />
      <ToastLayer />
    </>,
    { wrapper: listening(true) },
  );
  await act(() => showToast("Couldn’t discard the visit."));
  expect(layerBottom("Couldn’t discard the visit.")).toBe(120 + dockedPlayerHeight(0) + Spacing.two);
});
