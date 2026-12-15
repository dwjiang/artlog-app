import { fireEvent, render, screen, waitFor } from "@testing-library/react-native";
import * as Notifications from "expo-notifications";
import { router } from "expo-router";

import { db } from "@/db/client";
import { getSetting } from "@/db/repos/settings";
import { settings } from "@/db/schema";

import { NotificationsOfferSheet } from "./notifications-offer-sheet";

let mockParams: { ask?: string };
jest.mock("@/db/client", () => ({ db: jest.requireActual("@/db/test-db").createTestDatabase() }));
jest.mock("expo-router", () => ({ router: { back: jest.fn() }, useLocalSearchParams: () => mockParams }));

beforeEach(async () => {
  mockParams = {};
  await db.delete(settings);
});

afterEach(() => jest.clearAllMocks());

it("leads only to the iOS prompt, then closes", async () => {
  await render(<NotificationsOfferSheet />);
  expect(screen.getByRole("image", { name: "Notification permission" })).toBeOnTheScreen();
  expect(screen.getByRole("header", { name: "Hear back from friends." })).toBeOnTheScreen();
  expect(screen.getByText("Choose which in Settings.")).toBeOnTheScreen();
  // App Review rejects pre-prompts that say "Allow" or offer a way past the iPhone prompt.
  expect(screen.getAllByRole("button").map((button) => button.props.accessibilityLabel)).toEqual(["Continue"]);

  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));

  expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(router.back).toHaveBeenCalled());
});

it("records the offer once it appears, so it is not offered again", async () => {
  expect(await getSetting("notifications-offered")).toBeUndefined();

  await render(<NotificationsOfferSheet />);

  await waitFor(async () => expect(await getSetting("notifications-offered")).toBe("1"));
});

it("explains show reminders when Want to see raised the offer", async () => {
  mockParams = { ask: "exhibitionReminders" };
  await render(<NotificationsOfferSheet />);
  expect(screen.getByRole("header", { name: "Get show reminders." })).toBeOnTheScreen();
  expect(screen.getByText("Reminds you when a saved show opens and a week before it closes.")).toBeOnTheScreen();
  expect(screen.queryByRole("header", { name: "Hear back from friends." })).toBeNull();
  expect(screen.getAllByRole("button").map((button) => button.props.accessibilityLabel)).toEqual(["Continue"]);

  await fireEvent.press(screen.getByRole("button", { name: "Continue" }));

  expect(Notifications.requestPermissionsAsync).toHaveBeenCalledTimes(1);
  await waitFor(() => expect(router.back).toHaveBeenCalled());
});
