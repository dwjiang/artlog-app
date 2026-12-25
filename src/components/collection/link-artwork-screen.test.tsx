import { fireEvent, render, screen } from "@testing-library/react-native";

import { LinkArtworkScreen } from "./link-artwork-screen";

jest.mock("react-native-safe-area-context", () => ({
  useSafeAreaInsets: () => ({ bottom: 0, left: 0, right: 0 }),
}));
const mockPush = jest.fn();
const mockDismiss = jest.fn();
const mockBack = jest.fn();
const mockLink = jest.fn();
const mockToast = jest.fn();
const mockErrorToast = jest.fn();
let mockFocused = true;
jest.mock("@/lib/ui/toast", () => ({
  showToast: (...args: unknown[]) => mockToast(...args),
  showErrorToast: (...args: unknown[]) => mockErrorToast(...args),
}));
let mockWorks: object[];
let mockVisits: object[];
let mockParams: { savedId?: string; visitId?: string };
jest.mock("@/lib/account/owner-store", () => ({
  useLocalOwner: () => "device:guest",
}));
jest.mock("@/db/repos/artwork-album", () => ({
  selectArtworkEncounters: () => [],
  linkArtworkVisits: (...args: unknown[]) => mockLink(...args),
  linkArtworksVisit: (...args: unknown[]) => mockLink(...args),
}));
jest.mock("@/db/repos/saved-works", () => ({ listSavedWorks: () => mockWorks }));
jest.mock("@/db/repos/visits", () => ({ listVisits: () => mockVisits }));
const garden = { owner: "device:guest", localId: "garden", title: "Garden", artist: "Monet", cropPath: "garden.jpg" };
const night = { owner: "device:guest", localId: "night", title: "Night", artist: "Van Gogh", cropPath: "night.jpg" };
const paris = { owner: "device:guest", localId: "paris", venueName: "Musée d’Orsay", visitedOn: "2026-09-01" };
jest.mock("@/db/use-live-query", () => ({
  useLiveQuery: (data: unknown) => ({ data, updatedAt: new Date() }),
}));
jest.mock("./saved-work-image", () => ({
  SavedWorkImage: ({ title }: { title: string }) => {
    const { View } = jest.requireActual("react-native");
    return <View accessibilityRole="image" accessibilityLabel={title} />;
  },
}));
jest.mock("expo-router", () => ({
  router: {
    navigate: (...args: unknown[]) => mockPush(...args),
    push: (...args: unknown[]) => mockPush(...args),
    dismissTo: (...args: unknown[]) => mockDismiss(...args),
    back: () => mockBack(),
  },
  useLocalSearchParams: () => mockParams,
  useNavigation: () => ({ isFocused: () => mockFocused }),
  Stack: {
    Screen: () => null,
    SearchBar: ({ placeholder, onChangeText }: { placeholder: string; onChangeText: (event: unknown) => void }) => {
      const { TextInput } = jest.requireActual("react-native");
      return (
        <TextInput
          accessibilityLabel={placeholder}
          onChangeText={(text: string) => onChangeText({ nativeEvent: { text } })}
        />
      );
    },
  },
}));
beforeEach(() => {
  jest.clearAllMocks();
  mockFocused = true;
  mockWorks = [garden, night];
  mockVisits = [paris];
  mockParams = { savedId: "garden" };
});

it("keeps new-visit creation available even when the search has no matching visits", async () => {
  await render(<LinkArtworkScreen />);
  await fireEvent.changeText(screen.getByLabelText("Search visits"), "missing");
  expect(screen.queryByRole("button", { name: "Link Musée d’Orsay" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Add a new visit" }));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/visit-create",
    params: { savedId: "garden" },
  });
  expect(mockLink).not.toHaveBeenCalled();
});

it("searches artworks by artist and title, shows their photos, and returns in the linked visit context", async () => {
  mockParams = { visitId: "paris" };
  await render(<LinkArtworkScreen />);
  await fireEvent.changeText(screen.getByLabelText("Search artworks"), "monet garden");
  expect(screen.getByLabelText("Garden")).toBeOnTheScreen();
  expect(screen.queryByRole("checkbox", { name: "Select Night" })).toBeNull();
  await fireEvent.press(screen.getByRole("checkbox", { name: "Select Garden" }));
  expect(mockLink).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Link 1 artwork" }));
  expect(mockLink).toHaveBeenCalledWith(["garden"], "paris", "device:guest");
  expect(mockDismiss).toHaveBeenCalledWith({
    pathname: "/journal/[visitId]",
    params: { visitId: "paris" },
  });
});

it("carries the chosen visit from an empty artwork picker into Scan", async () => {
  mockWorks = [];
  mockParams = { visitId: "paris" };
  await render(<LinkArtworkScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Scan artwork" }));
  expect(mockDismiss).toHaveBeenCalledWith({
    pathname: "/scan",
    params: { visitId: "paris" },
  });
  expect(mockLink).not.toHaveBeenCalled();
});

it("creates a visit for the selected artwork when no visits exist", async () => {
  mockVisits = [];
  await render(<LinkArtworkScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Add visit" }));
  expect(mockPush).toHaveBeenCalledWith({
    pathname: "/visit-create",
    params: { savedId: "garden" },
  });
});

it("links multiple selected artworks only after confirmation", async () => {
  mockParams = { visitId: "paris" };
  await render(<LinkArtworkScreen />);
  await fireEvent.press(screen.getByRole("checkbox", { name: "Select Garden" }));
  await fireEvent.press(screen.getByRole("checkbox", { name: "Select Night" }));
  expect(screen.getByRole("checkbox", { name: "Select Garden" })).toBeChecked();
  expect(mockLink).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByRole("button", { name: "Link 2 artworks" }));
  expect(mockLink).toHaveBeenCalledWith(["garden", "night"], "paris", "device:guest");
});

it("links the selected visits to the artwork in one batch and names a single visit in the singular", async () => {
  await render(<LinkArtworkScreen />);
  await fireEvent.press(screen.getByRole("checkbox", { name: "Select Musée d’Orsay" }));
  await fireEvent.press(screen.getByRole("button", { name: "Link 1 visit" }));
  expect(mockLink).toHaveBeenCalledWith("garden", ["paris"], "device:guest");
  expect(mockToast).toHaveBeenCalledWith("1 visit linked.");
  expect(mockDismiss).toHaveBeenCalledWith({
    pathname: "/saved/[savedId]",
    params: { savedId: "garden" },
  });
});

it("links from a late Retry without moving the person off the screen they went on to", async () => {
  mockLink.mockImplementationOnce(() => {
    throw new Error("Write failed");
  });
  const view = await render(<LinkArtworkScreen />);
  await fireEvent.press(screen.getByRole("checkbox", { name: "Select Musée d’Orsay" }));
  await fireEvent.press(screen.getByRole("button", { name: "Link 1 visit" }));
  const [message, retry] = mockErrorToast.mock.lastCall as [string, () => void];
  expect(message).toBe("Couldn’t link your selection.");
  mockFocused = false;
  await view.unmount();
  retry();
  expect(mockLink).toHaveBeenCalledTimes(2);
  expect(mockToast).toHaveBeenCalledWith("1 visit linked.");
  expect(mockDismiss).not.toHaveBeenCalled();
});

it.each([
  { case: "a removed visit", params: { visitId: "gone" } },
  { case: "a removed artwork", params: { savedId: "gone" } },
  { case: "no source", params: {} },
  { case: "both sources", params: { savedId: "garden", visitId: "paris" } },
])("offers only a way back for $case", async ({ params }) => {
  mockParams = params;
  await render(<LinkArtworkScreen />);
  expect(screen.getByText("Link unavailable.")).toBeOnTheScreen();
  expect(screen.queryByText("Opening visit…")).toBeNull();
  expect(screen.queryByRole("checkbox")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Go back" }));
  expect(mockBack).toHaveBeenCalledTimes(1);
});

it("links only the selected artworks still in the collection", async () => {
  mockParams = { visitId: "paris" };
  const view = await render(<LinkArtworkScreen />);
  await fireEvent.press(screen.getByRole("checkbox", { name: "Select Garden" }));
  await fireEvent.press(screen.getByRole("checkbox", { name: "Select Night" }));
  mockWorks = [garden];
  await view.rerender(<LinkArtworkScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Link 1 artwork" }));
  expect(mockLink).toHaveBeenCalledWith(["garden"], "paris", "device:guest");
});
