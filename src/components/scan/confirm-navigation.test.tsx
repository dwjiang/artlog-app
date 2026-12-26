import { act, fireEvent, screen, waitFor } from "@testing-library/react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Stack } from "expo-router/stack";
import { renderRouter } from "expo-router/testing-library";
import { useState } from "react";
import { Alert, Pressable, Text, type AlertButton } from "react-native";

import type { PendingScan } from "@/db/schema";
import { useDiscardEditsGuard } from "@/hooks/use-discard-edits-guard";
import { formStateFromValues, setFieldValue } from "@/lib/label/fields";
import { useConfirmDetails } from "@/lib/result/use-confirm-details";
import { useSaveResult } from "@/lib/result/use-save-result";

import type { Id } from "../../../convex/_generated/dataModel";
import { ConfirmDetailsReview } from "./label/confirm-details-review";

jest.mock("convex/react", () => ({ useQueries: () => ({}) }));
jest.mock("@/lib/use-device-ready", () => ({ useDeviceReady: () => true }));
jest.mock("@/lib/convex-client", () => ({ convex: { mutation: async () => null } }));
jest.mock("expo-network", () => ({ useNetworkState: () => ({ isInternetReachable: true }) }));
jest.mock("@/db/client", () => ({ db: jest.requireActual("@/db/test-db").createTestDatabase() }));
jest.mock("@/lib/ui/haptics");
jest.mock("@/lib/result/save", () => ({
  saveResult: async () => ({
    localId: "saved-1",
    completion: { savedId: "saved-1", previewPath: null, capture: { capturedAt: 1, photoIds: [] } },
  }),
}));

function ConfirmRoute() {
  const { scanId } = useLocalSearchParams<{ scanId: Id<"scans"> }>();
  const { confirm } = useConfirmDetails(scanId, "manual");
  return (
    <Pressable accessibilityRole="button" onPress={() => void confirm(formStateFromValues({ title: "Pond" }))}>
      <Text>Confirm details</Text>
    </Pressable>
  );
}

function ReviewRoute() {
  const { scanId } = useLocalSearchParams<{ scanId: Id<"scans"> }>();
  const [form, setForm] = useState(() => formStateFromValues({ title: "Pond" }));
  return (
    <ConfirmDetailsReview
      scanId={scanId}
      sourceKind="manual"
      form={form}
      onChange={(name, value) => setForm((current) => setFieldValue(current, name, value))}
    />
  );
}

function SaveRoute() {
  const { save } = useSaveResult();
  const draft = { title: "Pond", artist: "", date: "", medium: "", institution: "" };
  return (
    <Pressable
      accessibilityRole="button"
      onPress={() => void save({ capture: { localId: "capture" } as PendingScan, draft })}
    >
      <Text>Save</Text>
    </Pressable>
  );
}

function EditedRoute() {
  useDiscardEditsGuard({ edited: true });
  return <Text>Unsaved edits</Text>;
}

function ResultRoute() {
  const { scanId } = useLocalSearchParams<{ scanId: string }>();
  return <Text>Result {scanId}</Text>;
}

afterEach(() => jest.restoreAllMocks());

it("asks about unsaved edits under a saved artwork before returning to the one camera", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const view = await renderRouter(
    {
      _layout: { default: () => <Stack />, unstable_settings: { anchor: "(tabs)" } },
      "(tabs)/_layout": () => <Stack />,
      "(tabs)/(scan)/_layout": () => <Stack />,
      "(tabs)/(scan)/scan": () => <Text>Camera</Text>,
      "enter-details/[scanId]": EditedRoute,
      "result/[scanId]": SaveRoute,
    },
    { initialUrl: "/scan" },
  );
  const stack = () => view.getRouterState()!.routes[0].state!.routes.map((route) => route.name);
  await act(() => router.push("/enter-details/scan-1"));
  await act(() => router.push("/result/scan-2"));
  await fireEvent.press(await screen.findByRole("button", { name: "Save" }));
  await waitFor(() => expect(alert).toHaveBeenCalledWith("Discard your edits?", undefined, expect.any(Array)));
  expect(stack()).toEqual(["(tabs)", "enter-details/[scanId]", "result/[scanId]"]);

  const [, , buttons] = alert.mock.lastCall as [string, undefined, AlertButton[]];
  await act(() => buttons.find((button) => button.text === "Discard Edits")!.onPress!());
  expect(view.getPathname()).toBe("/scan");
  expect(stack()).toEqual(["(tabs)"]);
});

it.each(["/label/scan-1", "/enter-details/scan-1"] as const)(
  "confirming on %s returns to the artwork screen it came from instead of opening another",
  async (path) => {
    const view = await renderRouter(
      {
        _layout: () => <Stack />,
        index: () => <Text>Camera</Text>,
        "result/[scanId]": ResultRoute,
        "label/[scanId]": ConfirmRoute,
        "enter-details/[scanId]": ConfirmRoute,
      },
      { initialUrl: "/" },
    );
    await act(() => router.push({ pathname: "/result/[scanId]", params: { scanId: "scan-1", entrance: "capture" } }));
    const stack = () => view.getRouterState()!.routes[0].state!.routes;
    const artwork = stack()[1].key;
    await act(() => router.push(path));
    await fireEvent.press(await screen.findByRole("button", { name: "Confirm details" }));
    await waitFor(() => expect(view.getPathname()).toBe("/result/scan-1"));
    expect(stack().map((route) => route.key)).toEqual([stack()[0].key, artwork]);
  },
);

it("closes edited details once they are confirmed, without asking to discard them", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  const view = await renderRouter(
    { _layout: () => <Stack />, "result/[scanId]": ResultRoute, "enter-details/[scanId]": ReviewRoute },
    { initialUrl: "/result/scan-1" },
  );
  await act(() => router.push("/enter-details/scan-1"));
  await fireEvent.changeText(screen.getByLabelText("Title"), "Water Lily Pond");
  await fireEvent.press(screen.getByRole("button", { name: "Confirm details" }));
  await waitFor(() => expect(view.getPathname()).toBe("/result/scan-1"));
  expect(alert).not.toHaveBeenCalled();
});
