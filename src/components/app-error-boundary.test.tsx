import { fireEvent, render, screen } from "@testing-library/react-native";

import { reportError } from "@/lib/observability";

import { AppErrorBoundary } from "./app-error-boundary";

jest.mock("@/lib/observability", () => ({
  reportError: jest.fn(),
  addBreadcrumb: jest.fn(),
}));
let mockCompatibility = { loading: false, updateRequired: false };
jest.mock("@/lib/use-app-compatibility", () => ({ useAppCompatibility: () => mockCompatibility }));
jest.mock("@/components/collection/gallery-button", () => {
  const { Pressable, Text } = jest.requireActual("react-native");
  return {
    GalleryButton: ({ label, onPress }: { label: string; onPress: () => void }) => (
      <Pressable accessibilityRole="button" onPress={onPress}>
        <Text>{label}</Text>
      </Pressable>
    ),
  };
});

beforeEach(() => {
  jest.clearAllMocks();
  mockCompatibility = { loading: false, updateRequired: false };
});

it("reports a screen crash and lets the visitor retry without exposing raw error details", async () => {
  const error = new Error("internal query and private arguments");
  const retry = jest.fn().mockResolvedValue(undefined);
  const view = await render(<AppErrorBoundary error={error} retry={retry} />);
  expect(reportError).toHaveBeenCalledWith(error, "app.render", { alwaysReport: "all" });
  expect(screen.getByRole("alert")).toHaveTextContent("Artlog could not open this screen");
  expect(screen.queryByText(error.message)).toBeNull();
  await view.rerender(<AppErrorBoundary error={error} retry={retry} />);
  expect(reportError).toHaveBeenCalledTimes(1);
  await fireEvent.press(screen.getByRole("button", { name: "Retry" }));
  expect(retry).toHaveBeenCalledTimes(1);
});

it("shows the update screen instead of the crash when the build is no longer supported", async () => {
  mockCompatibility = { loading: false, updateRequired: true };
  await render(<AppErrorBoundary error={new Error("accounts:me not found")} retry={jest.fn()} />);
  expect(screen.getByRole("header", { name: "Update the app to continue." })).toBeOnTheScreen();
  expect(screen.queryByText("Artlog could not open this screen")).toBeNull();
  expect(reportError).not.toHaveBeenCalled();
});

it("waits for the update check before showing or reporting the crash", async () => {
  mockCompatibility = { loading: true, updateRequired: false };
  const error = new Error("accounts:me not found");
  const view = await render(<AppErrorBoundary error={error} retry={jest.fn()} />);
  expect(screen.getByRole("progressbar", { name: "Opening Artlog" })).toBeOnTheScreen();
  expect(reportError).not.toHaveBeenCalled();
  mockCompatibility = { loading: false, updateRequired: false };
  await view.rerender(<AppErrorBoundary error={error} retry={jest.fn()} />);
  expect(screen.getByRole("alert")).toHaveTextContent("Artlog could not open this screen");
  expect(reportError).toHaveBeenCalledWith(error, "app.render", { alwaysReport: "all" });
});
