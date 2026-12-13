import { act, fireEvent, render, screen } from "@testing-library/react-native";
import { useEffect } from "react";
import { Button, Text } from "react-native";

import { deleteAllLocalData } from "@/db/repos/local-data";
import * as savedWorks from "@/db/repos/saved-works";
import { setSetting } from "@/db/repos/settings";
import { anonymousOwner, initializeOwner, switchOwner } from "@/lib/account/owner-store";
import { setMeasurementUnits } from "@/lib/settings/measurement-units";
import { useMeasurementUnits } from "@/lib/settings/use-measurement-units";

import { useWidgetCollection, WidgetProvider } from "./widget-provider";
import { widgetSettingsKey } from "./widget-settings";
import { clearWidgetCollection, writeWidgetManifest } from "./widget-storage";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("expo-sqlite", () => ({ addDatabaseChangeListener: () => ({ remove() {} }) }));
jest.mock("expo-localization", () => ({ getLocales: () => [{ measurementSystem: "metric" }] }));
jest.mock("./widget-storage", () => ({
  clearWidgetCollection: jest.fn(),
  prepareWidgetArtwork: jest.fn(async () => undefined),
  prepareWidgetFont: jest.fn(async () => {}),
  pruneWidgetImages: jest.fn(),
  writeWidgetManifest: jest.fn(),
}));

const screenMounts = jest.fn();
function OpenScreen() {
  const { owner, preferences, error, retry } = useWidgetCollection();
  const { units } = useMeasurementUnits();
  useEffect(() => {
    screenMounts();
  }, []);
  return (
    <>
      <Text>{`Widget owner: ${owner}`}</Text>
      <Text>{preferences.color}</Text>
      <Text>{units}</Text>
      {error && <Button title="Retry" onPress={retry} />}
    </>
  );
}

function openScreen() {
  return render(
    <WidgetProvider>
      <OpenScreen />
    </WidgetProvider>,
  );
}

function failNextRead() {
  const query = savedWorks.listSavedWorks();
  jest.spyOn(query, "execute").mockRejectedValueOnce(new Error("Local read failed"));
  jest.spyOn(savedWorks, "listSavedWorks").mockReturnValueOnce(query);
}

beforeEach(() => {
  jest.restoreAllMocks();
  jest.clearAllMocks();
  deleteAllLocalData();
  initializeOwner("test-installation");
});

it("keeps screens mounted and publishes only after the new owner's queries load", async () => {
  await setSetting(widgetSettingsKey("account:alex"), JSON.stringify({ color: "sage" }));
  await openScreen();
  expect(screen.getByText(`Widget owner: ${anonymousOwner()}`)).toBeOnTheScreen();
  expect(screen.getByText("paper")).toBeOnTheScreen();
  jest.mocked(writeWidgetManifest).mockClear();

  await act(() => switchOwner("account:alex"));

  expect(screen.getByText("Widget owner: account:alex")).toBeOnTheScreen();
  expect(screen.getByText("sage")).toBeOnTheScreen();
  expect(screenMounts).toHaveBeenCalledTimes(1);
  expect(clearWidgetCollection).toHaveBeenCalledTimes(1);
  expect(writeWidgetManifest).toHaveBeenCalledTimes(1);
});

it("publishes for the new owner after a guest query failed", async () => {
  failNextRead();
  await openScreen();
  expect(screen.getByText("Retry")).toBeOnTheScreen();
  expect(writeWidgetManifest).not.toHaveBeenCalled();

  await act(() => switchOwner("account:alex"));

  expect(screen.queryByText("Retry")).toBeNull();
  expect(writeWidgetManifest).toHaveBeenCalledTimes(1);
  expect(screenMounts).toHaveBeenCalledTimes(1);
});

it("retries a failed read without closing the screen", async () => {
  failNextRead();
  await openScreen();

  await fireEvent.press(screen.getByText("Retry"));

  expect(screen.queryByText("Retry")).toBeNull();
  expect(writeWidgetManifest).toHaveBeenCalledTimes(1);
  expect(screenMounts).toHaveBeenCalledTimes(1);
});

it("reloads installation preferences when local data is erased", async () => {
  await setMeasurementUnits("imperial");
  await openScreen();
  expect(screen.getByText("imperial")).toBeOnTheScreen();

  await act(() => {
    deleteAllLocalData();
    initializeOwner("fresh-installation");
  });

  expect(screen.getByText("metric")).toBeOnTheScreen();
});
