import { act, fireEvent, render, screen } from "@testing-library/react-native";
import type { ReactNode } from "react";
import { Alert } from "react-native";

import { SettingsDetailScreen } from "./settings-detail-screen";
import { SettingsScreen } from "./settings-screen";

const mockPush = jest.fn();
const mockOpenBrowser = jest.fn();
const mockSignOut = jest.fn();
const mockSignIn = jest.fn();
const mockDelete = jest.fn();
let mockAccount: { linked: boolean; deviceCount: number; email?: string } | null | undefined = null;
let mockSignedIn: boolean | undefined;
let mockBusy = false;
let mockOperation: "auth.sign_out" | "auth.delete_account" | undefined;
let mockDeviceFailed = false;
let mockSessionStatus = "ready";
let mockOffline = false;

jest.mock("./leaderboard-preference", () => ({
  LeaderboardPreference: () => null,
}));
jest.mock("@/lib/social/use-social-session", () => ({
  useSocialSession: () => ({
    status: mockSessionStatus,
    key: "settings",
    offline: mockOffline,
  }),
}));
jest.mock("@/lib/social/use-social-query", () => ({
  useSocialQuery: () => ({
    data: mockAccount?.linked ? { name: "Alex", username: "alex" } : undefined,
  }),
}));
jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("@/hooks/use-screen-active", () => ({ useScreenActive: () => true }));
jest.mock("./dev-tools", () => ({ DevTools: () => null }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ measurementSystem: "metric" }] }));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: (url: string) => mockOpenBrowser(url) }));

jest.mock("@/lib/account/local-profile", () => ({
  useLocalProfile: () => ({ name: "Local Guest", avatar: "vermeer" }),
}));
jest.mock("@/lib/account/use-account", () => ({
  useAccount: () => ({
    account: mockAccount,
    signedIn: mockSignedIn ?? !!mockAccount?.linked,
    available: true,
    busy: mockBusy,
    operation: mockOperation,
    ready: !mockDeviceFailed,
    deviceFailed: mockDeviceFailed,
    signOut: mockSignOut,
    signInWithApple: mockSignIn,
    deleteAccount: mockDelete,
  }),
}));
jest.mock("convex/react", () => ({
  useConvexAuth: () => ({ isAuthenticated: true }),
  useMutation: () => jest.fn(),
  useQuery: (fn: unknown, args: unknown) => {
    if (args === "skip") return undefined;
    const name = jest.requireActual("convex/server").getFunctionName(fn);
    if (name === "health:ping") return { modelVersion: "test" };
    return undefined;
  },
}));
jest.mock("expo-router", () => ({
  router: { push: (...args: unknown[]) => mockPush(...args) },
  Stack: { Screen: () => null },
  Link: ({ children }: { children: ReactNode }) => children,
}));

async function confirmDestructive() {
  const button = jest
    .mocked(Alert.alert)
    .mock.calls.at(-1)?.[2]
    ?.find((entry) => entry.style === "destructive");
  expect(button).toBeDefined();
  await act(() => button?.onPress?.());
}
beforeEach(async () => {
  jest.spyOn(Alert, "alert").mockImplementation(() => {});
  jest.clearAllMocks();
  mockAccount = null;
  mockSignedIn = undefined;
  mockBusy = false;
  mockOperation = undefined;
  mockDeviceFailed = false;
  mockSessionStatus = "ready";
  mockOffline = false;
});

it("shows grouped settings and opens the matching detail", async () => {
  await render(<SettingsScreen />);
  expect(screen.getByRole("button", { name: "Sign in" })).toBeOnTheScreen();
  expect(screen.queryByText("YA", { includeHiddenElements: true })).toBeNull();
  for (const title of ["App", "Legal", "Support", "Developer"]) {
    expect(screen.getByRole("header", { name: title })).toBeOnTheScreen();
  }
  expect(screen.queryByRole("button", { name: "Visits" })).toBeNull();
  for (const [label, section] of [
    ["General", "general"],
    ["About", "about"],
  ]) {
    await fireEvent.press(screen.getByRole("button", { name: label }));
    expect(mockPush).toHaveBeenLastCalledWith({
      pathname: "/settings-detail",
      params: { section },
    });
  }
  await fireEvent.press(screen.getByRole("button", { name: "Privacy Policy" }));
  expect(mockOpenBrowser).toHaveBeenLastCalledWith("https://artlog.dwjiang.com/privacy");
  await fireEvent.press(screen.getByRole("button", { name: "Terms of Service" }));
  expect(mockOpenBrowser).toHaveBeenLastCalledWith("https://artlog.dwjiang.com/terms");
  await fireEvent.press(screen.getByRole("button", { name: "Widgets" }));
  expect(mockPush).toHaveBeenLastCalledWith("/widgets");
  await fireEvent.press(screen.getByRole("button", { name: "Send Feedback" }));
  expect(mockPush).toHaveBeenLastCalledWith("/send-feedback");
});

it("uses the guest painting only on the local collection card", async () => {
  mockAccount = undefined;
  const view = await render(<SettingsScreen />);
  expect(screen.getByLabelText("Local Guest profile avatar", { includeHiddenElements: true })).toBeOnTheScreen();
  mockAccount = { linked: true, deviceCount: 1 };
  await view.rerender(<SettingsScreen />);
  expect(screen.queryByLabelText("Local Guest profile avatar", { includeHiddenElements: true })).toBeNull();
  expect(screen.getByText("@alex")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
});

it("keeps the account card and offers no sign-in while a signed-in person's account can't load", async () => {
  mockAccount = undefined;
  mockSignedIn = true;
  mockSessionStatus = "offline";
  mockOffline = true;
  await render(<SettingsScreen />);
  expect(screen.getByRole("button", { name: "Your Artlog account" })).toBeOnTheScreen();
  expect(screen.getByText("Offline")).toBeOnTheScreen();
  expect(screen.queryByText("Automatic backup for this iPhone")).toBeNull();
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  expect(screen.getByRole("button", { name: "Leaderboards" })).toBeOnTheScreen();
});

it("opens measurement units in General", async () => {
  await render(<SettingsDetailScreen section="general" />);
  expect(screen.getByRole("header", { name: "Measurement units" })).toBeOnTheScreen();
  expect(await screen.findByRole("button", { name: "Metric", selected: true })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Imperial" })).toBeOnTheScreen();
});

it("opens account management from the profile row", async () => {
  mockAccount = { linked: true, deviceCount: 2 };
  await render(<SettingsScreen />);
  expect(screen.getByText("A", { includeHiddenElements: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: /Alex/ }));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/settings-detail",
    params: { section: "account" },
  });
});

it("keeps About details accessible", async () => {
  await render(<SettingsDetailScreen section="about" />);
  expect(screen.getByRole("header", { name: "Artlog" })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Send Feedback" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Open source licenses" }));
  expect(mockOpenBrowser).toHaveBeenLastCalledWith("https://artlog.dwjiang.com/licenses");
});

it("opens contextual sign-in while keeping the guest journal available", async () => {
  await render(<SettingsScreen />);
  expect(screen.getByText("Automatic backup for this iPhone")).toBeOnTheScreen();
  expect(screen.queryByText(/sync across devices/i)).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
  expect(mockSignIn).not.toHaveBeenCalled();
  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/sign-in",
    params: { context: "account" },
  });
});

it("lets a guest delete their data from the account page behind their collection card", async () => {
  mockAccount = { linked: false, deviceCount: 0 };
  await render(<SettingsScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Your Collection" }));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: "/settings-detail", params: { section: "account" } });
  await render(<SettingsDetailScreen section="account" />);
  await fireEvent.press(screen.getByRole("button", { name: "Delete my data" }));
  expect(mockDelete).not.toHaveBeenCalled();
  await confirmDestructive();
  expect(mockDelete).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole("button", { name: "Edit Profile" }));
  expect(mockPush).toHaveBeenLastCalledWith("/edit-profile");
});

it("holds sign-in in place with progress only while the account can still load", async () => {
  mockAccount = undefined;
  const view = await render(<SettingsDetailScreen section="account" />);
  expect(screen.getByRole("button", { name: "Sign in" })).toBeDisabled();
  expect(screen.getByRole("progressbar", { name: "Sign in in progress" })).toBeOnTheScreen();
  mockOffline = true;
  await view.rerender(<SettingsDetailScreen section="account" />);
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
});

it("offers sign-in instead of progress once the account check fails", async () => {
  mockAccount = undefined;
  mockSessionStatus = "error";
  const view = await render(<SettingsDetailScreen section="account" />);
  expect(screen.queryByRole("progressbar")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Sign in" }));
  expect(mockPush).toHaveBeenLastCalledWith({ pathname: "/sign-in", params: { context: "account" } });
  mockSessionStatus = "loading";
  mockDeviceFailed = true;
  await view.rerender(<SettingsDetailScreen section="account" />);
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByRole("button", { name: "Sign in" })).toBeEnabled();
});

it("holds a signed-in person's account actions until their account loads, and says why when it can't", async () => {
  mockAccount = undefined;
  mockSignedIn = true;
  const view = await render(<SettingsDetailScreen section="account" />);
  expect(screen.queryByRole("button", { name: "Sign in" })).toBeNull();
  expect(screen.getByRole("button", { name: "Sign out" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Delete account" })).toBeDisabled();
  expect(screen.queryByText(/Couldn’t load your account/)).toBeNull();
  mockOffline = true;
  await view.rerender(<SettingsDetailScreen section="account" />);
  expect(screen.getByText("Couldn’t load your account. Check your connection and try again.")).toBeOnTheScreen();
  mockAccount = { linked: true, deviceCount: 1 };
  await view.rerender(<SettingsDetailScreen section="account" />);
  expect(screen.queryByText(/Couldn’t load your account/)).toBeNull();
  expect(screen.getByRole("button", { name: "Sign out" })).toBeEnabled();
});

it("shows progress on the control whose account operation is running, through the switch to the guest layout", async () => {
  mockAccount = { linked: true, deviceCount: 1 };
  mockBusy = true;
  mockOperation = "auth.sign_out";
  const view = await render(<SettingsDetailScreen section="account" />);
  expect(screen.getByRole("progressbar", { name: "Sign out in progress" })).toBeOnTheScreen();
  expect(screen.queryByRole("progressbar", { name: "Delete account in progress" })).toBeNull();
  mockAccount = { linked: false, deviceCount: 0 };
  await view.rerender(<SettingsDetailScreen section="account" />);
  expect(screen.getByRole("progressbar", { name: "Sign in in progress" })).toBeOnTheScreen();
  mockAccount = undefined;
  mockOffline = true;
  mockOperation = "auth.delete_account";
  await view.rerender(<SettingsDetailScreen section="account" />);
  expect(screen.getByRole("progressbar", { name: "Delete my data in progress" })).toBeOnTheScreen();
  expect(screen.queryByRole("progressbar", { name: "Sign in in progress" })).toBeNull();
});

it("shows account details and controls without device counts or sync copy", async () => {
  mockAccount = { linked: true, deviceCount: 2, email: "visitor@example.com" };
  await render(<SettingsDetailScreen section="account" />);
  expect(screen.queryByText("Devices")).toBeNull();
  expect(screen.queryByText(/devices|sync privately/i)).toBeNull();
  expect(screen.getByText("visitor@example.com")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Delete account" }));
  await confirmDestructive();
  expect(mockDelete).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole("button", { name: "Sign out" }));
  expect(mockSignOut).not.toHaveBeenCalled();
  await confirmDestructive();
  expect(mockSignOut).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole("button", { name: "Edit Profile" }));
  expect(mockPush).toHaveBeenLastCalledWith("/edit-profile");
});

it("offers profile creation from account settings when the account has no profile yet", async () => {
  mockAccount = { linked: true, deviceCount: 1, email: "visitor@example.com" };
  mockSessionStatus = "profile-required";
  await render(<SettingsDetailScreen section="account" />);
  expect(screen.queryByRole("button", { name: "Edit Profile" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Create Profile" }));
  expect(mockPush).toHaveBeenLastCalledWith("/create-profile");
});
