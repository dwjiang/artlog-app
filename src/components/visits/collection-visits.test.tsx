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
  onRetry: jest.fn(),
};

it("offers one first-visit action before there are visits", async () => {
  await render(<CollectionVisits {...props} visits={[]} />);
  expect(screen.getByRole("header", { name: "No visits yet." })).toBeOnTheScreen();
  expect(screen.getAllByRole("button", { name: "Add Visit" })).toHaveLength(1);
  expect(screen.getByText("Your visits stay private until you share them.")).toBeOnTheScreen();
  expect(screen.queryByLabelText("Search your visits")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Add Visit" }));
  expect(router.push).toHaveBeenCalledWith("/visit-add");
});

it("lists visits with search and Add Visit", async () => {
  await render(<CollectionVisits {...props} />);
  expect(screen.getByText("Museum")).toBeOnTheScreen();
  expect(screen.getByLabelText("Search your visits")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Add Visit" }));
  expect(router.push).toHaveBeenCalledWith("/visit-add");
});

it("lets the user refine and clear a search while browsing visits", async () => {
  await render(<CollectionVisits {...props} />);
  await fireEvent.changeText(screen.getByLabelText("Search your visits"), "Louvre");
  expect(screen.queryByText("Museum")).toBeNull();
  await fireEvent.changeText(screen.getByLabelText("Search your visits"), "Muse");
  expect(screen.getByText("Museum")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Clear search" }));
  expect(screen.getByLabelText("Search your visits")).toHaveDisplayValue("");
});

it("opens a museum's visit history", async () => {
  await render(<CollectionVisits {...props} />);
  await fireEvent.press(screen.getByRole("button", { name: "View visits to Museum" }));
  expect(router.push).toHaveBeenCalledWith({
    pathname: "/visit-place",
    params: { venueId: "m", name: "Museum" },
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
  await render(<CollectionVisits {...props} header={<Header />} />);
  const field = screen.getByLabelText("Search your visits");
  for (const search of ["m", "zzz", "mu"]) {
    await fireEvent.changeText(field, search);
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
  const view = await render(<CollectionVisits {...props} visits={[unplaced]} loading />);
  expect(screen.getByRole("progressbar", { name: "Loading your visits…" })).toBeOnTheScreen();
  expect(screen.queryByText(/Location unavailable/)).toBeNull();
  await view.rerender(<CollectionVisits {...props} visits={[visit]} />);
  expect(screen.getByText("Museum")).toBeOnTheScreen();
});

it("keeps available visits visible while retrying the read", async () => {
  const view = await render(<CollectionVisits {...props} />);
  expect(screen.getByText("Museum")).toBeOnTheScreen();
  await view.rerender(<CollectionVisits {...props} visits={[]} loading />);
  expect(screen.getByText("Museum")).toBeOnTheScreen();
  expect(screen.getByRole("progressbar", { name: "Loading your visits…" })).toBeOnTheScreen();
});

it("keeps an incomplete first read out of the failure state", async () => {
  const view = await render(<CollectionVisits {...props} loading />);
  await view.rerender(<CollectionVisits {...props} error={new Error("Read failed")} />);
  expect(screen.queryByText("Museum")).toBeNull();
  expect(screen.getByRole("button", { name: "Try again" })).toBeOnTheScreen();
});

it("does not retain another owner's visits when the new account fails to load", async () => {
  const view = await render(<CollectionVisits {...props} />);
  expect(screen.getByText("Museum")).toBeOnTheScreen();
  await view.rerender(<CollectionVisits {...props} owner="b" visits={[]} error={new Error("Read failed")} />);
  expect(screen.queryByText("Museum")).toBeNull();
});

it("shows the visit privacy note under the list", async () => {
  await render(<CollectionVisits {...props} />);
  expect(screen.getByText("Your visits are private until you choose to share one.")).toBeOnTheScreen();
});
