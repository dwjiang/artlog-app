import { fireEvent, render, screen } from "@testing-library/react-native";
import { router } from "expo-router";

import type { VisitSummary } from "@/lib/journal/visit-summaries";

import { VisitPlaceScreen } from "./visit-browse-screens";

const NAME = "Solomon R. Guggenheim Museum";
const mockSetOptions = jest.fn();
const museumVisit = {
  localId: "visit-1",
  venueId: "guggenheim",
  venueName: NAME,
  city: "New York",
  cityKey: "new-york",
  location: "New York, United States",
  visitedOn: "2026-10-04",
  works: [],
} as unknown as VisitSummary;
let mockVisit = museumVisit;
let mockParams: { placeKey: string; name: string; venueId?: string };
beforeEach(() => {
  mockVisit = museumVisit;
  mockParams = { placeKey: "new-york", name: NAME, venueId: "guggenheim" };
});
jest.mock("expo-router", () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => mockParams,
  useNavigation: () => ({ setOptions: mockSetOptions }),
}));
jest.mock("expo-router/react-navigation", () => ({ useHeaderHeight: () => 116 }));
jest.mock("@/lib/journal/use-visits", () => ({
  useVisits: () => ({ visits: [mockVisit], loading: false }),
}));

it("shows the whole museum name in the page and gives it to the bar for scrolling", async () => {
  await render(<VisitPlaceScreen />);

  expect(screen.getByRole("header", { name: NAME })).toBeOnTheScreen();
  expect(screen.getByText("New York, United States")).toBeOnTheScreen();
  expect(mockSetOptions).toHaveBeenCalledWith({ title: NAME });
});

it("shows a country only once when there is no more specific place", async () => {
  mockVisit = { ...museumVisit, city: undefined, cityKey: undefined, country: "US", location: "United States" };
  mockParams = { placeKey: "country:US", name: "United States" };
  await render(<VisitPlaceScreen />);
  expect(screen.getByRole("header", { name: "United States" })).toBeOnTheScreen();
  expect(screen.getAllByText("United States")).toHaveLength(1);
});

it("starts another visit with the same museum selected", async () => {
  await render(<VisitPlaceScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Add another visit" }));
  expect(router.push).toHaveBeenCalledWith({ pathname: "/visit-create", params: { venueId: "guggenheim" } });
});
