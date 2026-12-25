import { act, fireEvent, render, screen, waitFor } from "@testing-library/react-native";

import * as settings from "@/db/repos/settings";
import * as localProfile from "@/lib/account/local-profile";
import { getLocalProfileName, setLocalProfileName } from "@/lib/account/local-profile";
import { anonymousOwner, switchOwner } from "@/lib/account/owner-store";
import { offerProfileSetup, takeProfileSetupOffer } from "@/lib/account/profile-setup-offer";
import { reportError } from "@/lib/observability";
import { chooseProfilePhoto } from "@/lib/social/profile-photo";

import { ProfileSetupPrompt } from "./profile-setup-prompt";
import { WelcomeScreen } from "./welcome-screen";

type Permission = { granted: boolean; canAskAgain: boolean } | null;

const mockBack = jest.fn();
const mockPush = jest.fn();
const mockReplace = jest.fn();
const mockSignInWithApple = jest.fn();
const mockOpenBrowser = jest.fn();
let mockAccount = {
  account: { linked: false, accountId: "account-a", hasProfile: false } as
    | { linked: boolean; accountId: string; hasProfile: boolean }
    | undefined,
  available: true,
  googleAvailable: true,
  busy: false,
  error: undefined as string | undefined,
  ready: true,
  signInWithApple: mockSignInWithApple,
  signInWithGoogle: jest.fn(),
};
const mockRequestCamera = jest.fn();
const mockRequestPhotos = jest.fn();
const mockRequestLocation = jest.fn();
let mockCamera = { hasPermission: false, canRequestPermission: true };
let mockPhotos: Permission = null;
let mockLocation: Permission = null;
jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
jest.mock("expo-router", () => ({
  useRouter: () => ({ back: mockBack, replace: mockReplace }),
  router: { push: (href: unknown) => mockPush(href) },
  usePathname: () => "/welcome",
}));
jest.mock("convex/react", () => ({
  useQuery: (_query: unknown, args: unknown) => (args === "skip" ? undefined : mockAccount.account),
}));
jest.mock("@/lib/use-device-ready", () => ({ useDeviceReady: () => true }));
jest.mock("expo-audio", () => ({
  useAudioPlayer: () => ({ pause: () => {}, play: () => {}, replace: () => {}, seekTo: async () => {} }),
  useAudioPlayerStatus: () => ({ playing: false, currentTime: 0, duration: 0 }),
}));
let mockReduced = true;
jest.mock("@/hooks/use-reduced-motion", () => ({ useReducedMotion: () => mockReduced }));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  useSafeAreaFrame: () => ({ x: 0, y: 0, width: 750, height: 1334 }),
}));
jest.mock("react-native-worklets", () => jest.requireActual("react-native-worklets/lib/module/mock"));
jest.mock("react-native-reanimated", () => ({
  ...jest.requireMock("react-native-reanimated/mock"),
  cubicBezier: () => "ease-out",
  useReducedMotion: () => false,
}));
jest.mock("react-native-vision-camera", () => ({
  useCameraPermission: () => ({ ...mockCamera, requestPermission: mockRequestCamera }),
}));
jest.mock("expo-media-library", () => ({
  usePermissions: () => [mockPhotos, mockRequestPhotos],
}));
jest.mock("expo-location", () => ({
  useForegroundPermissions: () => [mockLocation, mockRequestLocation],
}));
jest.mock("@/lib/account/use-account", () => ({
  useAccount: () => mockAccount,
}));
jest.mock("expo-network", () => ({
  useNetworkState: () => ({ isConnected: true, isInternetReachable: true }),
}));
jest.mock("expo-web-browser", () => ({ openBrowserAsync: (url: string) => mockOpenBrowser(url) }));
jest.mock("@/lib/social/profile-photo", () => ({
  chooseProfilePhoto: jest.fn(),
  removeProfilePhotoDraft: jest.fn(),
}));

const allowed = { granted: true, canAskAgain: true };
const declined = { granted: false, canAskAgain: false };

/** Continues through a guest's three permission pages, each raising its iPhone prompt, to the sign-in page. */
async function continueThroughPermissions() {
  for (let page = 1; page <= 3; page++) {
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByLabelText(`Step ${page + 1} of 5`)).toBeOnTheScreen();
  }
}

/** Answers every iPhone prompt and skips the sign-in, which leaves a guest on the name page. */
async function reachNamePage() {
  await fireEvent.press(screen.getByRole("button", { name: "Get started" }));
  await continueThroughPermissions();
  await fireEvent.press(screen.getByRole("button", { name: "Not Now" }));
}

beforeEach(async () => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  mockReduced = true;
  await settings.removeSetting("local-profile-name");
  await settings.setSetting("local-profile-avatar", "vermeer");
  await settings.removeSetting("welcome-seen");
  mockCamera = { hasPermission: false, canRequestPermission: true };
  mockPhotos = null;
  mockLocation = null;
  mockRequestCamera.mockResolvedValue(true);
  mockRequestPhotos.mockResolvedValue(allowed);
  mockRequestLocation.mockResolvedValue(allowed);
  switchOwner(anonymousOwner());
  takeProfileSetupOffer();
  mockAccount = {
    ...mockAccount,
    account: { linked: false, accountId: "account-a", hasProfile: false },
    busy: false,
  };
});

it("raises each iPhone prompt before saving a name and completing onboarding", async () => {
  mockRequestPhotos.mockResolvedValue(declined);
  await render(<WelcomeScreen />);
  expect(screen.queryByLabelText(/^Step /)).toBeNull();
  expect(screen.getByRole("header", { name: /Welcome to Artlog/ })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Skip" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  // Every painting around Pearl plays its story.
  for (const title of ["Washington Crossing the Delaware", "The Starry Night", "Mona Lisa", "Sunflowers"]) {
    expect(screen.getByRole("button", { name: title })).toBeOnTheScreen();
  }

  await fireEvent.press(screen.getByRole("button", { name: "Get started" }));
  expect(screen.getByLabelText("Step 1 of 5")).toBeOnTheScreen();
  expect(screen.getByRole("header", { name: "Camera permission. Scan artworks." })).toBeOnTheScreen();
  expect(screen.getByText("Identifies paintings and reads their wall labels.")).toBeOnTheScreen();
  expect(screen.getByText("Only used while Artlog is open.")).toBeOnTheScreen();
  expect(screen.queryByRole("header", { name: /Welcome to Artlog/ })).toBeNull();
  // App Review rejects pre-prompts that say "Allow" or offer a way past the iPhone prompt.
  expect(screen.queryByRole("button", { name: /^(Allow|Not Now)/ })).toBeNull();

  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  expect(mockRequestCamera).toHaveBeenCalledTimes(1);
  expect(await screen.findByLabelText("Step 2 of 5")).toBeOnTheScreen();
  expect(screen.getByRole("header", { name: "Photos permission. Keep the photo." })).toBeOnTheScreen();
  expect(screen.getByText("Artlog can’t see your other photos.")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: /^(Allow|Not Now)/ })).toBeNull();

  // Declining the iPhone prompt still moves on.
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  expect(mockRequestPhotos).toHaveBeenCalledTimes(1);
  expect(await screen.findByLabelText("Step 3 of 5")).toBeOnTheScreen();
  expect(screen.getByRole("header", { name: "Location permission. Find the museum." })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: /^(Allow|Not Now)/ })).toBeNull();

  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  expect(mockRequestLocation).toHaveBeenCalledTimes(1);
  expect(await screen.findByLabelText("Step 4 of 5")).toBeOnTheScreen();
  expect(screen.getByRole("header", { name: "Save your collection." })).toBeOnTheScreen();
  expect(screen.getByText("Brings your collection and visits to a new iPhone when you sign in.")).toBeOnTheScreen();
  expect(screen.getByText("Lets you share your wall and visits with friends.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Continue with Apple" })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Not Now" }));
  expect(screen.getByLabelText("Step 5 of 5")).toBeOnTheScreen();
  expect(mockBack).not.toHaveBeenCalled();
  expect(await settings.getSetting("welcome-seen")).toBeUndefined();
  await fireEvent.changeText(screen.getByLabelText("Name"), "  Alex Rivera  ");
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(await getLocalProfileName()).toBe("Alex Rivera");
  expect(await settings.getSetting("welcome-seen")).toBe("true");
});

it("opens the terms and privacy policy websites from the first page", async () => {
  await render(<WelcomeScreen />);
  expect(screen.getByText(/By continuing, you agree to our Terms of Service/)).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("link", { name: "Terms of Service" }));
  expect(mockOpenBrowser).toHaveBeenLastCalledWith("https://artlog.dwjiang.com/terms");
  await fireEvent.press(screen.getByRole("link", { name: "Privacy Policy" }));
  expect(mockOpenBrowser).toHaveBeenLastCalledWith("https://artlog.dwjiang.com/privacy");
  expect(screen.getByRole("header", { name: /Welcome to Artlog/ })).toBeOnTheScreen();
});

it("finishes as a guest without a name after declining the permission prompts", async () => {
  mockRequestCamera.mockResolvedValue(false);
  mockRequestPhotos.mockResolvedValue(declined);
  mockRequestLocation.mockResolvedValue(declined);
  await render(<WelcomeScreen />);
  await reachNamePage();
  expect(screen.getByRole("header", { name: "Your name." })).toBeOnTheScreen();
  await fireEvent.changeText(screen.getByLabelText("Name"), "   ");
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(await getLocalProfileName()).toBeUndefined();
  expect(await settings.getSetting("welcome-seen")).toBe("true");
  expect(mockRequestCamera).toHaveBeenCalledTimes(1);
  expect(mockRequestPhotos).toHaveBeenCalledTimes(1);
  expect(mockRequestLocation).toHaveBeenCalledTimes(1);
});

it("goes back one page at a time without raising a prompt", async () => {
  await render(<WelcomeScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Get started" }));
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByRole("header", { name: "Photos permission. Keep the photo." })).toBeOnTheScreen();

  await fireEvent.press(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByLabelText("Step 1 of 5")).toBeOnTheScreen();
  expect(screen.getByRole("header", { name: "Camera permission. Scan artworks." })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("header", { name: /Welcome to Artlog/ })).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  expect(screen.queryByLabelText(/^Step /)).toBeNull();
  expect(mockRequestCamera).toHaveBeenCalledTimes(1);
  expect(mockRequestPhotos).not.toHaveBeenCalled();
});

it("moves on without asking again when a permission is already answered", async () => {
  mockCamera = { hasPermission: false, canRequestPermission: false };
  await render(<WelcomeScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Get started" }));
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  expect(mockRequestCamera).not.toHaveBeenCalled();
  expect(await screen.findByLabelText("Step 2 of 5")).toBeOnTheScreen();
});

it("ignores a second tap on a button whose page is already sliding away", async () => {
  mockCamera = { hasPermission: false, canRequestPermission: false };
  await render(<WelcomeScreen />);
  const tapTwice = async (name: string, next: string) => {
    const button = screen.getByRole("button", { name });
    await fireEvent.press(button);
    expect(await screen.findByLabelText(next)).toBeOnTheScreen();
    await fireEvent.press(button);
    expect(screen.getByLabelText(next)).toBeOnTheScreen();
  };
  await tapTwice("Get started", "Step 1 of 5");
  await tapTwice("Continue", "Step 2 of 5");
  await tapTwice("Continue", "Step 3 of 5");
  await tapTwice("Continue", "Step 4 of 5");
  await tapTwice("Not Now", "Step 5 of 5");
  expect(mockRequestPhotos).toHaveBeenCalledTimes(1);
  expect(mockRequestLocation).toHaveBeenCalledTimes(1);
  expect(await settings.getSetting("welcome-seen")).toBeUndefined();
  expect(mockBack).not.toHaveBeenCalled();
});

it("prefills the saved name when onboarding is reopened, and clears it when emptied", async () => {
  await setLocalProfileName("Alex");
  await render(<WelcomeScreen />);
  await reachNamePage();
  expect(await screen.findByDisplayValue("Alex")).toBeOnTheScreen();
  await fireEvent.changeText(screen.getByLabelText("Name"), "");
  await fireEvent(screen.getByLabelText("Name"), "submitEditing");
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(await getLocalProfileName()).toBeUndefined();
});

it("keeps the entered name and retries when saving fails", async () => {
  const failure = new Error("Disk unavailable");
  await render(<WelcomeScreen />);
  await reachNamePage();
  jest.spyOn(settings, "setSetting").mockRejectedValueOnce(failure);
  await fireEvent.changeText(screen.getByLabelText("Name"), "Alex");
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Your name couldn’t be saved. Please try again.");
  expect(screen.getByDisplayValue("Alex")).toBeOnTheScreen();
  expect(mockBack).not.toHaveBeenCalled();
  expect(await settings.getSetting("welcome-seen")).toBeUndefined();
  expect(reportError).toHaveBeenCalledWith(failure, "account.welcome.save");
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(await getLocalProfileName()).toBe("Alex");
});

it("closes after saving the name even when marking the welcome as seen fails, like the other exits", async () => {
  const failure = new Error("Disk unavailable");
  await render(<WelcomeScreen />);
  await reachNamePage();
  const write = settings.setSetting;
  jest
    .spyOn(settings, "setSetting")
    .mockImplementation((key, value) => (key === "welcome-seen" ? Promise.reject(failure) : write(key, value)));
  await fireEvent.changeText(screen.getByLabelText("Name"), "Alex");
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(reportError).toHaveBeenCalledWith(failure, "account.welcome.save");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(await getLocalProfileName()).toBe("Alex");
  expect(await settings.getSetting("welcome-seen")).toBeUndefined();
});

/** Reaches the sign-in page, signs in with Apple, and reports the linked account the way the account hook does. */
async function signInDuringOnboarding(hasProfile: boolean) {
  const tree = () => (
    <>
      <ProfileSetupPrompt />
      <WelcomeScreen />
    </>
  );
  const view = await render(tree());
  await fireEvent.press(screen.getByRole("button", { name: "Get started" }));
  await continueThroughPermissions();
  await fireEvent.press(screen.getByRole("button", { name: "Continue with Apple" }));
  expect(mockSignInWithApple).toHaveBeenCalledTimes(1);
  mockAccount = { ...mockAccount, busy: true };
  await view.rerender(tree());
  mockAccount = { ...mockAccount, account: { linked: true, accountId: "account-a", hasProfile } };
  await act(() => offerProfileSetup({ name: "Alex" }));
  mockAccount = { ...mockAccount, busy: false };
  await view.rerender(tree());
}

it("closes onboarding without a name page when an existing account signs in", async () => {
  await signInDuringOnboarding(true);
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(mockReplace).not.toHaveBeenCalled();
  expect(await settings.getSetting("welcome-seen")).toBe("true");
  expect(await getLocalProfileName()).toBeUndefined();
});

it("continues a new account from onboarding into profile setup", async () => {
  await signInDuringOnboarding(false);
  await waitFor(() =>
    expect(mockReplace).toHaveBeenCalledWith({ pathname: "/create-profile", params: { name: "Alex" } }),
  );
  expect(mockBack).not.toHaveBeenCalled();
  expect(mockPush).not.toHaveBeenCalled();
  expect(await settings.getSetting("welcome-seen")).toBe("true");
});

it("keeps a guest on the sign-in page while the account links", async () => {
  const tree = () => <WelcomeScreen />;
  const view = await render(tree());
  await fireEvent.press(screen.getByRole("button", { name: "Get started" }));
  await continueThroughPermissions();
  await fireEvent.press(screen.getByRole("button", { name: "Continue with Apple" }));
  mockAccount = { ...mockAccount, busy: true };
  await view.rerender(tree());
  expect(screen.getByRole("button", { name: "Back" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Not Now" })).toBeDisabled();

  // A failed sign-in leaves the guest free to go back and review the permissions.
  mockAccount = { ...mockAccount, busy: false };
  await view.rerender(tree());
  await fireEvent.press(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("header", { name: "Location permission. Find the museum." })).toBeOnTheScreen();
});

it("takes a signed-in account through the permissions only", async () => {
  switchOwner("account:alex");
  await render(<WelcomeScreen />);
  expect(screen.queryByLabelText(/^Step /)).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Get started" }));
  expect(screen.getByLabelText("Step 1 of 3")).toBeOnTheScreen();
  for (const next of ["Step 2 of 3", "Step 3 of 3"]) {
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    expect(await screen.findByLabelText(next)).toBeOnTheScreen();
  }
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(screen.queryByRole("header", { name: "Save your collection." })).toBeNull();
  expect(await settings.getSetting("welcome-seen")).toBe("true");
});

it("saves a chosen photo with the name, and keeps the name page usable when Photos fails", async () => {
  const savePicture = jest.spyOn(localProfile, "setLocalProfilePicture").mockResolvedValue();
  const failure = new Error("Picker unavailable");
  jest.mocked(chooseProfilePhoto).mockRejectedValueOnce(failure).mockResolvedValueOnce("file:///cache/me.jpg");
  await render(<WelcomeScreen />);
  await reachNamePage();

  await fireEvent.press(screen.getByRole("button", { name: "Change picture" }));
  await fireEvent.press(screen.getByRole("button", { name: "Choose photo" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("This photo could not be opened. Try another image.");
  expect(reportError).toHaveBeenCalledWith(failure, "profile.photo.choose");

  await fireEvent.press(screen.getByRole("button", { name: "Choose photo" }));
  expect(await screen.findByText("Your photo")).toBeOnTheScreen();
  expect(screen.queryByRole("alert")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  expect(savePicture).not.toHaveBeenCalled();

  await fireEvent.changeText(screen.getByLabelText("Name"), "Alex");
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(savePicture).toHaveBeenCalledWith({ kind: "photo", uri: "file:///cache/me.jpg" });
  expect(await getLocalProfileName()).toBe("Alex");
});

it("rolls another painting for the profile picture, never the one already showing", async () => {
  // The first pick lands on the painting already showing in a list that includes it; the roll must skip it.
  jest.spyOn(Math, "random").mockReturnValue(0);
  await render(<WelcomeScreen />);
  await reachNamePage();
  await fireEvent.press(screen.getByRole("button", { name: "Random painting" }));
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1));
  expect(await settings.getSetting("local-profile-avatar")).toBe("rembrandt");
});

it("lets the confetti fall before closing, unless Reduce Motion is on", async () => {
  mockReduced = false;
  await render(<WelcomeScreen />);
  await reachNamePage();
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  await waitFor(async () => expect(await settings.getSetting("welcome-seen")).toBe("true"));
  expect(mockBack).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Random painting" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Change picture" })).toBeDisabled();
  expect(screen.getByLabelText("Name")).toBeDisabled();
  await waitFor(() => expect(mockBack).toHaveBeenCalledTimes(1), { timeout: 3000 });
});
