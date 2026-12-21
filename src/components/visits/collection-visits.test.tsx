import { fireEvent, render, screen } from "@testing-library/react-native";
import { router } from "expo-router";
import { useEffect } from "react";
import { View } from "react-native";

import type { VisitSummary } from "@/lib/journal/visit-summaries";

import { CollectionVisits } from "./collection-visits";

jest.mock("@/lib/social/use-social-session", () => ({
  useSocialSession: () => ({ status: "signed-out", key: "guest" }),
}));
jest.mock("@/lib/social/use-social-query", () => ({
  useSocialQuery: () => ({}),
}));
jest.mock("expo-router", () => ({
  router: { push: jest.fn() },
  Link: ({ children }: { children: unknown }) => children,
}));
jest.mock("@/components/collection/saved-work-image", () => ({
  SavedWorkImage: () => null,
}));
const visit = {
  localId: "v",
  venueId: "m",
  venueName: "Museum",
  visitedOn: "2024-02-29",
  location: "Paris",
  works: [],
} as unknown as VisitSummary;
const props = {
  owner: "a",
  visits: [visit],
  header: <View />,
  loading: false,
  clearSearch: jest.fn(),
  onSearchChange: jest.fn(),
  onRetry: jest.fn(),
};

it("offers one first-visit action before there are visits", async () => {
  await render(<CollectionVisits {...props} visits={[]} search="" />);
  expect(screen.getByRole("header", { name: "No visits yet." })).toBeOnTheScreen();
  expect(screen.getAllByRole("button", { name: "Add Visit" })).toHaveLength(1);
  expect(screen.getByText("Your visits stay private until you share them.")).toBeOnTheScreen();
  expect(screen.queryByLabelText("Search your visits")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Add Visit" }));
  expect(router.push).toHaveBeenCalledWith("/visit-add");
});

it("lists visits with search and Add Visit, without a globe", async () => {
  await render(<CollectionVisits {...props} search="" />);
  expect(screen.getByText("Museum")).toBeOnTheScreen();
  expect(screen.getByLabelText("Search your visits")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Globe" })).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Add Visit" }));
  expect(router.push).toHaveBeenCalledWith("/visit-add");
});

it("lets the user refine and clear a search while browsing visits", async () => {
  const onSearchChange = jest.fn();
  const clearSearch = jest.fn();
  await render(<CollectionVisits {...props} search="Mu" onSearchChange={onSearchChange} clearSearch={clearSearch} />);
  await fireEvent.changeText(screen.getByLabelText("Search your visits"), "Muse");
  expect(onSearchChange).toHaveBeenCalledWith("Muse");
  await fireEvent.press(screen.getByRole("button", { name: "Clear search" }));
  expect(clearSearch).toHaveBeenCalledTimes(1);
});

it.each([
  ["paris", "paris"],
  [undefined, "venue:m"],
])("opens a museum's visit history with city key %s", async (cityKey, placeKey) => {
  await render(<CollectionVisits {...props} visits={[{ ...visit, cityKey }]} search="" />);
  await fireEvent.press(screen.getByRole("button", { name: "View visits to Museum" }));
  expect(router.push).toHaveBeenCalledWith({
    pathname: "/visit-place",
    params: { venueId: "m", name: "Museum", placeKey },
  });
});

it("keeps the search field and collection header mounted through too-short, unmatched and matched queries", async () => {
  const mounted = jest.fn();
  const unmounted = jest.fn();
  function Header() {
    useEffect(() => {
      mounted();
      return unmounted;
    }, []);
    return <View />;
  }
  const view = await render(<CollectionVisits {...props} header={<Header />} search="" />);
  const field = screen.getByLabelText("Search your visits");
  for (const search of ["m", "zzz", "mu"]) {
    await view.rerender(<CollectionVisits {...props} header={<Header />} search={search} />);
    expect(screen.getByLabelText("Search your visits")).toBe(field);
  }
  expect(screen.getByText("Museum")).toBeOnTheScreen();
  expect(mounted).toHaveBeenCalledTimes(1);
  expect(unmounted).not.toHaveBeenCalled();
});

it("holds visits behind the loading state until their places are read", async () => {
  const unplaced = {
    ...visit,
    location: "",
    city: undefined,
    regionName: undefined,
    country: undefined,
  };
  const view = await render(<CollectionVisits {...props} visits={[unplaced]} loading search="" />);
  expect(screen.getByRole("progressbar", { name: "Loading your visits…" })).toBeOnTheScreen();
  expect(screen.queryByText(/Location unavailable/)).toBeNull();
  await view.rerender(<CollectionVisits {...props} visits={[visit]} search="" />);
  expect(screen.getByText("Museum")).toBeOnTheScreen();
});

it("retries the local collection read from the visits failure recovery action", async () => {
  await render(<CollectionVisits {...props} search="" error={new Error("Read failed")} />);
  await fireEvent.press(screen.getByRole("button", { name: "Try again" }));
  expect(props.onRetry).toHaveBeenCalledTimes(1);
});

it("keeps available visits visible after a refresh fails", async () => {
  const view = await render(<CollectionVisits {...props} search="" />);
  expect(screen.getByText("Museum")).toBeOnTheScreen();
  await view.rerender(<CollectionVisits {...props} search="" error={new Error("Read failed")} />);
  expect(screen.getByText("Museum")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Try again" })).toBeOnTheScreen();
});

it("keeps available visits visible while retrying the read", async () => {
  const view = await render(<CollectionVisits {...props} search="" />);
  expect(screen.getByText("Museum")).toBeOnTheScreen();
  await view.rerender(<CollectionVisits {...props} search="" visits={[]} loading />);
  expect(screen.getByText("Museum")).toBeOnTheScreen();
  expect(screen.getByRole("progressbar", { name: "Loading your visits…" })).toBeOnTheScreen();
});

it("keeps an incomplete first read out of the failure state", async () => {
  const view = await render(<CollectionVisits {...props} loading search="" />);
  await view.rerender(<CollectionVisits {...props} search="" error={new Error("Read failed")} />);
  expect(screen.queryByText("Museum")).toBeNull();
  expect(screen.getByRole("button", { name: "Try again" })).toBeOnTheScreen();
});

it("does not retain another owner's visits when the new account fails to load", async () => {
  const view = await render(<CollectionVisits {...props} search="" />);
  expect(screen.getByText("Museum")).toBeOnTheScreen();
  await view.rerender(<CollectionVisits {...props} owner="b" visits={[]} search="" error={new Error("Read failed")} />);
  expect(screen.queryByText("Museum")).toBeNull();
});

it("shows the visit privacy note under the list", async () => {
  await render(<CollectionVisits {...props} search="" />);
  expect(screen.getByText("Your visits are private until you choose to share one.")).toBeOnTheScreen();
});
