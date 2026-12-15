import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { ConvexError } from "convex/values";

import { chooseProfilePhoto, profilePhotoBytes } from "@/lib/social/profile-photo";

import { ProfileSetupScreen } from "./profile-setup-screen";

const mockCreate = jest.fn();
const mockSavePhoto = jest.fn();
const mockBack = jest.fn();
const mockDismissTo = jest.fn();
const mockReplace = jest.fn();
const mockRefresh = jest.fn();
const mockAnswerSafety = jest.fn();
let mockSession: {
  key: string;
  status: string;
  offline: boolean;
  safetyChecksAnswered?: boolean;
  refresh: () => void;
};
let mockSuggestion: string | null;
let mockTaken: Set<string>;
let mockMine: { username: string; name: string; photoUrl?: string } | undefined;
jest.mock("convex/react", () => ({
  useAction: (action: unknown) =>
    jest.requireActual("convex/server").getFunctionName(action) === "profiles:create" ? mockCreate : mockSavePhoto,
}));
jest.mock("expo-router", () => ({
  useRouter: () => ({ back: mockBack, dismissTo: mockDismissTo, replace: mockReplace }),
}));
jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ top: 0, bottom: 0, left: 0, right: 0 }),
  useSafeAreaFrame: () => ({ x: 0, y: 0, width: 750, height: 1334 }),
}));
jest.mock("@/lib/social/use-social-session", () => ({
  useSocialSession: () => mockSession,
}));
jest.mock("@/lib/social/use-social-query", () => ({
  useSocialQuery: (query: unknown, args: "skip" | { username?: string }) => {
    if (args === "skip") return { data: undefined, loading: false, refresh: jest.fn() };
    const name = jest.requireActual("convex/server").getFunctionName(query);
    const data =
      name === "profiles:suggestUsername"
        ? mockSuggestion
        : name === "profiles:usernameAvailable"
          ? !mockTaken.has(args.username!)
          : mockMine;
    return { data, loading: false, refresh: jest.fn() };
  },
}));
jest.mock("@/lib/account/local-profile", () => ({
  useLocalProfile: () => ({ loading: false, avatar: "great-wave" }),
}));
jest.mock("@/lib/account/safety-checks-answer", () => ({
  answerSafetyChecks: (...args: unknown[]) => mockAnswerSafety(...args),
}));
jest.mock("@/lib/social/profile-photo", () => ({
  chooseProfilePhoto: jest.fn(),
  profilePhotoBytes: jest.fn(),
  removeProfilePhotoDraft: jest.fn(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  mockSession = {
    key: "account:a",
    status: "profile-required",
    offline: false,
    safetyChecksAnswered: true,
    refresh: mockRefresh,
  };
  mockAnswerSafety.mockResolvedValue(undefined);
  mockSuggestion = "alex_morgan";
  mockTaken = new Set();
  mockMine = undefined;
  mockCreate.mockResolvedValue({});
  mockSavePhoto.mockResolvedValue({});
  jest.mocked(chooseProfilePhoto).mockResolvedValue("file:///profile.jpg");
  jest.mocked(profilePhotoBytes).mockResolvedValue(new ArrayBuffer(3));
});

async function continueTo(header: string) {
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("header", { name: header })).toBeOnTheScreen();
}

async function reachPhoto() {
  await screen.findByText("Username available");
  await continueTo("Your name");
  await continueTo("Your picture");
}

it("claims the suggested username on the first step, then keeps Apple’s name and adds a photo", async () => {
  await render(<ProfileSetupScreen suggestedName="Alex Morgan" />);
  expect(screen.getByText("Step 1 of 3")).toBeOnTheScreen();
  expect(screen.getByLabelText("Username")).toHaveDisplayValue("alex_morgan");
  await screen.findByText("Username available");
  await continueTo("Your name");
  expect(mockCreate).toHaveBeenCalledWith({ name: "Alex Morgan", username: "alex_morgan", avatar: "great-wave" });
  expect(screen.queryByRole("button", { name: "Back" })).toBeNull();
  expect(screen.getByLabelText("Name")).toHaveDisplayValue("Alex Morgan");
  await continueTo("Your picture");
  expect(mockSavePhoto).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Change picture" }));
  await fireEvent.press(screen.getByRole("button", { name: "Choose photo" }));
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await fireEvent.press(screen.getByRole("button", { name: "Save picture" }));
  expect(mockSavePhoto).toHaveBeenCalledWith({ name: "Alex Morgan", photo: new ArrayBuffer(3) });
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("header", { name: "Your profile is ready." })).toBeOnTheScreen();
  expect(screen.getByText("@alex_morgan")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Find friends" }));
  expect(mockDismissTo).toHaveBeenCalledWith("/people");
  expect(mockBack).not.toHaveBeenCalled();
});

it("keeps the person on the username step when the name is taken, then saves a typed display name", async () => {
  mockTaken = new Set(["alex"]);
  mockCreate.mockRejectedValueOnce(new ConvexError({ code: "username_taken" }));
  await render(<ProfileSetupScreen />);
  expect(screen.getByLabelText("Username")).toHaveDisplayValue("");
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  await fireEvent.changeText(screen.getByLabelText("Username"), "Alex");
  expect(await screen.findByText("That username is taken. Try another.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  await fireEvent.changeText(screen.getByLabelText("Username"), "alex_reads");
  await screen.findByText("Username available");
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("header", { name: "Your username" })).toBeOnTheScreen();
  expect(screen.getByRole("alert")).toHaveTextContent("That username is taken. Try another.");
  await fireEvent.changeText(screen.getByLabelText("Username"), "alex_reads_art");
  await screen.findByText("Username available");
  await continueTo("Your name");
  expect(mockCreate).toHaveBeenLastCalledWith({
    name: "alex_reads_art",
    username: "alex_reads_art",
    avatar: "great-wave",
  });
  expect(screen.getByLabelText("Name")).toHaveDisplayValue("");
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  await fireEvent.changeText(screen.getByLabelText("Name"), " Alex ");
  await continueTo("Your picture");
  expect(mockSavePhoto).toHaveBeenCalledWith({ name: "Alex" });
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("header", { name: "Your profile is ready." })).toBeOnTheScreen();
  expect(mockSavePhoto).toHaveBeenCalledTimes(1);
});

it("claims the username without Apple’s name when that name isn’t allowed, then asks about the name on its own step", async () => {
  mockSuggestion = null;
  mockSavePhoto.mockRejectedValueOnce(new ConvexError({ code: "profile_not_allowed" }));
  await render(<ProfileSetupScreen suggestedName="Artlog Fan" />);
  await fireEvent.changeText(screen.getByLabelText("Username"), "alex");
  await screen.findByText("Username available");
  await continueTo("Your name");
  expect(mockCreate).toHaveBeenCalledWith({ name: "alex", username: "alex", avatar: "great-wave" });
  expect(screen.getByLabelText("Name")).toHaveDisplayValue("Artlog Fan");
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "That name, username, or bio isn’t allowed. Try different words.",
  );
  await fireEvent.changeText(screen.getByLabelText("Name"), "Alex");
  await continueTo("Your picture");
  expect(mockSavePhoto).toHaveBeenLastCalledWith({ name: "Alex" });
});

it("keeps the profile when a photo upload fails and lets setup finish without it", async () => {
  mockSavePhoto.mockRejectedValueOnce(new Error("offline"));
  await render(<ProfileSetupScreen suggestedName="Alex Morgan" />);
  await reachPhoto();
  await fireEvent.press(screen.getByRole("button", { name: "Change picture" }));
  await fireEvent.press(screen.getByRole("button", { name: "Choose photo" }));
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await fireEvent.press(screen.getByRole("button", { name: "Save picture" }));
  expect(screen.getByRole("alert")).toHaveTextContent("The photo couldn’t upload. Try again or continue without it.");
  await fireEvent.press(screen.getByRole("button", { name: "Continue without photo" }));
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("header", { name: "Your profile is ready." })).toBeOnTheScreen();
});

it("saves a painting picked on the last step", async () => {
  await render(<ProfileSetupScreen suggestedName="Alex Morgan" />);
  await reachPhoto();
  await fireEvent.press(screen.getByRole("button", { name: "Change picture" }));
  await fireEvent.press(screen.getByRole("button", { name: "Senecio, Paul Klee" }));
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await fireEvent.press(screen.getByRole("button", { name: "Save picture" }));
  expect(mockSavePhoto).toHaveBeenCalledWith({ name: "Alex Morgan", avatar: "klee", photo: null });
  expect(screen.getByRole("header", { name: "Your profile is ready." })).toBeOnTheScreen();
});

it("waits for sign-in to finish before claiming a username and closes without a profile on Not Now", async () => {
  mockSession.status = "loading";
  const view = await render(<ProfileSetupScreen suggestedName="Alex Morgan" />);
  await screen.findByText("Username available");
  const claim = screen.getByRole("button", { name: "Continue" });
  expect(claim).toBeDisabled();
  expect(claim).toHaveAccessibilityValue({ text: "Finishing sign-in…" });
  mockSession = { ...mockSession, status: "profile-required" };
  await view.rerender(<ProfileSetupScreen suggestedName="Alex Morgan" />);
  expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
  await fireEvent.press(screen.getByRole("button", { name: "Not Now" }));
  expect(mockBack).toHaveBeenCalledTimes(1);
  expect(mockCreate).not.toHaveBeenCalled();
});

it.each([undefined, "friends"] as const)(
  "continues a visit share with audience %s after profile setup",
  async (audience) => {
    await render(<ProfileSetupScreen suggestedName="Alex Morgan" visitId="museum-visit" audience={audience} />);
    await reachPhoto();
    await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
    await fireEvent.press(screen.getByRole("button", { name: "Continue to sharing" }));
    expect(mockReplace).toHaveBeenCalledWith({
      pathname: "/visit-share/[visitId]",
      params: { visitId: "museum-visit", ...(audience ? { audience } : {}) },
    });
  },
);

it("shows an existing profile instead of asking for setup again", async () => {
  mockSession.status = "ready";
  mockMine = { username: "alex", name: "Alex Morgan" };
  await render(<ProfileSetupScreen />);
  expect(screen.getByRole("header", { name: "Your profile is ready." })).toBeOnTheScreen();
  expect(screen.getByText("@alex")).toBeOnTheScreen();
  expect(screen.queryByText("Step 1 of 3")).toBeNull();
});

it("keeps showing an existing profile when the connection drops", async () => {
  mockSession.status = "ready";
  mockMine = { username: "alex", name: "Alex Morgan" };
  const view = await render(<ProfileSetupScreen />);
  mockSession = { ...mockSession, status: "offline", offline: true };
  await view.rerender(<ProfileSetupScreen />);
  expect(screen.getByRole("header", { name: "Your profile is ready." })).toBeOnTheScreen();
  expect(screen.queryByRole("header", { name: "Your username" })).toBeNull();
});

it("keeps the steps going when the username saved but its reply was lost", async () => {
  mockCreate.mockRejectedValueOnce(new Error("Connection lost while action was in flight"));
  const view = await render(<ProfileSetupScreen suggestedName="Alex Morgan" />);
  await screen.findByText("Username available");
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Your username couldn’t be saved. Try again.");
  mockSession = { ...mockSession, status: "ready" };
  await view.rerender(<ProfileSetupScreen suggestedName="Alex Morgan" />);
  expect(screen.getByRole("header", { name: "Your name" })).toBeOnTheScreen();
  expect(screen.queryByRole("alert")).toBeNull();
  // The claim saved Apple's name, so an unchanged name moves on without saving it again.
  await continueTo("Your picture");
  expect(mockSavePhoto).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));
  expect(screen.getByRole("header", { name: "Your profile is ready." })).toBeOnTheScreen();
  expect(screen.getByText("@alex_morgan")).toBeOnTheScreen();
});

it("holds the name, picture and safety saves while offline and keeps Not Now available", async () => {
  mockSession.safetyChecksAnswered = false;
  const online = mockSession;
  const offline = { ...mockSession, status: "offline", offline: true };
  const view = await render(<ProfileSetupScreen suggestedName="Alex Morgan" />);
  const connect = async (session: typeof mockSession) => {
    mockSession = session;
    await view.rerender(<ProfileSetupScreen suggestedName="Alex Morgan" />);
  };
  await screen.findByText("Username available");
  await continueTo("Your name");
  await fireEvent.changeText(screen.getByLabelText("Name"), "Alex");
  await connect(offline);
  expect(screen.getByText("Connect to the internet to continue.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Continue" })).toBeDisabled();
  await fireEvent(screen.getByLabelText("Name"), "submitEditing");
  expect(mockSavePhoto).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Not Now" })).toBeEnabled();
  await connect(online);
  expect(screen.queryByText("Connect to the internet to continue.")).toBeNull();
  await continueTo("Your picture");
  await fireEvent.press(screen.getByRole("button", { name: "Change picture" }));
  await fireEvent.press(screen.getByRole("button", { name: "Senecio, Paul Klee" }));
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await connect(offline);
  expect(screen.getByText("Connect to the internet to continue.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Save picture" })).toBeDisabled();
  await connect(online);
  await fireEvent.press(screen.getByRole("button", { name: "Save picture" }));
  expect(screen.getByRole("header", { name: "Keep posts safe." })).toBeOnTheScreen();
  await connect(offline);
  expect(screen.getByText("Connect to the internet to continue.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Allow" })).toBeDisabled();
  expect(screen.getByRole("button", { name: "Don’t Allow" })).toBeDisabled();
  expect(mockAnswerSafety).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Not Now" }));
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it("goes back from the picture to the name and returns without saving the name again", async () => {
  await render(<ProfileSetupScreen suggestedName="Alex Morgan" />);
  await reachPhoto();
  await fireEvent.press(screen.getByRole("button", { name: "Back" }));
  expect(screen.getByRole("header", { name: "Your name" })).toBeOnTheScreen();
  expect(screen.getByText("Step 2 of 3")).toBeOnTheScreen();
  await continueTo("Your picture");
  expect(screen.getByText("Step 3 of 3")).toBeOnTheScreen();
  expect(mockSavePhoto).not.toHaveBeenCalled();
});

it.each([
  ["Allow", true],
  ["Don’t Allow", false],
] as const)("asks an account that hasn’t answered about safety checks last, then saves %s", async (label, enabled) => {
  mockSession.safetyChecksAnswered = false;
  await render(<ProfileSetupScreen suggestedName="Alex Morgan" />);
  expect(screen.getByText("Step 1 of 4")).toBeOnTheScreen();
  await reachPhoto();
  await continueTo("Keep posts safe.");
  expect(screen.getByText("Step 4 of 4")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: label }));
  expect(mockAnswerSafety).toHaveBeenCalledWith(enabled, true);
  expect(screen.getByRole("header", { name: "Your profile is ready." })).toBeOnTheScreen();
});

it("keeps the safety step while its answer saves and lets a failed save be retried", async () => {
  mockSession.safetyChecksAnswered = false;
  mockAnswerSafety.mockRejectedValueOnce(new Error("offline"));
  const view = await render(<ProfileSetupScreen suggestedName="Alex Morgan" />);
  await reachPhoto();
  await continueTo("Keep posts safe.");
  await fireEvent.press(screen.getByRole("button", { name: "Allow" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Your choice couldn’t be saved. Please try again.");
  let save = () => {};
  mockAnswerSafety.mockReturnValueOnce(
    new Promise<void>((resolve) => {
      save = resolve;
    }),
  );
  await fireEvent.press(screen.getByRole("button", { name: "Allow" }));
  // The account reports the answer before the save resolves; the step count must not shrink under the person.
  mockSession = { ...mockSession, safetyChecksAnswered: true };
  await view.rerender(<ProfileSetupScreen suggestedName="Alex Morgan" />);
  expect(screen.getByText("Step 4 of 4")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Don’t Allow" })).toBeDisabled();
  await act(async () => save());
  expect(screen.getByRole("header", { name: "Your profile is ready." })).toBeOnTheScreen();
});
