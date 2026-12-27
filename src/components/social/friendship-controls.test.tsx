import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { AccessibilityInfo, Alert } from "react-native";

import { readySession } from "@/lib/social/social-session.testing";

import { CompactFriendshipControls, FriendshipControls } from "./friendship-controls";

const mockPush = jest.fn();
const mockAct = jest.fn();
const mockUseFriendship = jest.fn();
const mockUnblock = jest.fn();
jest.mock("expo-router", () => ({
  router: { push: (...args: unknown[]) => mockPush(...args) },
}));
let mockState: object | undefined;
let mockPending: string | undefined;
jest.mock("@/lib/social/use-friendship", () => ({
  useFriendship: (...args: unknown[]) => {
    mockUseFriendship(...args);
    return { act: mockAct, state: mockState, pending: mockPending, confirmations: 0 };
  },
}));
const guest = readySession({
  scope: undefined,
  status: "signed-out",
  key: "guest",
  token: null,
  profileId: undefined,
});
const ready = readySession({ profileId: "me" as never });

beforeEach(() => {
  jest.clearAllMocks();
  mockAct.mockResolvedValue(true);
  mockState = undefined;
  mockPending = undefined;
});

it("lets guests request sign-in from the friend action without sending a request", async () => {
  await render(<FriendshipControls onUnblock={mockUnblock} profileId={"friend" as never} session={guest} />);
  expect(mockPush).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Add Friend" }));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/sign-in",
    params: { context: "friends" },
  });
  expect(mockAct).not.toHaveBeenCalled();
});

it("continues to profile setup after sign-in without sending a request automatically", async () => {
  await render(
    <FriendshipControls
      onUnblock={mockUnblock}
      profileId={"friend" as never}
      session={{ ...guest, status: "profile-required" }}
    />,
  );
  await fireEvent.press(screen.getByRole("button", { name: "Add Friend" }));
  expect(mockPush).toHaveBeenCalledWith("/create-profile");
  expect(mockAct).not.toHaveBeenCalled();
});

it("keeps friendship actions unavailable while offline", async () => {
  await render(
    <FriendshipControls
      onUnblock={mockUnblock}
      profileId={"friend" as never}
      session={{ ...guest, status: "offline", offline: true }}
    />,
  );
  expect(screen.queryByRole("button", { name: "Add Friend" })).toBeNull();
});

it("requires confirmation before removing an existing friend", async () => {
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  mockState = { state: "accepted", blocked: false };
  await render(<FriendshipControls onUnblock={mockUnblock} profileId={"friend" as never} session={ready} />);
  await fireEvent.press(screen.getByRole("button", { name: "Remove Friend…" }));
  expect(mockAct).not.toHaveBeenCalled();
  const confirm = alert.mock.calls.at(-1)?.[2]?.find((button) => button.style === "destructive");
  expect(confirm?.text).toBe("Remove Friend");
  await act(() => confirm?.onPress?.());
  expect(mockAct).toHaveBeenCalledWith("remove");
  alert.mockRestore();
});

it("unsends a sent friend request from the sent button", async () => {
  mockState = { state: "pending", requesterId: "me", blocked: false, revision: 1 };
  await render(<FriendshipControls onUnblock={mockUnblock} profileId={"friend" as never} session={ready} />);
  expect(screen.getAllByRole("button")).toHaveLength(1);
  await fireEvent.press(screen.getByRole("button", { name: "Requested" }));
  expect(mockAct).toHaveBeenCalledWith("cancel");
});

it("offers Accept and Ignore on a received request", async () => {
  mockState = { state: "pending", requesterId: "friend", blocked: false, revision: 1 };
  await render(<FriendshipControls onUnblock={mockUnblock} profileId={"friend" as never} session={ready} />);
  await fireEvent.press(screen.getByRole("button", { name: "Ignore request" }));
  expect(mockAct).toHaveBeenCalledWith("decline");
  await fireEvent.press(screen.getByRole("button", { name: "Accept" }));
  expect(mockAct).toHaveBeenCalledWith("accept");
});

it.each([
  ["accept", "Accept"],
  ["decline", "Ignore request"],
])("announces only the pending %s action and disables both answers", async (action, label) => {
  const announce = jest.spyOn(AccessibilityInfo, "announceForAccessibility").mockImplementation(() => {});
  mockState = { state: "pending", requesterId: "friend", blocked: false, revision: 1 };
  const controls = () => <FriendshipControls onUnblock={mockUnblock} profileId={"friend" as never} session={ready} />;
  try {
    const view = await render(controls());
    expect(announce).not.toHaveBeenCalled();
    mockPending = action;
    await view.rerender(controls());
    expect(screen.getByRole("button", { name: "Accept" })).toBeDisabled();
    expect(screen.getByRole("button", { name: "Ignore request" })).toBeDisabled();
    expect(announce).toHaveBeenCalledTimes(1);
    expect(announce).toHaveBeenCalledWith(`${label}. In progress.`);
    expect(screen.queryAllByRole("progressbar")).toHaveLength(action === "decline" ? 1 : 0);
  } finally {
    announce.mockRestore();
  }
});

it("holds a loading action until the friendship loads, and offers Unblock while blocked", async () => {
  const view = await render(
    <FriendshipControls
      onUnblock={mockUnblock}
      profileId={"friend" as never}
      session={{ ...guest, status: "loading" }}
    />,
  );
  expect(screen.getByLabelText("Loading friendship…")).toBeOnTheScreen();
  await view.rerender(<FriendshipControls onUnblock={mockUnblock} profileId={"friend" as never} session={ready} />);
  expect(screen.getByLabelText("Loading friendship…")).toBeOnTheScreen();
  mockState = { state: "none", blocked: true, blockRevision: 4 };
  await view.rerender(<FriendshipControls onUnblock={mockUnblock} profileId={"friend" as never} session={ready} />);
  expect(screen.getAllByRole("button").map((button) => button.props.accessibilityLabel)).toEqual(["Unblock"]);
  await fireEvent.press(screen.getByRole("button", { name: "Unblock" }));
  // The revision comes from the relationship that shows the button, not from another copy the screen may lack.
  expect(mockUnblock).toHaveBeenCalledWith(4);
});

it("labels your own and a known friend’s rows without a relationship query and lets a stranger be added", async () => {
  mockState = { state: "none", blocked: false, revision: 0 };
  await render(
    <>
      <CompactFriendshipControls profileId={"me" as never} session={ready} />
      <CompactFriendshipControls profileId={"friend" as never} session={ready} friend />
      <CompactFriendshipControls profileId={"stranger" as never} session={ready} />
    </>,
  );
  expect(screen.getByText("You")).toBeOnTheScreen();
  expect(screen.getByText("Friends")).toBeOnTheScreen();
  expect(new Set(mockUseFriendship.mock.calls.map(([profileId]) => profileId))).toEqual(new Set(["stranger"]));
  expect(mockUseFriendship).toHaveBeenCalledWith("stranger", ready, undefined);
  await fireEvent.press(screen.getByRole("button", { name: "Add" }));
  expect(mockAct).toHaveBeenCalledWith("request");
});

it("offers no row action for a blocked person and answers a received request with Accept or Ignore", async () => {
  mockState = { state: "none", requesterId: null, blocked: true, revision: 1, blockRevision: 1 };
  const view = await render(<CompactFriendshipControls profileId={"blocked" as never} session={ready} declinable />);
  expect(screen.getByRole("button", { name: "Add" })).toBeDisabled();
  mockState = { state: "pending", requesterId: "asker", blocked: false, revision: 1, blockRevision: 0 };
  await view.rerender(<CompactFriendshipControls profileId={"asker" as never} session={ready} declinable />);
  await fireEvent.press(screen.getByRole("button", { name: "Ignore request" }));
  expect(mockAct).toHaveBeenLastCalledWith("decline");
  await fireEvent.press(screen.getByRole("button", { name: "Accept" }));
  expect(mockAct).toHaveBeenLastCalledWith("accept");
});

it("refreshes friend lists only after accepting a request succeeds", async () => {
  const changed = jest.fn();
  mockState = {
    state: "pending",
    requesterId: "friend",
    blocked: false,
    revision: 0,
  };
  mockAct.mockResolvedValueOnce(false).mockResolvedValueOnce(true);
  await render(<CompactFriendshipControls profileId={"friend" as never} session={ready} onChanged={changed} />);
  await fireEvent.press(screen.getByRole("button", { name: "Accept" }));
  expect(changed).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Accept" }));
  expect(mockAct).toHaveBeenCalledWith("accept");
  expect(changed).toHaveBeenCalledTimes(1);
});
