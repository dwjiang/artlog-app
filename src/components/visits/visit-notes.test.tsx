import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";

import * as visits from "@/db/repos/visits";
import { useLiveQuery } from "@/db/use-live-query";
import { anonymousOwner, switchOwner, useLocalOwner } from "@/lib/account/owner-store";
import { onCollectionChange } from "@/lib/account/sync-events";
import { dismissToast, useToast } from "@/lib/ui/toast";

import { useNoteEdited, VisitNotes } from "./visit-notes";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
const mockPush = jest.fn();
jest.mock("expo-router", () => ({
  useFocusEffect: (effect: () => void) => jest.requireActual("react").useEffect(effect, [effect]),
  useRouter: () => ({ push: mockPush }),
}));
const mockDatabaseListeners = new Set<(event: { tableName: string }) => void>();
jest.mock("expo-sqlite", () => ({
  addDatabaseChangeListener: (listener: (event: { tableName: string }) => void) => {
    mockDatabaseListeners.add(listener);
    return { remove: () => mockDatabaseListeners.delete(listener) };
  },
}));

const localId = "00000000-0000-4000-8000-000000000001";
const draft = {
  localId,
  venueId: "museum" as never,
  venueName: "Museum",
  visitedOn: "2024-02-29",
  timeZone: "America/New_York",
};

function Notes() {
  const owner = useLocalOwner();
  const rows = useLiveQuery(visits.listVisits(owner), [owner]);
  const visit = rows.data.find((row) => row.owner === owner && row.localId === localId);
  return visit ? <VisitNotes visit={visit} /> : null;
}

beforeEach(async () => {
  switchOwner(anonymousOwner(), "scope-notes");
  await visits.upsertVisit({ ...draft, reflection: null });
});
afterEach(() => {
  jest.restoreAllMocks();
  jest.useRealTimers();
  dismissToast();
});

async function notifyVisitChange() {
  // The in-memory database needs the change event normally emitted by Expo SQLite.
  await act(() => {
    for (const listener of mockDatabaseListeners) {
      listener({ tableName: "visits" });
    }
  });
}

it("opens notes for editing explicitly and keeps saved notes readable after returning", async () => {
  const view = await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: /Add a note|Edit note/ }));
  const input = await screen.findByLabelText("Notes");
  expect(input).toHaveTextContent("");
  expect(input).toHaveProp("autoFocus", true);
  expect(screen.getByRole("button", { name: "Save note" })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: /Public|Private/ })).toBeNull();
  await fireEvent.changeText(input, "  Remember the light  ");
  await fireEvent(input, "blur");
  await waitFor(async () =>
    expect(await visits.getVisit(localId)).toMatchObject({
      reflection: "Remember the light",
    }),
  );
  await view.unmount();
  await render(<Notes />);
  expect(await screen.findByText("Remember the light")).toBeOnTheScreen();
});

it("opens the editor from the empty notes card as well as from Add", async () => {
  await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: "No notes yet." }));
  const input = await screen.findByLabelText("Notes");
  expect(input).toHaveProp("autoFocus", true);
  expect(screen.getByRole("button", { name: "Save note" })).toBeOnTheScreen();
  expect(screen.queryByText("No notes yet.")).toBeNull();
});

it("keeps the empty notes card closed while notes can't be edited", async () => {
  await render(
    <VisitNotes
      visit={{ ...draft, owner: anonymousOwner(), reflection: null, visibility: "private" }}
      editable={false}
    />,
  );
  const card = screen.getByRole("button", { name: "No notes yet." });
  expect(card).toBeDisabled();
  await fireEvent.press(card);
  expect(screen.queryByLabelText("Notes")).toBeNull();
});

it("links the tags in saved notes to their pages", async () => {
  const view = await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: /Add a note|Edit note/ }));
  const input = await screen.findByLabelText("Notes");
  await fireEvent.changeText(input, "Back for the #Monet room");
  await fireEvent(input, "blur");
  await waitFor(async () => expect((await visits.getVisit(localId))?.reflection).toBe("Back for the #Monet room"));
  await view.unmount();
  await render(<Notes />);
  await fireEvent.press(await screen.findByRole("link", { name: "#Monet" }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/tag/[tag]", params: { tag: "monet" } });
});

it("autosaves after a typing pause without trimming the text under the cursor", async () => {
  await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: /Add a note|Edit note/ }));
  const input = await screen.findByLabelText("Notes");
  jest.useFakeTimers();
  await fireEvent(input, "focus");
  await fireEvent.changeText(input, "The light");
  await act(() => jest.advanceTimersByTime(300));
  await fireEvent.changeText(input, "The light stayed ");
  await act(() => jest.advanceTimersByTime(300));
  expect((await visits.getVisit(localId))?.reflection).toBeNull();
  await act(() => jest.advanceTimersByTime(200));
  expect((await visits.getVisit(localId))?.reflection).toBe("The light stayed");
  await notifyVisitChange();
  expect(screen.getByLabelText("Notes")).toHaveTextContent("The light stayed ", { normalizer: (text) => text });
});

it("pushes a pause-saved note to sync only when the field blurs", async () => {
  const requests = jest.fn();
  const unsubscribe = onCollectionChange(requests);
  try {
    await render(<Notes />);
    await fireEvent.press(await screen.findByRole("button", { name: /Add a note|Edit note/ }));
    const input = await screen.findByLabelText("Notes");
    jest.useFakeTimers();
    await fireEvent(input, "focus");
    await fireEvent.changeText(input, "The light");
    await act(() => jest.advanceTimersByTime(500));
    await fireEvent.changeText(input, "The light stayed");
    await act(() => jest.advanceTimersByTime(500));
    expect((await visits.getVisit(localId))?.reflection).toBe("The light stayed");
    expect(requests).not.toHaveBeenCalled();
    await fireEvent(input, "blur");
    await waitFor(() => expect(requests).toHaveBeenCalledTimes(1));
    await fireEvent(input, "focus");
    await fireEvent(input, "blur");
    await act(async () => {});
    expect(requests).toHaveBeenCalledTimes(1);
  } finally {
    unsubscribe();
  }
});

it("flushes the newest text when closing during an earlier save", async () => {
  const write = visits.patchVisit;
  let finishWrite!: () => void;
  const pending = new Promise<void>((resolve) => {
    finishWrite = resolve;
  });
  jest.spyOn(visits, "patchVisit").mockImplementationOnce(async (...args) => {
    await pending;
    await write(...args);
  });
  const view = await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: /Add a note|Edit note/ }));
  const input = await screen.findByLabelText("Notes");
  await fireEvent.changeText(input, "First draft");
  await fireEvent(input, "blur");
  await fireEvent.changeText(input, "Newest draft");
  await view.unmount();
  await act(async () => {
    finishWrite();
  });
  await waitFor(async () =>
    expect(await visits.getVisit(localId)).toMatchObject({
      reflection: "Newest draft",
    }),
  );
});

it("saves when the app goes into the background", async () => {
  let changeState!: (state: AppStateStatus) => void;
  jest.spyOn(AppState, "addEventListener").mockImplementation((_event, callback) => {
    changeState = callback;
    return { remove: jest.fn() };
  });
  await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: /Add a note|Edit note/ }));
  await fireEvent.changeText(await screen.findByLabelText("Notes"), "Before backgrounding");
  await act(() => changeState("background"));
  await waitFor(async () =>
    expect(await visits.getVisit(localId)).toMatchObject({
      reflection: "Before backgrounding",
    }),
  );
});

it("removes a note when the field is cleared", async () => {
  await visits.upsertVisit({ ...draft, reflection: "Saved memory" });
  await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: /Add a note|Edit note/ }));
  const input = await screen.findByLabelText("Notes");
  await fireEvent.changeText(input, "  \n ");
  await fireEvent(input, "blur");
  await waitFor(async () => expect((await visits.getVisit(localId))?.reflection).toBeNull());
  expect(screen.getByLabelText("Notes")).toHaveProp("placeholder", "Add a note…");
});

it("keeps a failed draft visible and retries without more typing", async () => {
  jest.spyOn(visits, "patchVisit").mockRejectedValueOnce(new Error("Storage unavailable"));
  await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: /Add a note|Edit note/ }));
  const input = await screen.findByLabelText("Notes");
  await fireEvent.changeText(input, "Keep this draft");
  await fireEvent(input, "blur");
  expect(await screen.findByRole("alert")).toHaveTextContent("Your note could not be saved. Try again.");
  expect(input).toHaveTextContent("Keep this draft");
  await fireEvent.press(screen.getByRole("button", { name: "Retry save" }));
  await waitFor(async () => expect((await visits.getVisit(localId))?.reflection).toBe("Keep this draft"));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("clears a failed save once the text is back to the saved note", async () => {
  await visits.upsertVisit({ ...draft, reflection: "Saved memory" });
  await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: "Edit note" }));
  const input = await screen.findByLabelText("Notes");
  const save = jest.spyOn(visits, "patchVisit").mockRejectedValueOnce(new Error("Storage unavailable"));
  await fireEvent.changeText(input, "Second thoughts");
  await fireEvent(input, "blur");
  expect(await screen.findByRole("alert")).toHaveTextContent("Your note could not be saved. Try again.");
  await fireEvent.changeText(input, "Saved memory");
  await fireEvent(input, "blur");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(screen.queryByRole("button", { name: "Retry save" })).toBeNull();
  expect(save).toHaveBeenCalledTimes(1);
});

it("tells the person when the note could not be saved as it closed, and retries it from the toast", async () => {
  const toast = await renderHook(useToast);
  const save = jest.spyOn(visits, "patchVisit").mockRejectedValue(new Error("Storage unavailable"));
  const view = await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: /Add a note|Edit note/ }));
  await fireEvent.changeText(await screen.findByLabelText("Notes"), "Parting thought");
  await view.unmount();
  await waitFor(() => expect(toast.result.current?.message).toBe("Couldn’t save your note."));
  save.mockRestore();
  await act(() => toast.result.current?.action?.onPress());
  await waitFor(async () => expect((await visits.getVisit(localId))?.reflection).toBe("Parting thought"));
});

it("does not report a failed save that the closing save of the newest text recovers", async () => {
  const toast = await renderHook(useToast);
  let fail!: (cause: Error) => void;
  jest.spyOn(visits, "patchVisit").mockImplementationOnce(
    () =>
      new Promise<void>((_resolve, reject) => {
        fail = reject;
      }),
  );
  const view = await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: /Add a note|Edit note/ }));
  const input = await screen.findByLabelText("Notes");
  await fireEvent.changeText(input, "First draft");
  await fireEvent(input, "blur");
  await fireEvent.changeText(input, "Newest draft");
  await view.unmount();
  await act(async () => fail(new Error("Storage unavailable")));
  await waitFor(async () => expect((await visits.getVisit(localId))?.reflection).toBe("Newest draft"));
  expect(toast.result.current).toBeUndefined();
});

it("saves the previous owner’s draft only to their journal when switching accounts", async () => {
  await visits.upsertVisit({ ...draft, reflection: "Other owner note" }, "account:other");
  await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: /Add a note|Edit note/ }));
  await fireEvent.changeText(await screen.findByLabelText("Notes"), "Original owner draft");
  await act(() => switchOwner("account:other", "scope-other"));
  expect(await screen.findByText("Other owner note")).toBeOnTheScreen();
  await waitFor(async () =>
    expect((await visits.getVisit(localId, anonymousOwner()))?.reflection).toBe("Original owner draft"),
  );
  expect((await visits.getVisit(localId, "account:other"))?.reflection).toBe("Other owner note");
});

it("accepts synced notes until the open field is edited and keeps an unsaved local draft during a refresh", async () => {
  await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: /Add a note|Edit note/ }));
  const input = await screen.findByLabelText("Notes");
  await fireEvent(input, "focus");
  await visits.patchVisit(localId, { reflection: "From another device" });
  await notifyVisitChange();
  expect(input).toHaveTextContent("From another device");
  await fireEvent.changeText(input, "Local draft");
  await visits.patchVisit(localId, { reflection: "A later remote edit" });
  await notifyVisitChange();
  expect(input).toHaveTextContent("Local draft");
  await fireEvent(input, "blur");
  await waitFor(async () => expect((await visits.getVisit(localId))?.reflection).toBe("Local draft"));
});

it("shows a note that arrives after Done and edits from it", async () => {
  await render(<Notes />);
  await fireEvent.press(await screen.findByRole("button", { name: "Add a note" }));
  await fireEvent(await screen.findByLabelText("Notes"), "focus");
  await fireEvent.changeText(screen.getByLabelText("Notes"), "First text ");
  // No blur: Done can remove the focused field before iOS delivers one.
  await fireEvent.press(screen.getByRole("button", { name: "Save note" }));
  await waitFor(async () => expect((await visits.getVisit(localId))?.reflection).toBe("First text"));
  await notifyVisitChange();
  expect(screen.getByText("First text", { normalizer: (text) => text })).toBeOnTheScreen();
  await visits.patchVisit(localId, { reflection: "Newer text" });
  await notifyVisitChange();
  expect(screen.getByText("Newer text")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Edit note" }));
  expect(screen.getByLabelText("Notes")).toHaveTextContent("Newer text");
});

it("keeps end-visit notes unsaved through pauses, blur, backgrounding and dismissal", async () => {
  let changeState!: (state: AppStateStatus) => void;
  jest.spyOn(AppState, "addEventListener").mockImplementation((_event, callback) => {
    changeState = callback;
    return { remove: jest.fn() };
  });
  const save = jest.spyOn(visits, "patchVisit");
  const view = await render(
    <VisitNotes
      visit={{ ...draft, owner: anonymousOwner(), reflection: null, visibility: "private" }}
      autoSave={false}
    />,
  );
  jest.useFakeTimers();
  await fireEvent.changeText(screen.getByLabelText("Notes"), "Unsaved review");
  await act(() => jest.advanceTimersByTime(1000));
  await fireEvent(screen.getByLabelText("Notes"), "blur");
  await act(() => changeState?.("background"));
  await view.unmount();
  expect(save).not.toHaveBeenCalled();
  expect((await visits.getVisit(localId))?.reflection).toBeNull();
});

it("tells a parent holding the note whether it differs from the saved reflection", async () => {
  const edited: boolean[] = [];
  function HeldNotes() {
    const { noteEdited, onDraftChange } = useNoteEdited("Saw the lilies");
    edited.push(noteEdited);
    return (
      <VisitNotes
        visit={{ ...draft, owner: anonymousOwner(), reflection: "Saw the lilies", visibility: "private" }}
        autoSave={false}
        onDraftChange={onDraftChange}
      />
    );
  }
  await render(<HeldNotes />);
  expect(edited.at(-1)).toBe(false);
  await fireEvent.changeText(screen.getByLabelText("Notes"), "Saw the lilies twice");
  expect(edited.at(-1)).toBe(true);
  // Only spacing the save trims away is no change.
  await fireEvent.changeText(screen.getByLabelText("Notes"), "Saw the lilies ");
  expect(edited.at(-1)).toBe(false);
});
