import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { ConvexError } from "convex/values";

import { switchOwner } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";
import { chooseProfilePhoto, profilePhotoBytes } from "@/lib/social/profile-photo";

import { ProfileForm } from "./profile-form";

const mockCreate = jest.fn();
const mockSavePhoto = jest.fn();
jest.mock("convex/react", () => ({
  useAction: (action: unknown) =>
    jest.requireActual("convex/server").getFunctionName(action) === "profiles:create" ? mockCreate : mockSavePhoto,
}));
let mockProfileId: string | undefined;
let mockUsernameAvailable = true;
jest.mock("@/lib/social/use-social-session", () => ({
  useSocialSession: () => ({ key: "account:a", profileId: mockProfileId }),
}));
jest.mock("@/lib/social/use-social-query", () => ({
  useSocialQuery: (query: unknown, args: unknown) => ({
    data:
      jest.requireActual("convex/server").getFunctionName(query) === "profiles:mine"
        ? args === "skip"
          ? undefined
          : { profileId: mockProfileId, username: "alex", name: "Alex", avatar: "great-wave" }
        : mockUsernameAvailable,
  }),
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
jest.mock("@/lib/account/local-profile", () => ({
  useLocalProfile: () => ({ loading: false, avatar: "great-wave" }),
}));
jest.mock("@/lib/social/profile-photo", () => ({
  chooseProfilePhoto: jest.fn(),
  profilePhotoBytes: jest.fn(),
  removeProfilePhotoDraft: jest.fn(),
}));

beforeEach(() => {
  jest.clearAllMocks();
  switchOwner("account:a", "scope-a");
  mockProfileId = undefined;
  mockUsernameAvailable = true;
  mockCreate.mockImplementation(async (input) => input);
  mockSavePhoto.mockResolvedValue({});
  jest.mocked(chooseProfilePhoto).mockResolvedValue("file:///profile.jpg");
  jest.mocked(profilePhotoBytes).mockResolvedValue(new ArrayBuffer(3));
});
const form = (onCreated: () => void) => <ProfileForm introduction="Create your profile." onCreated={onCreated} />;
async function prepare(onCreated = jest.fn()) {
  await render(form(onCreated));
  await fireEvent.changeText(screen.getByLabelText("Name"), " Alex ");
  await fireEvent.changeText(screen.getByLabelText("Username"), "alex");
  await screen.findByText("Username available");
  await fireEvent.press(screen.getByRole("button", { name: "Change picture" }));
  await fireEvent.press(screen.getByRole("button", { name: "Choose photo" }));
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  return onCreated;
}

it("waits for the username's availability check before creating the profile", async () => {
  await render(form(jest.fn()));
  await fireEvent.changeText(screen.getByLabelText("Name"), "Alex");
  await fireEvent.changeText(screen.getByLabelText("Username"), "alex");
  expect(screen.getByText("Checking username…")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Create public profile" })).toBeDisabled();
  expect(await screen.findByText("Username available")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Create public profile" })).toBeEnabled();
});

it("creates the profile before uploading its selected photo and completing setup", async () => {
  const onCreated = await prepare();
  await fireEvent.press(screen.getByRole("button", { name: "Create public profile" }));
  // The guest's painting stays behind the photo as the profile's fallback.
  expect(mockCreate).toHaveBeenCalledWith({
    name: "Alex",
    username: "alex",
    bio: "",
    avatar: "great-wave",
  });
  expect(mockSavePhoto).toHaveBeenCalledWith({
    name: "Alex",
    photo: new ArrayBuffer(3),
  });
  expect(mockCreate.mock.invocationCallOrder[0]).toBeLessThan(mockSavePhoto.mock.invocationCallOrder[0]);
  expect(onCreated).toHaveBeenCalledTimes(1);
});

it("retries a failed photo upload without creating the profile twice", async () => {
  mockSavePhoto.mockRejectedValueOnce(new Error("offline"));
  const onCreated = await prepare();
  await fireEvent.press(screen.getByRole("button", { name: "Create public profile" }));
  expect(screen.getByRole("button", { name: "Continue without photo" })).toBeOnTheScreen();
  expect(screen.getByText("Username saved")).toBeOnTheScreen();
  expect(screen.getByLabelText("Username")).toBeDisabled();
  expect(onCreated).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(mockSavePhoto).toHaveBeenCalledTimes(2);
  expect(mockSavePhoto).toHaveBeenLastCalledWith({ name: "Alex", photo: new ArrayBuffer(3) });
  expect(onCreated).toHaveBeenCalledTimes(1);
});

it("keeps entered profile details when a username is taken", async () => {
  mockCreate.mockRejectedValueOnce(new ConvexError({ code: "username_taken" }));
  const onCreated = await prepare();
  await fireEvent.press(screen.getByRole("button", { name: "Create public profile" }));
  expect(screen.getByText("That username is already taken.")).toBeOnTheScreen();
  expect(screen.getByLabelText("Name")).toHaveDisplayValue(" Alex ");
  expect(screen.getByLabelText("Username")).toHaveDisplayValue("alex");
  expect(screen.getByRole("button", { name: "Try again" })).toBeEnabled();
  expect(onCreated).not.toHaveBeenCalled();
});

it("does not create or upload into another account after preparing the photo", async () => {
  const { promise, resolve: finish } = Promise.withResolvers<ArrayBuffer>();
  jest.mocked(profilePhotoBytes).mockReturnValue(promise);
  const onCreated = await prepare();
  await fireEvent.press(screen.getByRole("button", { name: "Create public profile" }));
  await act(() => switchOwner("account:b", "scope-b"));
  await act(() => finish(new ArrayBuffer(3)));
  expect(mockCreate).not.toHaveBeenCalled();
  expect(mockSavePhoto).not.toHaveBeenCalled();
  expect(onCreated).not.toHaveBeenCalled();
  // The other account starts from a blank form rather than one stuck mid-submit.
  expect(screen.getByLabelText("Name")).toBeEnabled();
  expect(screen.getByLabelText("Name")).toHaveDisplayValue("");
});

it("asks for another picture when the photo can't be read and keeps the form open", async () => {
  const unreadable = new Error("missing file");
  jest.mocked(profilePhotoBytes).mockRejectedValue(unreadable);
  const onCreated = await prepare();
  await fireEvent.press(screen.getByRole("button", { name: "Create public profile" }));
  expect(reportError).toHaveBeenCalledWith(unreadable, "profile.photo.read");
  expect(mockCreate).not.toHaveBeenCalled();
  expect(screen.getByRole("alert")).toHaveTextContent(
    "Your photo couldn’t be read. Choose another picture and try again.",
  );
  expect(screen.getByLabelText("Name")).toBeEnabled();
  expect(screen.getByLabelText("Username")).toBeEnabled();
  expect(screen.queryByRole("button", { name: "Continue without photo" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Change picture" }));
  await fireEvent.press(screen.getByRole("button", { name: "Senecio, Paul Klee" }));
  await fireEvent.press(screen.getByRole("button", { name: "Save" }));
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(mockCreate).toHaveBeenCalledWith({ name: "Alex", username: "alex", bio: "", avatar: "klee" });
  expect(mockSavePhoto).not.toHaveBeenCalled();
  expect(onCreated).toHaveBeenCalledTimes(1);
});

it("continues without uploading a draft over a profile created on another device", async () => {
  mockCreate.mockResolvedValueOnce({ username: "other", name: "Other name", avatar: "klee" });
  const onCreated = await prepare();
  await fireEvent.press(screen.getByRole("button", { name: "Create public profile" }));
  expect(screen.getByText(/Your username is @other/)).toBeOnTheScreen();
  expect(onCreated).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Continue without changes" }));
  expect(mockSavePhoto).not.toHaveBeenCalled();
  expect(onCreated).toHaveBeenCalledTimes(1);
});

it("keeps edits made after a lost reply editable and saves them only on request", async () => {
  mockCreate.mockRejectedValueOnce(new Error("Connection lost while action was in flight"));
  const onCreated = await prepare();
  await fireEvent.press(screen.getByRole("button", { name: "Create public profile" }));
  await fireEvent.changeText(screen.getByLabelText("Name"), "");
  await fireEvent.changeText(screen.getByLabelText("Username"), "alex_new");
  await fireEvent.changeText(screen.getByLabelText("Bio"), "New bio");
  mockProfileId = "profile-a";
  await screen.rerender(form(onCreated));
  expect(screen.getByLabelText("Name")).toBeEnabled();
  expect(screen.queryByText("Username saved")).toBeNull();
  expect(screen.getByRole("button", { name: "Continue without changes" })).toBeEnabled();
  expect(mockSavePhoto).not.toHaveBeenCalled();
  await fireEvent.changeText(screen.getByLabelText("Name"), "New name");
  await screen.findByText("Username available");
  await fireEvent.press(screen.getByRole("button", { name: "Save changes" }));
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(mockSavePhoto).toHaveBeenCalledWith({
    name: "New name",
    username: "alex_new",
    bio: "New bio",
    photo: new ArrayBuffer(3),
  });
  expect(onCreated).toHaveBeenCalledTimes(1);
});

it("finishes setup when a create's reply is lost after the profile was made", async () => {
  mockCreate.mockRejectedValueOnce(new Error("Connection lost while action was in flight"));
  const onCreated = await prepare();
  await fireEvent.press(screen.getByRole("button", { name: "Create public profile" }));
  expect(screen.getByText(/could not be created/)).toBeOnTheScreen();
  // The committed profile holds the username, then shows on the account.
  mockUsernameAvailable = false;
  await screen.rerender(form(onCreated));
  expect(await screen.findByText("That username is taken. Try another.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Try again" })).toBeDisabled();
  mockProfileId = "profile-a";
  await screen.rerender(form(onCreated));
  expect(screen.getByText("Username saved")).toBeOnTheScreen();
  expect(screen.queryByText(/could not be created/)).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Save changes" }));
  expect(mockCreate).toHaveBeenCalledTimes(1);
  expect(mockSavePhoto).toHaveBeenCalledWith({ name: "Alex", photo: new ArrayBuffer(3) });
  expect(onCreated).toHaveBeenCalledTimes(1);
});
