import { act, render, waitFor } from "@testing-library/react-native";

import { getSetting, removeSetting, setSetting } from "@/db/repos/settings";
import { useIntroduction } from "@/lib/account/introduction";
import { anonymousOwner, initializeOwner, switchOwner } from "@/lib/account/owner-store";

import { WelcomePrompt } from "./welcome-prompt";

const mockPush = jest.fn();
const mockRouter = { push: mockPush };
let mockActive = true;
let mockSegments = ["(tabs)"];
jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("@/hooks/use-screen-active", () => ({
  useScreenActive: () => mockActive,
}));
jest.mock("expo-router", () => ({ useRouter: () => mockRouter, useSegments: () => mockSegments }));
let mockJudgesDemo = false;
jest.mock("@/lib/judges-demo", () => ({ isJudgesDemo: () => mockJudgesDemo }));
let installs = 0;
beforeEach(async () => {
  jest.clearAllMocks();
  mockActive = true;
  mockSegments = ["(tabs)"];
  mockJudgesDemo = false;
  await removeSetting("welcome-seen");
  await removeSetting("local-profile-name");
  // Each test is a fresh install, which reads the welcome-seen flag again.
  initializeOwner(`install-${++installs}`);
});

/** The venue gate tracks the welcome on screen, as the root layout's resolver does. */
function VenueGate() {
  useIntroduction();
  return null;
}

it("returns to onboarding on relaunch until the welcome is finished", async () => {
  const first = await render(<WelcomePrompt />);
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/welcome"));
  expect(await getSetting("welcome-seen")).toBeUndefined();
  await first.unmount();
  await render(<WelcomePrompt />);
  await waitFor(() => expect(mockPush).toHaveBeenCalledTimes(2));
});

it("does not repeat completed onboarding for a guest who left the name blank", async () => {
  await setSetting("welcome-seen", "true");
  await render(<WelcomePrompt />);
  await act(async () => {});
  expect(mockPush).not.toHaveBeenCalled();
});

it("never opens the welcome in the judges' demo build", async () => {
  mockJudgesDemo = true;
  await render(<WelcomePrompt />);
  await act(async () => {});
  expect(mockPush).not.toHaveBeenCalled();
});

it("waits for the active Home screen", async () => {
  mockActive = false;
  const view = await render(<WelcomePrompt />);
  expect(mockPush).not.toHaveBeenCalled();
  mockActive = true;
  await view.rerender(<WelcomePrompt />);
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/welcome"));
});

it("onboards a signed-in account that has not finished the welcome", async () => {
  switchOwner("account:existing");
  await render(<WelcomePrompt />);
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/welcome"));
});

it("does not repeat the welcome for an account that finished it", async () => {
  await setSetting("welcome-seen", "true");
  switchOwner("account:existing");
  await render(<WelcomePrompt />);
  await act(async () => {});
  expect(mockPush).not.toHaveBeenCalled();
});

it("stays closed after signing out, and reopens for the fresh owner after local data is erased", async () => {
  await setSetting("welcome-seen", "true");
  switchOwner("account:existing");
  await render(<WelcomePrompt />);
  await act(async () => {});
  await act(() => switchOwner(anonymousOwner()));
  await act(async () => {});
  expect(mockPush).not.toHaveBeenCalled();
  await removeSetting("welcome-seen");
  await act(() => initializeOwner("erased"));
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/welcome"));
});

it("does not reopen the welcome in the same launch when a sign-in follows a welcome that closed without saving", async () => {
  const tree = () => (
    <>
      <VenueGate />
      <WelcomePrompt />
    </>
  );
  const view = await render(tree());
  await waitFor(() => expect(mockPush).toHaveBeenCalledWith("/welcome"));
  mockActive = false;
  mockSegments = ["welcome"];
  await view.rerender(tree());
  mockActive = true;
  mockSegments = ["(tabs)"];
  await view.rerender(tree());
  expect(await getSetting("welcome-seen")).toBeUndefined();
  await act(() => switchOwner("account:existing"));
  await act(async () => {});
  expect(mockPush).toHaveBeenCalledTimes(1);
});
