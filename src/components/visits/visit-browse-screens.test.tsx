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
  location: "New York, United States",
  visitedOn: "2026-10-04",
  works: [],
} as unknown as VisitSummary;
const mockOtherVisit = {
  ...museumVisit,
  localId: "visit-2",
  venueId: "moma",
  venueName: "MoMA",
  visitedOn: "2026-10-05",
} as VisitSummary;
let mockVisit = museumVisit;
beforeEach(() => {
  mockVisit = museumVisit;
});
jest.mock("expo-router", () => ({
  router: { push: jest.fn(), back: jest.fn() },
  useLocalSearchParams: () => ({ name: NAME, venueId: "guggenheim" }),
  useNavigation: () => ({ setOptions: mockSetOptions }),
}));
jest.mock("expo-router/react-navigation", () => ({ useHeaderHeight: () => 116 }));
jest.mock("@/lib/journal/use-visits", () => ({
  useVisits: () => ({ visits: [mockOtherVisit, mockVisit], loading: false }),
}));

it("shows the whole museum name in the page and gives it to the bar for scrolling", async () => {
  await render(<VisitPlaceScreen />);

  expect(screen.getByRole("header", { name: NAME })).toBeOnTheScreen();
  expect(screen.getByText("New York, United States")).toBeOnTheScreen();
  expect(mockSetOptions).toHaveBeenCalledWith({ title: NAME });
});

it("keeps listing only the museum's visits when its place details arrive while the page is open", async () => {
  const visits = () =>
    screen.getAllByRole("button", { name: /^View visit on/ }).map((row) => row.props.accessibilityLabel);
  mockVisit = { ...museumVisit, city: undefined, location: "" };
  const view = await render(<VisitPlaceScreen />);
  expect(visits()).toEqual(["View visit on Oct 4, 2026"]);
  mockVisit = museumVisit;
  await view.rerender(<VisitPlaceScreen />);
  expect(visits()).toEqual(["View visit on Oct 4, 2026"]);
  expect(screen.queryByText("No visits here yet.")).toBeNull();
});

it("starts another visit with the same museum selected", async () => {
  await render(<VisitPlaceScreen />);
  await fireEvent.press(screen.getByRole("button", { name: "Add another visit" }));
  expect(router.push).toHaveBeenCalledWith({ pathname: "/visit-create", params: { venueId: "guggenheim" } });
});
