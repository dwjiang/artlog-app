import { fireEvent, render, screen } from "@testing-library/react-native";

import { ArtworkResultsScreen } from "./artwork-results-screen";
import { mockCatalog, resetCatalog } from "./catalog-ready-mock";

const mockRefresh = jest.fn();
let mockFirstPage: { page: unknown[]; cursor: null; isDone: boolean } | undefined;
jest.mock("expo-router", () => ({
  useRouter: () => ({ push: jest.fn(), dismissTo: jest.fn() }),
}));
jest.mock("@/lib/catalog/use-catalog-ready", () => jest.requireActual("@/components/catalog/catalog-ready-mock"));
jest.mock("@/lib/catalog/use-saved-catalog-works", () => ({ useSavedCatalogWorks: () => new Map() }));
jest.mock("@/lib/files/photos");
jest.mock("@/lib/social/use-social-query", () => ({
  useCursorPages: (_query: never, args: unknown) => {
    const page = args === "skip" ? undefined : mockFirstPage;
    return {
      items: page?.page ?? [],
      first: page,
      skipped: args === "skip",
      loading: args !== "skip" && !page,
      refreshing: false,
      done: page?.isDone ?? false,
      canLoadMore: false,
      refresh: mockRefresh,
      loadMore: jest.fn(),
    };
  },
}));

const lilies = { artworkId: "lilies", title: "Water Lilies", artist: "Claude Monet", date: "1906" };

beforeEach(() => {
  mockRefresh.mockClear();
  resetCatalog();
  mockFirstPage = { page: [lilies], cursor: null, isDone: true };
});

it("keeps loaded results through a dropped connection and says the phone is offline only before they arrive", async () => {
  mockCatalog.offline = true;
  const view = await render(<ArtworkResultsScreen query="lilies" />);
  expect(screen.getByRole("button", { name: "Water Lilies, Claude Monet · 1906" })).toBeOnTheScreen();
  expect(screen.queryByText("You’re offline.")).toBeNull();
  mockFirstPage = undefined;
  await view.rerender(<ArtworkResultsScreen query="lilies" />);
  expect(screen.getByText("You’re offline.")).toBeOnTheScreen();
  expect(screen.queryByRole("progressbar", { name: "Loading artworks…" })).toBeNull();
});

it("offers Try again when the device check fails, and checks the device again from it", async () => {
  mockCatalog.error = new Error("device_banned");
  await render(<ArtworkResultsScreen query="lilies" />);
  expect(screen.getByText("Couldn’t load artworks.")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(mockCatalog.retry).toHaveBeenCalledTimes(1);
  expect(mockRefresh).not.toHaveBeenCalled();
});
