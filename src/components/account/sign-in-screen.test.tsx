import { act, fireEvent, render, screen } from "@testing-library/react-native";

import { offerProfileSetup, takeProfileSetupOffer } from "@/lib/account/profile-setup-offer";

import { SignInScreen } from "./sign-in-screen";

const mockBack = jest.fn();
const mockReplace = jest.fn();
const mockSignIn = jest.fn();
const mockGoogleSignIn = jest.fn();
const mockReportError = jest.fn();
const mockRouter = { back: mockBack, replace: mockReplace };
let mockOwner = "device:guest";
let mockOnline = true;
let mockAccount = {
  account: { linked: false, accountId: "account-a", hasProfile: false },
  available: true,
  googleAvailable: true,
  busy: false,
  error: undefined as string | undefined,
  ready: true,
  deviceFailed: false,
  signInWithApple: mockSignIn,
  signInWithGoogle: mockGoogleSignIn,
};
jest.mock("@/lib/observability", () => ({
  ...jest.requireActual("@/lib/observability"),
  reportError: (...args: unknown[]) => mockReportError(...args),
}));
jest.mock("@/lib/account/owner-store", () => ({
  useLocalOwner: () => mockOwner,
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
}));
jest.mock("@/lib/account/use-account", () => ({
  useAccount: () => mockAccount,
}));
jest.mock("expo-router", () => ({
  useRouter: () => mockRouter,
  Stack: { Screen: () => null },
}));
const mockOpenBrowser = jest.fn();
jest.mock("expo-web-browser", () => ({ openBrowserAsync: (url: string) => mockOpenBrowser(url) }));
jest.mock("expo-network", () => ({
  useNetworkState: () => ({
    isConnected: mockOnline,
    isInternetReachable: mockOnline,
  }),
}));

beforeEach(() => {
  jest.clearAllMocks();
  takeProfileSetupOffer();
  mockOwner = "device:guest";
  mockOnline = true;
  mockAccount = {
    ...mockAccount,
    account: { linked: false, accountId: "account-a", hasProfile: false },
    busy: false,
    ready: true,
    deviceFailed: false,
    available: true,
    googleAvailable: true,
    error: undefined,
  };
});

afterEach(() => {
  jest.useRealTimers();
});

it("titles the sheet for its context and starts Apple sign-in", async () => {
  await render(<SignInScreen context="wall" />);
  expect(screen.getByRole("header", { name: "Sign in to share your wall" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Continue with Apple" }));
  expect(mockSignIn).toHaveBeenCalledTimes(1);
  expect(mockBack).not.toHaveBeenCalled();
});

it("links the terms and privacy policy under the sign-in buttons", async () => {
  await render(<SignInScreen />);
  expect(screen.getByText(/By continuing, you agree to our Terms of Service/)).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("link", { name: "Terms of Service" }));
  expect(mockOpenBrowser).toHaveBeenLastCalledWith("https://artlog.dwjiang.com/terms");
  await fireEvent.press(screen.getByRole("link", { name: "Privacy Policy" }));
  expect(mockOpenBrowser).toHaveBeenLastCalledWith("https://artlog.dwjiang.com/privacy");
});

it("keeps sign-in errors retryable and closes only after linking finishes", async () => {
  mockAccount.error = "Couldn’t update your account.";
  const view = await render(<SignInScreen />);
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t update your account.");
  mockAccount = {
    ...mockAccount,
    busy: true,
    account: { linked: true, accountId: "account-a", hasProfile: false },
  };
  await view.rerender(<SignInScreen />);
  expect(screen.getByRole("button", { name: "Close sign-in" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Continue with Apple" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Continue with Google" })).toBeDisabled();
  expect(mockBack).not.toHaveBeenCalled();
  mockAccount.busy = false;
  await view.rerender(<SignInScreen />);
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it("shows sign-in progress inside the chosen provider button", async () => {
  const view = await render(<SignInScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Continue with Google" }));
  mockAccount = { ...mockAccount, busy: true };
  await view.rerender(<SignInScreen />);
  expect(screen.getByRole("button", { name: "Continue with Google", busy: true })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Continue with Apple", busy: false })).toBeDisabled();
  expect(screen.queryByText("Signing in…")).toBeNull();
});

it("starts Google independently of Apple availability", async () => {
  mockAccount.available = false;
  await render(<SignInScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Continue with Google" }));
  expect(mockGoogleSignIn).toHaveBeenCalledTimes(1);
  expect(mockSignIn).not.toHaveBeenCalled();
});

it("keeps Google disabled until configured while Apple stays usable", async () => {
  mockAccount.googleAvailable = false;
  await render(<SignInScreen />);
  expect(screen.getByRole("button", { name: "Continue with Google" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Continue with Apple" })).toBeEnabled();
});

it("disables both providers offline even if the device was already ready", async () => {
  mockOnline = false;
  await render(<SignInScreen />);
  expect(screen.getByRole("button", { name: "Continue with Google" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Continue with Apple" })).toBeDisabled();
});

it("returns to the previous activity when the close button is pressed", async () => {
  await render(<SignInScreen context="friends" />);
  await fireEvent.press(screen.getByRole("button", { name: "Close sign-in" }));
  expect(mockBack).toHaveBeenCalledTimes(1);
  expect(mockSignIn).not.toHaveBeenCalled();
});

it("waits for the device with a spinner online and explains the wait offline", async () => {
  mockAccount.ready = false;
  const view = await render(<SignInScreen />);
  expect(screen.getByRole("progressbar", { name: "Connecting to your account" })).toBeOnTheScreen();
  mockOnline = false;
  await view.rerender(<SignInScreen />);
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByText("Connect to the internet to sign in.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Close sign-in" })).toBeEnabled();
});

it("replaces the connecting ring with the account error once the device check fails", async () => {
  mockAccount = { ...mockAccount, ready: false, deviceFailed: true };
  await render(<SignInScreen />);
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Couldn’t update your account. Check your connection and try again.",
  );
  expect(screen.getByRole("button", { name: "Continue with Apple" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Continue with Google" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Close sign-in" })).toBeEnabled();
});

it("explains unavailable sign-in without preventing dismissal", async () => {
  mockAccount.available = false;
  await render(<SignInScreen />);
  expect(screen.getByText("Apple sign-in is unavailable on this device.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Close sign-in" })).toBeEnabled();
});

it.each([undefined, "friends"] as const)(
  "continues to the visit editor with audience %s only after the linked journal is ready",
  async (audience) => {
    const view = await render(<SignInScreen context="visit" visitId="museum-visit" audience={audience} />);
    expect(screen.getByRole("header", { name: "Sign in to share this visit" })).toBeOnTheScreen();
    await fireEvent.press(screen.getByRole("button", { name: "Continue with Apple" }));
    mockAccount.account.linked = true;
    await view.rerender(<SignInScreen context="visit" visitId="museum-visit" audience={audience} />);
    expect(screen.getByRole("button", { name: "Continue with Apple", busy: true })).toBeDisabled();
    expect(mockReplace).not.toHaveBeenCalled();
    mockOwner = "account:account-a";
    await view.rerender(<SignInScreen context="visit" visitId="museum-visit" audience={audience} />);
    expect(mockReplace).toHaveBeenCalledWith({
      pathname: "/visit-share/[visitId]",
      params: { visitId: "museum-visit", ...(audience ? { audience } : {}) },
    });
    expect(mockBack).not.toHaveBeenCalled();
  },
);

it("shows progress when the visit sheet opens already linked but before the journal is ready", async () => {
  mockAccount.account.linked = true;
  const view = await render(<SignInScreen context="visit" visitId="museum-visit" />);
  expect(screen.getByRole("progressbar", { name: "Connecting to your account" })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Continue with Apple", busy: false })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Continue with Google", busy: false })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Close sign-in" })).toBeEnabled();
  mockOwner = "account:account-a";
  await view.rerender(<SignInScreen context="visit" visitId="museum-visit" />);
  expect(mockReplace).toHaveBeenCalledWith({
    pathname: "/visit-share/[visitId]",
    params: { visitId: "museum-visit" },
  });
});

it("shows the account error once the linked journal has kept the visit waiting for 20 seconds", async () => {
  jest.useFakeTimers();
  mockAccount.account.linked = true;
  const view = await render(<SignInScreen context="visit" visitId="museum-visit" />);
  await act(() => jest.advanceTimersByTime(19_999));
  expect(screen.getByRole("progressbar", { name: "Connecting to your account" })).toBeOnTheScreen();
  expect(screen.queryByRole("alert")).toBeNull();
  await act(() => jest.advanceTimersByTime(1));
  expect(screen.queryByRole("progressbar")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Couldn’t update your account. Check your connection and try again.",
  );
  expect(screen.getByRole("button", { name: "Close sign-in" })).toBeEnabled();
  expect(mockReportError).toHaveBeenCalledWith(expect.any(Error), "auth.journal_hand_off", { level: "warning" });
  // A journal that arrives late still continues the visit.
  mockOwner = "account:account-a";
  await view.rerender(<SignInScreen context="visit" visitId="museum-visit" />);
  expect(mockReplace).toHaveBeenCalledWith({
    pathname: "/visit-share/[visitId]",
    params: { visitId: "museum-visit" },
  });
});

it.each([undefined, "friends"] as const)(
  "carries the name, visit and audience %s through first-time profile setup",
  async (audience) => {
    const view = await render(<SignInScreen context="visit" visitId="museum-visit" audience={audience} />);
    mockAccount = { ...mockAccount, account: { linked: true, accountId: "account-a", hasProfile: false } };
    await act(() => offerProfileSetup({ name: "Alex Morgan" }));
    await view.rerender(<SignInScreen context="visit" visitId="museum-visit" audience={audience} />);
    expect(mockReplace).toHaveBeenCalledTimes(1);
    expect(mockReplace).toHaveBeenCalledWith({
      pathname: "/create-profile",
      params: { name: "Alex Morgan", visitId: "museum-visit", ...(audience ? { audience } : {}) },
    });
    expect(takeProfileSetupOffer()).toBeUndefined();
    expect(mockBack).not.toHaveBeenCalled();
  },
);

it("hands a new account over to profile setup without closing it again", async () => {
  const view = await render(<SignInScreen />);
  mockAccount = { ...mockAccount, account: { linked: true, accountId: "account-a", hasProfile: false } };
  await act(() => offerProfileSetup({ name: "Alex Morgan" }));
  await view.rerender(<SignInScreen />);
  expect(mockReplace).toHaveBeenCalledTimes(1);
  expect(mockReplace).toHaveBeenCalledWith({ pathname: "/create-profile", params: { name: "Alex Morgan" } });
  expect(mockBack).not.toHaveBeenCalled();
});

it("closes as before when the signed-in account already has a profile, ending the unused offer", async () => {
  offerProfileSetup({ name: "Alex Morgan" });
  mockAccount = { ...mockAccount, account: { linked: true, accountId: "account-a", hasProfile: true } };
  await render(<SignInScreen />);
  expect(mockBack).toHaveBeenCalledTimes(1);
  expect(mockReplace).not.toHaveBeenCalled();
  expect(takeProfileSetupOffer()).toBeUndefined();
});
