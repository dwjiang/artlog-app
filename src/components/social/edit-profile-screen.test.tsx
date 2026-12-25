import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { ConvexError } from "convex/values";
import { AccessibilityInfo, Alert, type AlertButton } from "react-native";

import { getSetting, removeSetting } from "@/db/repos/settings";
import { getLocalProfileName, setLocalProfileName } from "@/lib/account/local-profile";
import { anonymousOwner, switchOwner } from "@/lib/account/owner-store";
import { chooseProfilePhoto, profilePhotoBytes, removeProfilePhotoDraft } from "@/lib/social/profile-photo";

import { EditProfileForm, EditProfileScreen } from "./edit-profile-screen";

const mockSave = jest.fn();
jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
const mockBack = jest.fn();
const mockAvailable = jest.fn();
const mockMine = jest.fn();
let mockAccountLoaded: boolean;
jest.mock("convex/react", () => ({
  ...jest.requireActual("convex/react"),
  useConvexAuth: () => ({ isAuthenticated: true }),
  useAction: () => mockSave,
}));
// Like Expo Router's removal prevention: a blocked back goes to the screen's callback, whose `repeat` goes back.
let mockGuard: { prevented: boolean; onPrevented?: (event: { repeat: () => void }) => void } = { prevented: false };
jest.mock("expo-router", () => ({
  router: { back: () => (mockGuard.prevented ? mockGuard.onPrevented?.({ repeat: mockBack }) : mockBack()) },
  useRouter: () => ({ dismissTo: jest.fn() }),
  usePreventRemove: (prevented: boolean, onPrevented: (event: { repeat: () => void }) => void) => {
    mockGuard = { prevented, onPrevented };
    return () => {
      mockGuard.prevented = false;
    };
  },
  Stack: jest.requireActual("@/components/stack-toolbar-mock").mockStack,
}));
const mockTagSearch = jest.fn();
jest.mock("@convex-dev/auth/react", () => ({ useAuthToken: () => "token-a" }));
let mockNetwork: { isConnected: boolean };
jest.mock("expo-network", () => ({ useNetworkState: () => mockNetwork }));
jest.mock("@/lib/use-device-ready", () => ({ useDeviceReady: () => true }));
jest.mock("@/lib/social/use-social-query", () => ({
  useSocialQuery: (query: never, args: { username: string } | { prefix: string } | "skip") => {
    if (args === "skip") return { loading: false };
    switch (jest.requireActual("convex/server").getFunctionName(query)) {
      case "accounts:me":
        if (!mockAccountLoaded) return { loading: true };
        return {
          data: {
            linked: true,
            accountId: "a",
            profileId: "profile",
            claimComplete: true,
            scope: "scope-a",
          },
        };
      case "profiles:mine":
        return { data: mockMine() };
      case "tags:search":
        return { data: mockTagSearch(args), loading: false };
      default:
        return { data: mockAvailable((args as { username: string }).username), loading: false };
    }
  },
}));
jest.mock("@/lib/social/profile-photo", () => ({
  chooseProfilePhoto: jest.fn(),
  profilePhotoBytes: jest.fn(),
  removeProfilePhotoDraft: jest.fn(),
}));
// The sheet's bar Save renders first; the open picture picker's own Save follows it.
const barSave = () => screen.getAllByRole("button", { name: "Save" })[0];
const pickerSave = () => screen.getAllByRole("button", { name: "Save" }).at(-1)!;
const profile = {
  profileId: "profile" as never,
  username: "alex",
  name: "Alex Morgan",
  avatar: "vermeer" as const,
  publishedWallCount: 2,
  photoUrl: "https://example.com/avatar.jpg",
};
beforeEach(() => {
  jest.clearAllMocks();
  mockSave.mockResolvedValue(profile);
  mockAvailable.mockReturnValue(true);
  mockMine.mockReturnValue(profile);
  mockNetwork = { isConnected: true };
  mockAccountLoaded = true;
  mockGuard = { prevented: false };
  switchOwner("account:a", "scope-a");
});

it("keeps a profile draft and its pending save when startup sync restores the same account's scope", async () => {
  switchOwner("account:a");
  let finish!: (saved: typeof profile) => void;
  mockSave.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render(<EditProfileScreen />);
  await fireEvent.changeText(screen.getByLabelText("Name"), "Alex Chen");
  await fireEvent.changeText(screen.getByLabelText("Bio"), "Art in the city.");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await act(() => switchOwner("account:a", "scope-a"));
  expect(screen.getByLabelText("Name")).toHaveDisplayValue("Alex Chen");
  expect(screen.getByLabelText("Bio")).toHaveTextContent("Art in the city.");
  await act(() => finish(profile));
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it("opens offline below the sheet's title, with a Cancel that closes it", async () => {
  mockNetwork = { isConnected: false };
  await render(<EditProfileScreen />);
  let around = screen.getByRole("header", { name: "You’re offline." }).parent;
  while (around && around.type !== "RCTScrollView") around = around.parent;
  expect(around?.props.contentInsetAdjustmentBehavior).toBe("automatic");
  await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it("keeps the typed bio and picked photo through a connection drop and saves them once it returns", async () => {
  const photo = new ArrayBuffer(3);
  jest.mocked(chooseProfilePhoto).mockResolvedValue("file:///draft.jpg");
  jest.mocked(profilePhotoBytes).mockResolvedValue(photo);
  const view = await render(<EditProfileScreen />);
  await fireEvent.changeText(screen.getByLabelText("Bio"), "Art in the city.");
  await fireEvent.press(screen.getByRole("button", { name: "Change picture" }));
  await fireEvent.press(screen.getByRole("button", { name: "Choose photo" }));
  await fireEvent.press(pickerSave());

  mockNetwork = { isConnected: false };
  await view.rerender(<EditProfileScreen />);
  expect(screen.getByLabelText("Bio")).toHaveTextContent("Art in the city.");
  expect(screen.getByText("Connect to the internet to save your profile.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();

  // The account and profile load again after a reconnect.
  mockNetwork = { isConnected: true };
  mockAccountLoaded = false;
  await view.rerender(<EditProfileScreen />);
  expect(screen.getByLabelText("Bio")).toHaveTextContent("Art in the city.");
  mockAccountLoaded = true;
  await view.rerender(<EditProfileScreen />);
  expect(screen.queryByText("Connect to the internet to save your profile.")).toBeNull();
  expect(removeProfilePhotoDraft).not.toHaveBeenCalledWith("file:///draft.jpg");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(mockSave).toHaveBeenCalledWith({ name: "Alex Morgan", bio: "Art in the city.", photo });
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it("reports a save the connection dropped under and retries it even if the new username was already saved", async () => {
  let fail!: (cause: Error) => void;
  mockSave.mockImplementationOnce(
    () =>
      new Promise((_, reject) => {
        fail = reject;
      }),
  );
  const view = await render(<EditProfileScreen />);
  await fireEvent.changeText(screen.getByLabelText("Username"), "alex_chen");
  await screen.findByText("Username available");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(screen.getByRole("button", { name: "Cancel" })).toBeDisabled();

  // The save settles only after a reconnect, so the person can leave in the meantime.
  mockNetwork = { isConnected: false };
  await view.rerender(<EditProfileScreen />);
  const alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
  expect(alert).toHaveBeenCalledWith("Discard your edits?", undefined, expect.any(Array));
  alert.mockRestore();

  mockNetwork = { isConnected: true };
  mockMine.mockReturnValue({ ...profile, username: "alex_chen" });
  mockAvailable.mockReturnValue(false);
  await view.rerender(<EditProfileScreen />);
  await act(() => fail(new Error("Connection lost while action was in flight")));
  expect(screen.getByRole("alert")).toHaveTextContent("Your profile was not saved. Please try again.");
  expect(screen.getByLabelText("Username")).toHaveDisplayValue("alex_chen");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(mockSave).toHaveBeenLastCalledWith({ name: "Alex Morgan", username: "alex_chen" });
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it("sends an edit undone after a failed save, since that save may have reached the server", async () => {
  mockSave.mockRejectedValueOnce(new Error("Connection lost while action was in flight"));
  await render(<EditProfileForm profile={{ ...profile, bio: "Museum hopper" }} scope="account:a" />);
  await fireEvent.changeText(screen.getByLabelText("Username"), "alex_chen");
  await fireEvent.changeText(screen.getByLabelText("Bio"), "A love of art.");
  await screen.findByText("Username available");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await fireEvent.changeText(screen.getByLabelText("Username"), profile.username);
  await fireEvent.changeText(screen.getByLabelText("Bio"), "Museum hopper");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(mockSave).toHaveBeenLastCalledWith({
    name: profile.name,
    username: profile.username,
    bio: "Museum hopper",
  });
});

it("leaves an edit undone after a refused save alone, since nothing was stored and another phone may have changed it", async () => {
  mockSave.mockRejectedValueOnce(new ConvexError({ code: "username_taken" }));
  await render(<EditProfileForm profile={{ ...profile, bio: "Museum hopper" }} scope="account:a" />);
  await fireEvent.changeText(screen.getByLabelText("Username"), "alex_chen");
  await fireEvent.changeText(screen.getByLabelText("Bio"), "A love of art.");
  await screen.findByText("Username available");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await fireEvent.changeText(screen.getByLabelText("Username"), profile.username);
  await fireEvent.changeText(screen.getByLabelText("Bio"), "Museum hopper");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(mockSave).toHaveBeenLastCalledWith({ name: profile.name });
});

it("saves trimmed profile text while preserving an unchanged photo and username", async () => {
  mockAvailable.mockReturnValue(false);
  await render(<EditProfileForm profile={profile} scope="account:a" />);
  expect(screen.getByText("Friends and your profile QR code keep working if you change it.")).toBeOnTheScreen();
  await fireEvent.changeText(screen.getByLabelText("Name"), " Alex Chen ");
  await fireEvent.changeText(screen.getByLabelText("Bio"), " A love of art. ");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(mockSave).toHaveBeenCalledWith({
    name: "Alex Chen",
    bio: "A love of art.",
  });
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it("suggests tags in use while a bio's tag is typed and saves the chosen one", async () => {
  jest.useFakeTimers();
  mockTagSearch.mockReturnValue([{ tag: "impressionism", postCount: 5 }]);
  await render(<EditProfileForm profile={profile} scope="account:a" />);
  const bio = screen.getByLabelText("Bio");
  await fireEvent.changeText(bio, "Loves #imp");
  await fireEvent(bio, "selectionChange", { nativeEvent: { selection: { start: 10, end: 10 } } });
  await act(() => jest.advanceTimersByTime(200));
  expect(mockTagSearch).toHaveBeenLastCalledWith({ prefix: "imp" });
  await fireEvent.press(screen.getByRole("button", { name: "#impressionism, 5 posts" }));
  expect(screen.getByLabelText("Bio")).toHaveTextContent("Loves #impressionism");
  jest.useRealTimers();
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(mockSave).toHaveBeenCalledWith({ name: "Alex Morgan", bio: "Loves #impressionism" });
});

it("preserves a rename and bio deletion made elsewhere during a name edit", async () => {
  const view = await render(<EditProfileForm profile={{ ...profile, bio: "Prints" }} scope="account:a" />);
  await fireEvent.changeText(screen.getByLabelText("Name"), "Alex Chen");
  await view.rerender(<EditProfileForm profile={{ ...profile, username: "alex_elsewhere" }} scope="account:a" />);
  expect(screen.getByText("Friends and your profile QR code keep working if you change it.")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(mockSave).toHaveBeenCalledWith({ name: "Alex Chen" });
});

it("clears a bio when the person deletes it in this form", async () => {
  await render(<EditProfileForm profile={{ ...profile, bio: "Prints" }} scope="account:a" />);
  await fireEvent.changeText(screen.getByLabelText("Bio"), "");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(mockSave).toHaveBeenCalledWith({ name: "Alex Morgan", bio: "" });
});

it("renames the username after normalizing what was typed", async () => {
  await render(<EditProfileForm profile={profile} scope="account:a" />);
  await fireEvent.changeText(screen.getByLabelText("Username"), "Alex Chen");
  expect(await screen.findByText("Username available")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(mockSave).toHaveBeenCalledWith({
    name: "Alex Morgan",
    username: "alexchen",
  });
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it("waits for a changed username's availability check before saving", async () => {
  await render(<EditProfileForm profile={profile} scope="account:a" />);
  await fireEvent.changeText(screen.getByLabelText("Username"), "alex_chen");
  expect(screen.getByText("Checking username…")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  expect(await screen.findByText("Username available")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
  // The saved username isn't checked again.
  await fireEvent.changeText(screen.getByLabelText("Username"), "alex");
  expect(screen.getByRole("button", { name: "Save" })).toBeEnabled();
});

it("blocks an offensive or staff username without asking the server", async () => {
  await render(<EditProfileForm profile={profile} scope="account:a" />);
  for (const username of ["fuck_you", "artlog_support", "alex-morgan"]) {
    await fireEvent.changeText(screen.getByLabelText("Username"), username);
    expect(screen.getByRole("button", { name: "Save" })).toBeDisabled();
  }
  expect(screen.getByText("Use 3–30 lowercase letters, numbers or underscores.")).toBeOnTheScreen();
  await fireEvent.changeText(screen.getByLabelText("Username"), "fuck_you");
  expect(screen.getByText("That username isn’t allowed. Try another.")).toBeOnTheScreen();
  expect(mockAvailable).not.toHaveBeenCalled();
});

describe("speaking a username's result", () => {
  const spoken = () =>
    jest.mocked(AccessibilityInfo.announceForAccessibilityWithOptions).mock.calls.map(([message]) => message);
  const type = async (username: string) => {
    await fireEvent.changeText(screen.getByLabelText("Username"), username);
  };
  const wait = (ms: number) => act(() => jest.advanceTimersByTime(ms));
  /** Long enough for the availability check to settle and its result to hold. */
  const pause = async () => {
    await wait(300);
    await wait(600);
  };
  beforeEach(() => {
    jest.useFakeTimers();
    jest.spyOn(AccessibilityInfo, "announceForAccessibilityWithOptions").mockClear();
  });
  afterEach(() => jest.useRealTimers());

  it("waits for a pause in typing and leaves out the check itself", async () => {
    mockAvailable.mockImplementation((username) => username !== "monet");
    await render(<EditProfileForm profile={profile} scope="account:a" />);
    for (const username of ["m", "mo", "mon", "mone", "monet"]) {
      await type(username);
      await wait(200);
    }
    expect(spoken()).toEqual([]);
    await pause();
    expect(screen.getByText("That username is taken. Try another.")).toBeOnTheScreen();
    expect(spoken()).toEqual(["That username is taken. Try another."]);
    await type("artlog_support");
    await pause();
    expect(spoken().at(-1)).toBe("That username isn’t allowed. Try another.");
    await type("monet_fan");
    await pause();
    expect(spoken().slice(2)).toEqual(["Username available"]);
  });

  it("speaks the same result again for each new username, but the format rule only once", async () => {
    mockAvailable.mockImplementation((username) => !username.startsWith("monet"));
    await render(<EditProfileForm profile={profile} scope="account:a" />);
    for (const username of ["m", "mo", "monet", "monet1", "", "monet1", "manet", "manet1"]) {
      await type(username);
      await pause();
    }
    expect(spoken()).toEqual([
      "Use 3–30 lowercase letters, numbers or underscores.",
      "That username is taken. Try another.",
      "That username is taken. Try another.",
      "That username is taken. Try another.",
      "Username available",
      "Username available",
    ]);
  });

  it.each([
    { save: "after hearing the result", heard: ["Username available"] },
    { save: "before the result is spoken", heard: [] },
  ])("does not follow a save that fails $save with that result", async ({ heard }) => {
    let fail!: (cause: Error) => void;
    mockSave.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    await render(<EditProfileForm profile={profile} scope="account:a" />);
    await type("monet");
    await wait(300);
    if (heard.length > 0) await wait(600);
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    await pause();
    await act(async () => fail(new Error("offline")));
    await pause();
    expect(screen.getByText("Your profile was not saved. Please try again.")).toBeOnTheScreen();
    expect(spoken()).toEqual(heard);
  });

  it("speaks up when someone else takes the username during a save that then fails", async () => {
    let fail!: (cause: Error) => void;
    mockSave.mockReturnValue(new Promise((_, reject) => (fail = reject)));
    await render(<EditProfileForm profile={profile} scope="account:a" />);
    await type("monet");
    await pause();
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    mockAvailable.mockReturnValue(false);
    await act(async () => fail(new ConvexError({ code: "username_taken" })));
    await pause();
    expect(spoken()).toEqual(["Username available", "That username is taken. Try another."]);
  });

  it("does not call a new username taken once this profile's own save claims it", async () => {
    let finish!: (saved: typeof profile) => void;
    mockSave.mockReturnValue(new Promise((resolve) => (finish = resolve)));
    const view = await render(<EditProfileForm profile={profile} scope="account:a" />);
    await type("monet_fan");
    await pause();
    expect(spoken()).toEqual(["Username available"]);
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    mockAvailable.mockReturnValue(false);
    await view.rerender(<EditProfileForm profile={profile} scope="account:a" />);
    await pause();
    await act(async () => finish(profile));
    await view.unmount();
    await pause();
    expect(spoken()).not.toContain("That username is taken. Try another.");
  });
});

it("shows why the server refused an offensive name", async () => {
  mockSave.mockRejectedValue(new ConvexError({ code: "profile_not_allowed" }));
  await render(<EditProfileForm profile={profile} scope="account:a" />);
  await fireEvent.changeText(screen.getByLabelText("Name"), "Shithead");
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(await screen.findByText("That name, username, or bio isn’t allowed. Try different words.")).toBeOnTheScreen();
  expect(mockBack).not.toHaveBeenCalled();
});

it("swaps the photo for a painting and keeps the choice after a save failure", async () => {
  mockSave.mockRejectedValue(new Error("offline"));
  await render(<EditProfileForm profile={profile} scope="account:a" />);
  await fireEvent.press(screen.getByRole("button", { name: "Change picture" }));
  await fireEvent.press(screen.getByRole("button", { name: "Senecio, Paul Klee" }));
  await fireEvent.press(pickerSave());
  await fireEvent.press(barSave());
  expect(mockSave).toHaveBeenCalledWith({ name: "Alex Morgan", avatar: "klee", photo: null });
  expect(screen.getByText(/Your profile was not saved/)).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(mockSave).toHaveBeenLastCalledWith({ name: "Alex Morgan", avatar: "klee", photo: null });
  expect(mockBack).not.toHaveBeenCalled();
});

it("does not upload a selected photo into a different account after preparation", async () => {
  jest.mocked(chooseProfilePhoto).mockResolvedValue("file:///draft.jpg");
  let finish!: (bytes: ArrayBuffer) => void;
  jest.mocked(profilePhotoBytes).mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render(<EditProfileForm profile={profile} scope="account:a" />);
  await fireEvent.press(screen.getByRole("button", { name: "Change picture" }));
  await fireEvent.press(screen.getByRole("button", { name: "Choose photo" }));
  await fireEvent.press(pickerSave());
  await fireEvent.press(barSave());
  await act(() => switchOwner("account:b", "scope-b"));
  await act(() => finish(new ArrayBuffer(3)));
  expect(mockSave).not.toHaveBeenCalled();
});

it("blocks picture changes while a save is in flight", async () => {
  let finish!: (saved: typeof profile) => void;
  mockSave.mockImplementation(
    () =>
      new Promise((resolve) => {
        finish = resolve;
      }),
  );
  await render(<EditProfileForm profile={profile} scope="account:a" />);
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(screen.getByRole("button", { name: "Change picture" })).toBeDisabled();
  await act(() => finish(profile));
  expect(mockBack).toHaveBeenCalledTimes(1);
});

describe("with unsaved edits", () => {
  let alert: jest.SpyInstance;
  const alertButton = (text: string) =>
    (alert.mock.lastCall as [string, undefined, AlertButton[]])[2].find((button) => button.text === text)!;
  beforeEach(() => {
    alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  });
  afterEach(() => alert.mockRestore());

  it("closes on Cancel without asking while nothing changed", async () => {
    await render(<EditProfileForm profile={profile} scope="account:a" />);
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(alert).not.toHaveBeenCalled();
  });

  it("asks before Cancel throws away an edited bio, and closes only once discarded", async () => {
    await render(<EditProfileForm profile={profile} scope="account:a" />);
    await fireEvent.changeText(screen.getByLabelText("Bio"), "Prints and posters.");
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(alert).toHaveBeenCalledWith("Discard your edits?", undefined, expect.any(Array));
    expect(mockBack).not.toHaveBeenCalled();
    await act(() => alertButton("Discard Edits").onPress?.());
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("asks before Cancel leaves an undone name unsaved, since a save without a reply may have made it public", async () => {
    mockSave.mockRejectedValue(new Error("Connection lost while action was in flight"));
    await render(<EditProfileForm profile={profile} scope="account:a" />);
    await fireEvent.changeText(screen.getByLabelText("Name"), "Alex Chen");
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    await fireEvent.changeText(screen.getByLabelText("Name"), profile.name);
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(alert).toHaveBeenCalledTimes(1);
    // The undo's own save can lose its reply too.
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(alert).toHaveBeenCalledTimes(2);
    expect(mockBack).not.toHaveBeenCalled();
  });

  it("asks before a guest's typed name is thrown away, but not once it's saved", async () => {
    await removeSetting("local-profile-name");
    switchOwner(anonymousOwner());
    await render(<EditProfileScreen />);
    await fireEvent.changeText(await screen.findByLabelText("Name"), "Maya");
    await fireEvent.press(screen.getByRole("button", { name: "Cancel" }));
    expect(alert).toHaveBeenCalledWith("Discard your edits?", undefined, expect.any(Array));
    expect(alertButton("Keep Editing").style).toBe("cancel");
    expect(mockBack).not.toHaveBeenCalled();
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(alert).toHaveBeenCalledTimes(1);
  });
});

describe("as a guest", () => {
  beforeEach(async () => {
    await removeSetting("local-profile-name");
    switchOwner(anonymousOwner());
  });

  it("names a guest who skipped the name in onboarding and keeps it on this iPhone", async () => {
    await render(<EditProfileScreen />);
    expect(screen.queryByLabelText("Username")).toBeNull();
    await fireEvent.changeText(await screen.findByLabelText("Name"), "  Maya  ");
    await fireEvent.press(screen.getByRole("button", { name: "Save" }));
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(await getLocalProfileName()).toBe("Maya");
    expect(mockSave).not.toHaveBeenCalled();
  });

  it("starts from the saved name and saves a picked painting", async () => {
    await setLocalProfileName("Maya");
    await render(<EditProfileScreen />);
    expect(await screen.findByDisplayValue("Maya")).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Change picture" }));
    await fireEvent.press(screen.getByRole("button", { name: "Senecio, Paul Klee" }));
    await fireEvent.press(pickerSave());
    await fireEvent.press(barSave());
    expect(mockBack).toHaveBeenCalledTimes(1);
    expect(await getSetting("local-profile-avatar")).toBe("klee");
    expect(await getLocalProfileName()).toBe("Maya");
  });
});
