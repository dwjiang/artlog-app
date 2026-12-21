import { render, screen } from "@testing-library/react-native";
import { getFunctionName } from "convex/server";

import type { VisitSummary } from "@/lib/journal/visit-summaries";

import { VisitTimeline } from "./visit-timeline";

const mockQuery = jest.fn();
jest.mock("@/lib/social/use-social-session", () => ({
  useSocialSession: () => ({ status: "ready", key: "a" }),
}));
jest.mock("@/lib/social/use-social-query", () => ({
  useSocialQuery: (...args: unknown[]) => mockQuery(...args),
}));
beforeEach(() => {
  mockQuery.mockReset().mockReturnValue({});
});
jest.mock("expo-router", () => ({
  Link: ({ children }: { children: unknown }) => children,
}));
jest.mock("@/components/collection/saved-work-image", () => ({
  SavedWorkImage: () => null,
}));
let mockSeen = new Set<string>();
let mockOpen: string | undefined;
jest.mock("@/lib/account/owner-store", () => ({
  useLocalOwner: () => "device:test",
}));
jest.mock("@/lib/journal/visit-seen", () => ({
  ...jest.requireActual("@/lib/journal/visit-seen"),
  useSeenVisits: () => mockSeen,
}));
jest.mock("@/lib/venue/use-venue", () => ({
  useVenue: () => ({ visit: mockOpen ? { localId: mockOpen } : undefined }),
}));
beforeEach(() => {
  mockSeen = new Set();
  mockOpen = undefined;
});
const visit = (localId: string, extra: Partial<VisitSummary>): VisitSummary =>
  ({
    localId,
    venueId: localId,
    venueName: "Museum",
    visitedOn: "2024-02-29",
    timeZone: "America/New_York",
    location: "",
    works: [],
    startedAt: null,
    endedAt: null,
    ...extra,
  }) as VisitSummary;

it("names the country of museums that only carry a country region and pluralises artwork counts", async () => {
  const work = {
    localId: "w",
    title: "Water Lilies",
    artist: "Claude Monet",
    cropPath: null,
  } as VisitSummary["works"][number];
  await render(<VisitTimeline visits={[visit("fr", { country: "FR", works: [work] }), visit("none", {})]} />);
  expect(screen.getByText(/France · 1 artwork/)).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Museum, Feb 29, 2024, 1 artwork" })).toBeOnTheScreen();
  expect(screen.getByText(/Location unavailable · 0 artworks/)).toBeOnTheScreen();
});

it("keeps dates unambiguous in month and museum groups and when navigating by VoiceOver", async () => {
  const visits = [visit("fr", { city: "Paris" })];
  const view = await render(<VisitTimeline visits={visits} />);
  expect(screen.getByRole("header", { name: "February 2024" })).toBeOnTheScreen();
  expect(screen.getByText("Feb 29 · Paris · 0 artworks")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Museum, Feb 29, 2024, 0 artworks" })).toBeOnTheScreen();

  await view.rerender(<VisitTimeline visits={visits} groupByMuseum />);
  expect(screen.getByRole("header", { name: "Museum" })).toBeOnTheScreen();
  expect(screen.getByText("Feb 29, 2024 · Paris · 0 artworks")).toBeOnTheScreen();
});

it("marks shared visits from one owner-scoped query rather than one per row", async () => {
  mockQuery.mockReturnValue({ data: ["shared"] });
  await render(<VisitTimeline visits={[visit("shared", {}), visit("private", { venueName: "Quiet Museum" })]} />);
  expect(screen.getByText(/Location unavailable · 0 artworks · Shared ✓/)).toBeOnTheScreen();
  expect(screen.getAllByText(/Location unavailable · 0 artworks$/)).toHaveLength(1);
  expect(new Set(mockQuery.mock.calls.map((call) => getFunctionName(call[0])))).toEqual(
    new Set(["sharedVisits:listShared"]),
  );
});

it("badges a closed visit as new until it has been opened, and marks the open one as visiting now", async () => {
  mockSeen = new Set(["seen"]);
  mockOpen = "open";
  await render(
    <VisitTimeline
      visits={[
        visit("fresh", { startedAt: 1, endedAt: 2 }),
        visit("seen", { startedAt: 1, endedAt: 2, venueName: "Seen Museum" }),
        visit("open", { startedAt: Date.UTC(2024, 1, 29, 17), venueName: "Open Museum" }),
        visit("manual", { venueName: "Manual Museum" }),
      ]}
    />,
  );
  expect(
    screen.getByRole("button", {
      name: "Museum, Feb 29, 2024, 0 artworks, new",
    }),
  ).toBeOnTheScreen();
  expect(screen.getAllByRole("button", { name: /, new$/ })).toHaveLength(1);
  expect(
    screen.getByRole("button", {
      name: "Seen Museum, Feb 29, 2024, 0 artworks",
    }),
  ).toBeOnTheScreen();
  expect(
    screen.getByRole("button", {
      name: "Open Museum, Feb 29, 2024, 0 artworks, visiting now",
    }),
  ).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: /, visiting now$/ })).toBeOnTheScreen();
  expect(screen.getByText("Since Feb 29, 2024 · Location unavailable · 0 artworks")).toBeOnTheScreen();
  expect(screen.getAllByText(/^Feb 29 · /)).toHaveLength(3);
  expect(
    screen.getByRole("button", {
      name: "Manual Museum, Feb 29, 2024, 0 artworks",
    }),
  ).toBeOnTheScreen();
});
