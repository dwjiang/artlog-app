import { act, fireEvent, render, renderHook, screen, waitFor } from "@testing-library/react-native";
import { getPermissionsAsync } from "expo-media-library";

import * as settings from "@/db/repos/settings";
import { getSaveToPhotos } from "@/lib/settings/save-to-photos";
import { dismissToast, useToast } from "@/lib/ui/toast";

import { PhotoLibraryPreference } from "./photo-library-preference";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
let mockScreenActive = true;
jest.mock("@/hooks/use-screen-active", () => ({ useScreenActive: () => mockScreenActive }));

beforeEach(() => {
  mockScreenActive = true;
  dismissToast();
  return settings.removeSetting("save-originals-to-photos");
});
afterEach(() => jest.restoreAllMocks());

it("saves originals to Photos by default and remembers turning it off", async () => {
  await render(<PhotoLibraryPreference />);
  const toggle = await screen.findByRole("switch", { name: "Save to Photos" });
  expect(toggle).toBeChecked();
  expect(screen.getByText(/full-size photos you took with Artlog go to your photo library/)).toBeOnTheScreen();

  await fireEvent.press(toggle);

  expect(screen.getByRole("switch", { name: "Save to Photos" })).not.toBeChecked();
  await waitFor(async () => expect(await getSaveToPhotos()).toBe(false));
});

it("explains where to allow Photos access after it was declined", async () => {
  jest.mocked(getPermissionsAsync).mockResolvedValueOnce({ status: "denied", granted: false } as never);

  await render(<PhotoLibraryPreference />);

  expect(await screen.findByText(/Allow it in the Settings app under Privacy & Security > Photos/)).toBeOnTheScreen();
});

it("updates the Photos access warning when the person comes back from the Settings app", async () => {
  jest.mocked(getPermissionsAsync).mockResolvedValueOnce({ status: "denied", granted: false } as never);
  const view = await render(<PhotoLibraryPreference />);
  expect(await screen.findByText(/Allow it in the Settings app/)).toBeOnTheScreen();
  mockScreenActive = false;
  await view.rerender(<PhotoLibraryPreference />);
  jest.mocked(getPermissionsAsync).mockResolvedValueOnce({ status: "granted", granted: true } as never);
  mockScreenActive = true;
  await view.rerender(<PhotoLibraryPreference />);
  expect(await screen.findByText(/full-size photos you took with Artlog go to your photo library/)).toBeOnTheScreen();
  expect(screen.queryByText(/Allow it in the Settings app/)).toBeNull();
});

it("restores the previous setting after a failed write and offers a toast retry", async () => {
  const toast = await renderHook(useToast);
  await render(<PhotoLibraryPreference />);
  const toggle = await screen.findByRole("switch", { name: "Save to Photos" });
  jest.spyOn(settings, "setSetting").mockRejectedValueOnce(new Error("Disk full"));
  await fireEvent.press(toggle);
  expect(screen.getByRole("switch", { name: "Save to Photos" })).toBeChecked();
  expect(toast.result.current).toMatchObject({
    message: "Couldn’t save the Save to Photos setting.",
    action: { label: "Retry" },
  });
  await act(() => toast.result.current?.action?.onPress());
  await waitFor(async () => expect(await getSaveToPhotos()).toBe(false));
});

it("saves a choice after the preference fails to load, and keeps asking for one until a save lands", async () => {
  jest.spyOn(settings, "getSetting").mockRejectedValueOnce(new Error("Read failed"));
  await render(<PhotoLibraryPreference />);
  const message = "The preference could not load. Turn it on or off to try again.";
  expect(await screen.findByText(message)).toBeOnTheScreen();
  jest.spyOn(settings, "setSetting").mockRejectedValueOnce(new Error("Disk full"));
  await fireEvent.press(screen.getByRole("switch", { name: "Save to Photos" }));
  expect(screen.getByRole("switch", { name: "Save to Photos" })).toBeChecked();
  expect(screen.getByText(message)).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("switch", { name: "Save to Photos" }));
  expect(screen.getByRole("switch", { name: "Save to Photos" })).not.toBeChecked();
  await waitFor(async () => expect(await getSaveToPhotos()).toBe(false));
  expect(screen.queryByText(message)).toBeNull();
  expect(screen.getByText(/full-size photos you took with Artlog go to your photo library/)).toBeOnTheScreen();
});
