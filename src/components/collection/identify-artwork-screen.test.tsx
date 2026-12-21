import { act, fireEvent, screen } from "@testing-library/react-native";
import { router } from "expo-router";
import { Stack } from "expo-router/stack";
import { renderRouter } from "expo-router/testing-library";
import { Alert, Text, type AlertButton } from "react-native";

import { withholdTextChanges } from "@/components/scan/result/__fixtures__/pending-input";
import { getSavedWork, insertSavedWork } from "@/db/repos/saved-works";
import { mergeSavedWorks } from "@/lib/collection/merge-artworks";

import { IdentifyArtworkScreen } from "./identify-artwork-screen";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("@/lib/convex-client", () => ({ convex: { mutation: jest.fn() } }));
jest.mock("@/lib/collection/merge-artworks", () => ({ mergeSavedWorks: jest.fn() }));
jest.mock("@/lib/files/photos", () => ({
  captureFileUri: (path: string) => `file:///documents/${path}`,
}));
// The page's own Stack.Toolbar renders inline; the test layout keeps the real stack from expo-router/stack.
jest.mock("expo-router", () => ({
  ...jest.requireActual("expo-router"),
  Stack: jest.requireActual("@/components/stack-toolbar-mock").mockStack,
}));

const open = async () => {
  const view = await renderRouter(
    {
      _layout: () => <Stack />,
      index: () => <Text>Water Lilies</Text>,
      "identify-artwork": IdentifyArtworkScreen,
      "saved/[savedId]": () => <Text>Combined artwork</Text>,
    },
    { initialUrl: "/" },
  );
  await act(() => router.push({ pathname: "/identify-artwork", params: { savedId: "lilies" } }));
  await screen.findByLabelText("Title");
  return view;
};
const alertButton = (text: string) =>
  (alert.mock.lastCall as [string, undefined, AlertButton[]])[2].find((button) => button.text === text)!;

let alert: jest.SpyInstance;
beforeAll(async () => {
  await insertSavedWork({
    localId: "lilies",
    savedAt: 1,
    title: "Water Lilies",
    artist: "Claude Monet",
    photoPath: "photos/lilies.jpg",
  });
  await insertSavedWork({
    localId: "lilies-earlier",
    savedAt: 0,
    title: "Nymphéas",
    artist: "Claude Monet",
    photoPath: "photos/lilies-earlier.jpg",
  });
});
beforeEach(() => {
  alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
});
afterEach(() => jest.restoreAllMocks());

it("goes back without asking while the details are unchanged", async () => {
  const view = await open();
  await act(() => router.back());
  expect(view.getPathname()).toBe("/");
  expect(alert).not.toHaveBeenCalled();
});

it("checks the focused field before going back when SwiftUI has not delivered the edit", async () => {
  withholdTextChanges();
  const view = await open();
  const date = screen.getByLabelText("Date");
  await fireEvent(date, "focus");
  await fireEvent.changeText(date, "1906");
  await act(() => router.back());
  expect(view.getPathname()).toBe("/identify-artwork");
  expect(alert).toHaveBeenCalledWith("Discard your edits?", undefined, expect.any(Array));
  await act(() => alertButton("Keep Editing").onPress?.());
  expect(date).toHaveDisplayValue("1906");

  await fireEvent.changeText(date, "");
  await act(() => router.back());
  expect(view.getPathname()).toBe("/");
  expect(alert).toHaveBeenCalledTimes(1);
});

it("asks before going back with typed details, and discarding keeps the saved ones", async () => {
  const view = await open();
  await fireEvent.changeText(screen.getByLabelText("Date"), "1906");
  await act(() => router.back());
  expect(alert).toHaveBeenCalledWith("Discard your edits?", undefined, expect.any(Array));
  await act(() => alertButton("Keep Editing").onPress?.());
  expect(view.getPathname()).toBe("/identify-artwork");
  expect(screen.getByLabelText("Date")).toHaveDisplayValue("1906");

  await act(() => router.back());
  await act(() => alertButton("Discard Edits").onPress?.());
  expect(view.getPathname()).toBe("/");
  expect((await getSavedWork("lilies"))?.date).toBeNull();
});

it("saves the details from the bar and goes back without asking", async () => {
  const view = await open();
  await fireEvent.changeText(screen.getByLabelText("Medium"), "Oil on canvas");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(view.getPathname()).toBe("/");
  expect(alert).not.toHaveBeenCalled();
  expect((await getSavedWork("lilies"))?.medium).toBe("Oil on canvas");
});

it("saves a focused field when SwiftUI has not delivered its last change event", async () => {
  withholdTextChanges();
  const view = await open();
  const title = screen.getByLabelText("Title");
  await fireEvent(title, "focus");
  await fireEvent.changeText(title, "Water Lilies II");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(view.getPathname()).toBe("/");
  expect((await getSavedWork("lilies"))?.title).toBe("Water Lilies II");
});

const combineInto = async (label: string) => {
  await fireEvent.press(screen.getByRole("button", { name: "This is an artwork I already saved" }));
  await fireEvent.press(await screen.findByRole("button", { name: label }));
  await act(() => alertButton("Combine Artworks").onPress?.());
};

it.each([
  ["once the merge lands on this phone", { kind: "merged" } as const],
  ["once the server merge commits, even if this phone has yet to apply it", { kind: "failed", step: "apply" } as const],
])("opens the combined artwork %s", async (_, outcome) => {
  jest.mocked(mergeSavedWorks).mockResolvedValue(outcome);
  const view = await open();
  await combineInto("Nymphéas · Claude Monet");
  expect(mergeSavedWorks).toHaveBeenCalledWith("lilies", "lilies-earlier");
  expect(view.getPathname()).toBe("/saved/lilies-earlier");
  expect(screen.queryByRole("alert")).toBeNull();
});

it("stays on the artwork with an error when the merge fails", async () => {
  jest.mocked(mergeSavedWorks).mockResolvedValue({ kind: "failed", step: "merge" });
  const view = await open();
  await combineInto("Nymphéas · Claude Monet");
  expect(view.getPathname()).toBe("/identify-artwork");
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Could not merge these artworks. Check your connection. Albums over 100 photos need editing first.",
  );
});
