import { act, fireEvent, screen, within } from "@testing-library/react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Stack } from "expo-router/stack";
import { renderRouter } from "expo-router/testing-library";
import { Alert, Text, type AlertButton } from "react-native";

import { withholdTextChanges } from "@/components/scan/result/__fixtures__/pending-input";
import { getSavedWork, insertSavedWork } from "@/db/repos/saved-works";
import { mergeSavedWorks, type MergeOutcome } from "@/lib/collection/merge-artworks";
import { LIMITS } from "@/shared/journal/limits";

import { IdentifyArtworkScreen } from "./identify-artwork-screen";

// At the standard text size, where only buttons asked to fill the width do.
jest.mock("react-native/Libraries/Utilities/useWindowDimensions", () => ({
  __esModule: true,
  default: () => ({ width: 402, height: 874, scale: 3, fontScale: 1 }),
}));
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

function AddPhotosRoute() {
  const { draftId, savedId } = useLocalSearchParams<{ draftId: string; savedId: string }>();
  return (
    <Text>
      Add {draftId} to {savedId}
    </Text>
  );
}

const renderApp = (initialUrl = "/") =>
  renderRouter(
    {
      _layout: () => <Stack />,
      index: () => <Text>Water Lilies</Text>,
      "identify-artwork": IdentifyArtworkScreen,
      "saved/[savedId]": () => <Text>Combined artwork</Text>,
      "museum/[museumId]": () => <Text>Museum</Text>,
      "add-photos": AddPhotosRoute,
    },
    { initialUrl },
  );
const openDetails = async () => {
  await act(() => router.push({ pathname: "/identify-artwork", params: { savedId: "lilies" } }));
  await screen.findByLabelText("Title");
};
const open = async (initialUrl?: string) => {
  const view = await renderApp(initialUrl);
  await openDetails();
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

it("saves the details from the bar and goes back without asking", async () => {
  const view = await open();
  await fireEvent.changeText(screen.getByLabelText("Medium"), "Oil on canvas");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(view.getPathname()).toBe("/");
  expect(alert).not.toHaveBeenCalled();
  expect((await getSavedWork("lilies"))?.medium).toBe("Oil on canvas");
});

it("saves no more of a typed detail than other people can see", async () => {
  await open();
  await fireEvent.changeText(screen.getByLabelText("Medium"), "a".repeat(LIMITS.typedDetail + 1));
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect((await getSavedWork("lilies"))?.medium).toBe("a".repeat(LIMITS.typedDetail));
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

const chooseSaved = () => fireEvent.press(screen.getByRole("button", { name: "This is an artwork I already saved" }));

it("finds the saved artwork to combine without its accents or exact spacing", async () => {
  await open();
  await chooseSaved();
  await screen.findByRole("button", { name: "Nymphéas · Claude Monet" });
  const search = screen.getByLabelText("Find saved artwork");
  await fireEvent.changeText(search, "Vermeer");
  expect(screen.queryByRole("button", { name: "Nymphéas · Claude Monet" })).toBeNull();
  for (const typed of ["Monet ", "nympheas", "claude  monet"]) {
    await fireEvent.changeText(search, typed);
    expect(screen.getByRole("button", { name: "Nymphéas · Claude Monet" })).toBeOnTheScreen();
  }
});

it("searches saved artworks by artist and title", async () => {
  await open();
  await chooseSaved();
  const search = screen.getByLabelText("Find saved artwork");
  await fireEvent.changeText(search, "monet haystacks");
  expect(await screen.findByText("No matching artworks. Try another title or artist.")).toBeOnTheScreen();
  await fireEvent.changeText(search, "monet nymph");
  expect(screen.getByRole("button", { name: "Nymphéas · Claude Monet" })).toBeOnTheScreen();
});

it("gives each artwork to combine the full width, so a long title wraps", async () => {
  await open();
  await chooseSaved();
  const artwork = await screen.findByRole("button", { name: "Nymphéas · Claude Monet" });
  expect(artwork.parent).toHaveStyle({ width: "100%" });
});

it("clears the search with the first tap while the keyboard shows", async () => {
  await open();
  await chooseSaved();
  const search = screen.getByLabelText("Find saved artwork");
  await fireEvent.changeText(search, "Vermeer");
  // Without this, the scroll view spends the first tap on hiding the keyboard.
  const [page] = screen.root!.queryAll((node) => node.type === "RCTScrollView");
  expect(page.props.keyboardShouldPersistTaps).toBe("handled");
  await fireEvent.press(within(page).getByRole("button", { name: "Clear search" }));
  expect(search).toHaveDisplayValue("");
});

const combineInto = async (label: string) => {
  await chooseSaved();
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

/** Starts a merge from the duplicate's own page, moves around with `leave` while it runs, then lets it finish. */
const leaveMidMerge = async (...leave: (() => void)[]) => {
  let finish!: (outcome: MergeOutcome) => void;
  jest.mocked(mergeSavedWorks).mockReturnValue(new Promise((resolve) => (finish = resolve)));
  const view = await open("/saved/lilies");
  await combineInto("Nymphéas · Claude Monet");
  for (const move of leave) await act(move);
  await act(async () => finish({ kind: "merged" }));
  return view;
};
const goBack = () => router.back();
const openMuseum = () => router.push("/museum/met");
const openAddPhotos = () =>
  router.push({ pathname: "/add-photos", params: { draftId: "saved:lilies", savedId: "lilies" } });

it("leaves the screen in front alone when the person left the duplicate before the merge finished", async () => {
  const view = await leaveMidMerge(goBack, () => router.replace("/museum/met"));
  expect(view.getPathname()).toBe("/museum/met");
  expect(router.canGoBack()).toBe(false);
});

it("opens the combined artwork over the duplicate's page when the person went back to it", async () => {
  const view = await leaveMidMerge(goBack);
  expect(view.getPathname()).toBe("/saved/lilies-earlier");
});

it.each([
  ["a page opened over the combine page", "/museum/met", [openMuseum]],
  ["a page opened over the duplicate's page", "/museum/met", [goBack, openMuseum]],
  ["a form opened for the duplicate", "/add-photos", [goBack, openAddPhotos]],
])("keeps %s in front and returns from it to the combined artwork", async (_, pathname, leave) => {
  const view = await leaveMidMerge(...leave);
  expect(view.getPathname()).toBe(pathname);
  await act(goBack);
  expect(view.getPathname()).toBe("/saved/lilies-earlier");
});

it("goes back from the combined artwork past the pages of the duplicate it replaced", async () => {
  jest.mocked(mergeSavedWorks).mockResolvedValue({ kind: "merged" });
  const view = await renderApp();
  await act(() => router.push("/saved/lilies"));
  await act(openMuseum);
  await act(() => router.push("/saved/lilies"));
  await openDetails();
  await combineInto("Nymphéas · Claude Monet");
  const passed = [view.getPathname()];
  while (router.canGoBack()) {
    await act(goBack);
    passed.push(view.getPathname());
  }
  expect(passed).toEqual(["/saved/lilies-earlier", "/museum/met", "/"]);
});

it.each([
  ["the duplicate's page", [goBack, openAddPhotos]],
  ["the collection", [goBack, () => router.replace("/"), openAddPhotos]],
])("adds photos to the combined artwork from a form opened for the duplicate over %s", async (_, leave) => {
  await leaveMidMerge(...leave);
  expect(screen.getByText("Add saved:lilies to lilies-earlier")).toBeOnTheScreen();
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
