import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo } from "react-native";

import { softDeleteSavedWork } from "@/db/repos/saved-works";
import { getLocalOwner } from "@/lib/account/owner-store";
import { scheduleRemoval } from "@/lib/collection/pending-removals";

import { RemovalToast } from "./removal-toast";

jest.mock("@/lib/observability", () => ({ addBreadcrumb: jest.fn(), reportError: jest.fn() }));
jest.mock("@/db/repos/saved-works", () => ({ softDeleteSavedWork: jest.fn() }));

beforeEach(() => jest.useFakeTimers());
afterEach(() => jest.useRealTimers());

it("speaks a removal and its failure, but not the brief save between them", async () => {
  const speak = jest.spyOn(AccessibilityInfo, "announceForAccessibilityWithOptions");
  const spoken = () => speak.mock.calls.map(([message]) => message);
  jest.mocked(softDeleteSavedWork).mockRejectedValueOnce(new Error("Disk full"));
  await render(<RemovalToast />);
  await act(() => scheduleRemoval({ owner: getLocalOwner(), localId: "work", title: "Irises" }));
  expect(screen.getByRole("button", { name: "Undo" })).toBeOnTheScreen();
  expect(spoken()).toEqual(["Artwork removed. Museum visits kept."]);
  await act(async () => jest.advanceTimersByTime(6000));
  expect(spoken()).toEqual(["Artwork removed. Museum visits kept.", "Couldn’t remove Irises."]);
  await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
  expect(screen.queryByText("Couldn’t remove Irises.")).toBeNull();
  expect(spoken()).toHaveLength(2);
});
