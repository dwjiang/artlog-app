import { act, fireEvent, render, screen, within } from "@testing-library/react-native";
import type { RequestForQueries } from "convex/react";
import { getFunctionName } from "convex/server";
import { ConvexError } from "convex/values";
import type { PropsWithChildren } from "react";
import { FlatList, Platform, StyleSheet } from "react-native";

import { lastRefreshControl } from "@/components/pull-to-refresh.testing";
import { scrollViewHolding } from "@/components/scroll-view.testing";
import { switchOwner } from "@/lib/account/owner-store";
import { reportError } from "@/lib/observability";
import type { SharedVisit } from "@/lib/social/types";
import { UnseenNotificationCount } from "@/lib/social/unseen-notifications";
import type { SocialSession } from "@/lib/social/use-social-session";

import { HomeScreen } from "./home-screen";

let mockSession: SocialSession;
let mockUnseen: number;
let mockParams: { feed?: string; posted?: string };
let mockDelivered: Record<string, unknown>;
const mockSubscriptions = new Map<object, RequestForQueries>();
const mockSetLike = jest.fn();
const mockPush = jest.fn();
const mockNavigate = jest.fn();
let mockVisit: object | undefined;
let mockSaves: { localId: string; title: string; cropPath: null }[];
let mockJudgesDemo = false;
jest.mock("@/lib/social/use-social-session", () => ({ useSocialSession: () => mockSession }));
jest.mock("@/components/account/welcome-prompt", () => ({ WelcomePrompt: () => null }));
jest.mock("@/components/visits/now-card", () => ({
  NowCard: () => null,
  useNowCardScroll: () => ({ onCardLayout: () => {}, onScroll: () => {} }),
}));
jest.mock("@/components/visits/wrap-up-prompt", () => ({ WrapUpPrompt: () => null }));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
jest.mock("@/lib/judges-demo", () => ({ isJudgesDemo: () => mockJudgesDemo }));
jest.mock("@/lib/venue/use-venue", () => ({ useVenue: () => ({ visit: mockVisit }) }));
jest.mock("@/lib/journal/visitless-saves", () => ({
  sharedMuseum: () => undefined,
  useMakeVisit: () => ({ busy: false, make: jest.fn() }),
  useVisitlessSavesToday: () => ({ saves: mockSaves, dismiss: jest.fn() }),
}));
jest.mock("@convex-dev/auth/react", () => ({ useAuthToken: () => mockSession.token }));
jest.mock("expo/fetch", () => ({ fetch: jest.fn() }));
jest.mock("expo-router", () => {
  const { mockStack } = jest.requireActual("@/components/stack-toolbar-mock");
  const { Platform, Pressable, Text } = jest.requireActual("react-native");
  // A bar button shows its symbol, named here as text.
  mockStack.Toolbar.Button = ({
    icon,
    accessibilityLabel,
    onPress,
    children,
  }: PropsWithChildren<{ icon: string; accessibilityLabel: string; onPress: () => void }>) => (
    <Pressable accessibilityRole="button" accessibilityLabel={accessibilityLabel} onPress={onPress}>
      <Text>{icon}</Text>
      {children}
    </Pressable>
  );
  // UIKit ignores toolbar badges before iOS 26.
  mockStack.Toolbar.Badge = ({ children }: { children: string }) =>
    Number.parseInt(String(Platform.Version), 10) >= 26 ? <Text>{children}</Text> : null;
  return {
    useLocalSearchParams: () => mockParams,
    useRouter: () => ({ push: mockPush, navigate: mockNavigate }),
    Stack: mockStack,
  };
});
jest.mock("./visit-card", () => ({
  VisitCard: ({ visit }: { visit: SharedVisit }) => {
    const { Text } = jest.requireActual("react-native");
    if (visit.artworks) {
      const { VisitCard } = jest.requireActual("./visit-card");
      return <VisitCard visit={visit} />;
    }
    const { VisitReactions } = jest.requireActual("./visit-reactions");
    return (
      <>
        <Text>{visit.venue.name}</Text>
        {visit.author && <VisitReactions visit={visit} />}
      </>
    );
  },
}));
jest.mock("convex/react", () => ({
  useMutation: (query: never) =>
    jest.requireActual("convex/server").getFunctionName(query) === "visitReactions:setLike" ? mockSetLike : jest.fn(),
  useAction: () => jest.fn(),
  useConvexConnectionState: () => ({ isWebSocketConnected: true }),
  useQueries: (requests: RequestForQueries) => {
    const { useEffect, useRef } = jest.requireActual<typeof import("react")>("react");
    const subscription = useRef({}).current;
    useEffect(() => {
      mockSubscriptions.set(subscription, requests);
      const retained = new Set([...mockSubscriptions.values()].flatMap(Object.keys));
      for (const key of Object.keys(mockDelivered)) {
        if (!retained.has(key)) delete mockDelivered[key];
      }
    }, [requests, subscription]);
    useEffect(
      () => () => {
        mockSubscriptions.delete(subscription);
      },
      [subscription],
    );
    return Object.fromEntries(Object.keys(requests).map((key) => [key, mockDelivered[key]]));
  },
}));

function UnseenCount({ children }: PropsWithChildren) {
  return <UnseenNotificationCount value={mockUnseen}>{children}</UnseenNotificationCount>;
}

const renderHome = () => render(<HomeScreen />, { wrapper: UnseenCount });

const visit = (name: string) => ({ postId: name, venue: { name } });

function page(name: string, cursor: string | null = null) {
  return {
    page: [visit(name)],
    cursor,
    isDone: cursor === null,
  };
}

/** Lays out the scroll content's header: the page title, then `cards` points of header cards above the feed. */
async function layOutHeader(cards: number) {
  const titleHeight = 69;
  await fireEvent(screen.getByRole("header", { name: "Artlog" }), "layout", {
    nativeEvent: { layout: { x: 0, y: 0, width: 390, height: titleHeight } },
  });
  await fireEvent(screen.getByTestId("home-feed-start"), "layout", {
    nativeEvent: { layout: { x: 0, y: titleHeight + cards, width: 390, height: 0 } },
  });
}

async function deliver(pages: Record<string, unknown>) {
  for (const requests of mockSubscriptions.values()) {
    for (const [key, request] of Object.entries(requests)) {
      const pageKey = `${getFunctionName(request.query)}:${String(request.args.cursor ?? "first")}`;
      if (pageKey in pages) mockDelivered[key] = pages[pageKey];
    }
  }
  await screen.rerender(<HomeScreen />);
}

beforeEach(() => {
  jest.clearAllMocks();
  jest.spyOn(Platform, "Version", "get").mockReturnValue("26.5");
  mockSubscriptions.clear();
  mockDelivered = {};
  mockParams = {};
  mockUnseen = 0;
  mockVisit = undefined;
  mockSaves = [];
  mockJudgesDemo = false;
  mockSession = {
    scope: "scope-a",
    status: "ready",
    key: "account-a",
    token: "token-a",
    profileId: "profile-a" as never,
    offline: false,
    accountReady: true,
    prefetch: { public: false, profile: false },
    refresh: jest.fn(),
    error: undefined,
  };
});

afterEach(() => jest.restoreAllMocks());

it.each(["17.7", "26.5"])("labels counts and opens each toolbar destination on iOS %s", async (version) => {
  jest.spyOn(Platform, "Version", "get").mockReturnValue(version);
  mockUnseen = 2;
  await renderHome();
  await deliver({ "profiles:requests:first": [{ profileId: "friend" }] });
  await fireEvent.press(screen.getByRole("button", { name: "Find Friends, 1 request" }));
  expect(mockPush).toHaveBeenLastCalledWith("/people");
  await fireEvent.press(screen.getByRole("button", { name: "Notifications, 2 new" }));
  expect(mockPush).toHaveBeenLastCalledWith("/notifications");
  await fireEvent.press(screen.getByRole("button", { name: "Leaderboards" }));
  expect(mockPush).toHaveBeenLastCalledWith("/leaderboards");
});

it("caps badge counts and removes zero badges on iOS 26", async () => {
  mockUnseen = 100;
  await renderHome();
  await deliver({
    "profiles:requests:first": Array.from({ length: 120 }, (_, index) => ({ profileId: `friend-${index}` })),
  });
  const friends = screen.getByRole("button", { name: "Find Friends, 120 requests" });
  expect(friends).toHaveTextContent(/99\+/);
  expect(within(friends).getByText("person.badge.plus")).toBeOnTheScreen();
  const notifications = screen.getByRole("button", { name: "Notifications, 99+ new" });
  expect(notifications).toHaveTextContent(/99\+/);
  expect(within(notifications).getByText("bell")).toBeOnTheScreen();
  mockUnseen = 0;
  await deliver({ "profiles:requests:first": [] });
  expect(within(screen.getByRole("button", { name: "Find Friends" })).queryByText(/\d/)).toBeNull();
  expect(within(screen.getByRole("button", { name: "Notifications" })).queryByText(/\d/)).toBeNull();
});

it("keeps pending requests visible after notifications are seen on iOS 17.7", async () => {
  jest.spyOn(Platform, "Version", "get").mockReturnValue("17.7");
  mockUnseen = 100;
  await renderHome();
  await deliver({ "profiles:requests:first": [{ profileId: "friend" }] });
  const friends = screen.getByRole("button", { name: "Find Friends, 1 request" });
  expect(friends).not.toHaveTextContent(/\d/);
  expect(within(friends).getByText("person.badge.clock.fill")).toBeOnTheScreen();
  const notifications = screen.getByRole("button", { name: "Notifications, 99+ new" });
  expect(notifications).not.toHaveTextContent(/\d/);
  expect(within(notifications).getByText("bell.badge")).toBeOnTheScreen();

  mockUnseen = 0;
  await screen.rerender(<HomeScreen />);
  expect(within(screen.getByRole("button", { name: "Notifications" })).getByText("bell")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Find Friends, 1 request" })).toHaveTextContent("person.badge.clock.fill");

  await deliver({ "profiles:requests:first": [] });
  expect(screen.getByRole("button", { name: "Find Friends" })).toHaveTextContent("person.badge.plus");
});

const requests = (name: string) =>
  [...mockSubscriptions.values()]
    .flatMap(Object.values)
    .filter(({ query }) => getFunctionName(query) === name)
    .map(({ args }) => args);

it("loads four posts per feed, fills only the active feed to ten, then waits for demand", async () => {
  const first = { cursor: null, limit: 4 };
  await renderHome();
  expect(requests("sharedVisits:listPublic")).toEqual([first]);
  expect(requests("sharedVisits:listFeed")).toEqual([first]);
  await deliver({
    "sharedVisits:listFeed:first": page("Friends museum", "friends-next"),
    "sharedVisits:listPublic:first": page("Global museum", "global-next"),
  });
  expect(screen.getByText("Friends museum")).toBeOnTheScreen();
  expect(requests("sharedVisits:listFeed")).toEqual([first, { cursor: "friends-next", limit: 6 }]);
  expect(requests("sharedVisits:listPublic")).toEqual([first]);
  await deliver({ "sharedVisits:listFeed:friends-next": page("Another friends museum", "third") });
  expect(requests("sharedVisits:listFeed")).toHaveLength(2);
  await fireEvent.press(screen.getByRole("button", { name: "More visits" }));
  expect(requests("sharedVisits:listFeed")[2]).toEqual({ cursor: "third", limit: 10 });
  await deliver({ "sharedVisits:listFeed:third": page("Last friends museum") });
  await fireEvent.press(screen.getByRole("button", { name: "Global" }));
  expect(requests("sharedVisits:listPublic")).toEqual([first, { cursor: "global-next", limit: 6 }]);
  await deliver({ "sharedVisits:listPublic:global-next": page("Another global museum") });
  await fireEvent.press(screen.getByRole("button", { name: "Friends" }));
  expect(screen.getByText("Another friends museum")).toBeOnTheScreen();
  expect(screen.queryByText("Another global museum")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Global" }));
  expect(screen.getByText("Another global museum")).toBeOnTheScreen();
  expect(screen.queryByLabelText("Loading visits…")).toBeNull();
});

it("restores requested visits beyond ten when a live edit swaps the fourth and fifth visits", async () => {
  const visits = (ids: number[], cursor: string | null) => ({
    page: ids.map((id) => visit(`Museum ${id}`)),
    cursor,
    isDone: cursor === null,
  });
  const cursors = () => requests("sharedVisits:listFeed").map(({ cursor }) => cursor);
  await renderHome();
  await deliver({ "sharedVisits:listFeed:first": visits([1, 2, 3, 4], "four") });
  await deliver({ "sharedVisits:listFeed:four": visits([5, 6, 7, 8, 9, 10], "ten") });
  await fireEvent.press(screen.getByRole("button", { name: "More visits" }));
  await deliver({ "sharedVisits:listFeed:ten": visits([11, 12, 13, 14], null) });
  expect(cursors()).toEqual([null, "four", "ten"]);
  const list = scrollViewHolding(screen.getByText("Museum 1"));
  const minHeight = () => StyleSheet.flatten(list.props.contentContainerStyle).minHeight;
  await fireEvent(list, "layout", { nativeEvent: { layout: { width: 390, height: 820, x: 0, y: 0 } } });
  await fireEvent.scroll(list, { nativeEvent: { contentOffset: { x: 0, y: 630 } } });

  await deliver({ "sharedVisits:listFeed:first": visits([1, 2, 3, 5], "five") });
  expect(cursors()).toEqual([null, "five"]);
  expect(minHeight()).toBeGreaterThanOrEqual(820 + 630);
  await deliver({ "sharedVisits:listFeed:five": visits([4, 6, 7, 8, 9, 10], "ten") });
  expect(cursors()).toEqual([null, "five", "ten"]);
  expect(minHeight()).toBeGreaterThanOrEqual(820 + 630);
  await deliver({ "sharedVisits:listFeed:ten": visits([11, 12, 13, 14], "fourteen") });
  expect(minHeight()).toBe(820);
  expect(screen.getByRole("button", { name: "More visits" })).toBeOnTheScreen();
});

it("replaces a pending background page when a live Global update changes the cursor", async () => {
  mockSession = { ...mockSession, key: "guest", status: "signed-out", token: null, profileId: undefined };
  await renderHome();
  await deliver({ "sharedVisits:listPublic:first": page("First", "old") });
  await deliver({ "sharedVisits:listPublic:first": page("New", "next"), "sharedVisits:listPublic:old": page("Stale") });
  expect(screen.getByText("New")).toBeOnTheScreen();
  expect(screen.queryByText("Stale")).toBeNull();
  await deliver({ "sharedVisits:listPublic:next": page("Later") });
  expect(screen.getByText("Later")).toBeOnTheScreen();
});

it("restores artwork pages and keeps an in-flight like locked when a feed cursor changes", async () => {
  const scroll = jest.spyOn(FlatList.prototype, "scrollToOffset");
  const write = Promise.withResolvers<void>();
  mockSetLike.mockReturnValueOnce(write.promise);
  const work = (title: string) => ({
    itemId: title,
    artwork: { title, artist: "Monet", media: { kind: "placeholder", width: 1, height: 1 } },
  });
  const post = {
    ...visit("Later"),
    author: { name: "Jules", profileId: "jules" },
    audience: "public",
    visitedOn: "2026-09-01",
    color: "#FFFFFF",
    companions: [],
    revision: 1,
    artworkCount: 3,
    artworks: { page: [work("Lilies")], cursor: "more", isDone: false },
  };
  const later = { page: [post], cursor: null, isDone: true };
  const summary = { likeCount: 0, commentCount: 0, liked: false, latestComment: null };
  const first = { artworks: { ...post.artworks, page: [work("Lilies"), work("Haystacks")] } };
  const last = { artworks: { page: [work("The Garden")], cursor: null, isDone: true } };
  await renderHome();
  await deliver({ "sharedVisits:listFeed:first": page("First", "old") });
  await deliver({ "sharedVisits:listFeed:old": later });
  await deliver({ "visitReactions:getSummary:first": summary });
  await fireEvent(screen.getByTestId("art-band"), "endReached");
  await deliver({ "sharedVisits:get:first": first });
  await fireEvent(screen.getByTestId("art-band"), "endReached");
  await deliver({ "sharedVisits:get:more": last });
  expect(screen.getByText("The Garden")).toBeOnTheScreen();
  await fireEvent.scroll(screen.getByTestId("art-band"), { nativeEvent: { contentOffset: { x: 172, y: 0 } } });
  await fireEvent.press(screen.getByRole("button", { name: "Like visit" }));

  await deliver({ "sharedVisits:listFeed:first": page("New", "next") });
  expect(screen.queryByText("The Garden")).toBeNull();
  await deliver({ "sharedVisits:listFeed:next": later });
  await deliver({ "visitReactions:getSummary:first": summary, "sharedVisits:get:first": first });
  await deliver({ "sharedVisits:get:more": last });
  expect(screen.getByText("The Garden")).toBeOnTheScreen();
  await fireEvent(screen.getByTestId("art-band"), "contentSizeChange", 670, 280);
  expect(scroll).toHaveBeenCalledWith({ offset: 172, animated: false });
  const pending = screen.getByRole("button", { name: "Unlike visit", busy: true });
  expect(pending).toBeDisabled();
  await fireEvent.press(pending);
  expect(mockSetLike).toHaveBeenCalledTimes(1);
  mockSession = { ...mockSession, key: "account-b", profileId: "profile-b" as never };
  await screen.rerender(<HomeScreen />);
  await deliver({ "sharedVisits:listFeed:first": later });
  await deliver({ "visitReactions:getSummary:first": summary });
  expect(requests("sharedVisits:get")).toHaveLength(0);
  expect(screen.getByRole("button", { name: "Like visit" })).toBeEnabled();
  await act(() => write.resolve());
  expect(screen.getByRole("button", { name: "Like visit" })).toBeEnabled();
});

it.each(["account change", "revoked access"])(
  "keeps a comment through a cursor change and dismisses it on %s",
  async (reason) => {
    await renderHome();
    const later = {
      page: [{ postId: "later", venue: { name: "Later" }, author: { name: "Jules" } }],
      cursor: null,
      isDone: true,
    };
    await deliver({ "sharedVisits:listFeed:first": page("First", "old") });
    await deliver({ "sharedVisits:listFeed:old": later });
    await deliver({
      "visitReactions:getSummary:first": { likeCount: 0, commentCount: 0, liked: false, latestComment: null },
    });
    await fireEvent.press(screen.getByRole("button", { name: "Open 0 comments" }));
    await fireEvent.changeText(screen.getByLabelText("Add a comment"), "A favorite.");
    await deliver({ "sharedVisits:listFeed:first": page("New", "next") });
    expect(screen.queryByText("Later")).toBeNull();
    expect(screen.getByLabelText("Add a comment")).toHaveTextContent("A favorite.");
    await deliver({ "sharedVisits:listFeed:next": later });
    expect(screen.getByText("Later")).toBeOnTheScreen();
    expect(screen.getByLabelText("Add a comment")).toHaveTextContent("A favorite.");
    if (reason === "account change") {
      mockSession = { ...mockSession, key: "account-b", profileId: "profile-b" as never };
      await screen.rerender(<HomeScreen />);
    } else {
      await deliver({ "visitReactions:getSummary:first": new ConvexError({ code: "not_found" }) });
    }
    expect(screen.queryByLabelText("Add a comment")).toBeNull();
  },
);

it("shows loading for a pending feed without displaying the other feed or an empty result", async () => {
  await renderHome();
  await deliver({ "sharedVisits:listFeed:first": page("Friends museum") });
  await fireEvent.press(screen.getByRole("button", { name: "Global" }));
  expect(screen.queryByText("Friends museum")).toBeNull();
  expect(screen.getByLabelText("Loading visits…")).toBeOnTheScreen();
  expect(screen.queryByText("No public visits yet.")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Friends" }));
  expect(screen.getByText("Friends museum")).toBeOnTheScreen();
});

// Re-tapping the Home tab scrolls to the content's top edge, which never re-expands a collapsed native large title.
it("titles the page first in its scroll content while the account is signed out", async () => {
  mockSession.status = "signed-out";
  await renderHome();
  const list = scrollViewHolding(screen.getByRole("header", { name: "Add your friends." }));
  expect(within(list).getAllByRole("header")[0]).toHaveAccessibleName("Artlog");
});

it("holds the page still while the feed shows only its skeleton", async () => {
  await renderHome();
  await layOutHeader(0);
  const list = scrollViewHolding(screen.getByRole("progressbar", { name: "Loading visits…" }));
  expect(list.props.scrollEnabled).toBe(false);
  await deliver({ "sharedVisits:listFeed:first": page("Friends museum") });
  expect(screen.getByText("Friends museum")).toBeOnTheScreen();
  expect(list.props.scrollEnabled).toBe(true);
});

it.each(["ready", "loading"] as const)(
  "keeps saved artwork actions scrollable while the account is %s and the feed waits",
  async (status) => {
    mockSession.status = status;
    mockSaves = [{ localId: "save-one", title: "Water Lilies", cropPath: null }];
    await renderHome();
    const list = scrollViewHolding(screen.getByRole("button", { name: "Make it a visit" }));
    await layOutHeader(612);
    expect(list.props.scrollEnabled).toBe(true);
    mockSaves = [];
    await screen.rerender(<HomeScreen />);
    expect(screen.queryByRole("button", { name: "Make it a visit" })).toBeNull();
    await layOutHeader(0);
    expect(list.props.scrollEnabled).toBe(false);
  },
);

it("clears both feeds when the account changes and gates Friends for guests", async () => {
  await renderHome();
  await deliver({
    "sharedVisits:listFeed:first": page("Friends museum"),
    "sharedVisits:listPublic:first": page("Global museum"),
  });
  mockSession = { ...mockSession, key: "account-b" };
  await screen.rerender(<HomeScreen />);
  expect(screen.queryByText("Friends museum")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Global" }));
  expect(screen.queryByText("Global museum")).toBeNull();
  mockSession = { ...mockSession, key: "guest", status: "signed-out", token: null, profileId: undefined };
  await screen.rerender(<HomeScreen />);
  await deliver({ "sharedVisits:listPublic:first": page("Guest museum") });
  await fireEvent.press(screen.getByRole("button", { name: "Friends" }));
  expect(screen.getByText("Add your friends.")).toBeOnTheScreen();
  expect(screen.queryByText("Guest museum")).toBeNull();
  expect([...mockSubscriptions.values()].flatMap(Object.values).map(({ query }) => getFunctionName(query))).toEqual([
    "sharedVisits:listPublic",
  ]);
  await fireEvent.press(screen.getByRole("button", { name: "Global" }));
  expect(screen.getByText("Guest museum")).toBeOnTheScreen();
});

it("asks a guest to sign in once on the Friends feed, with the gate taking over after Not Now", async () => {
  mockSession = { ...mockSession, key: "guest", status: "signed-out", token: null, profileId: undefined };
  await renderHome();
  await fireEvent.press(screen.getByRole("button", { name: "Friends" }));
  expect(screen.getByRole("header", { name: "Add your friends." })).toBeOnTheScreen();
  expect(screen.queryByRole("header", { name: "Sign in to add friends." })).toBeNull();
  expect(screen.getAllByRole("button", { name: "Sign In" })).toHaveLength(1);
  await fireEvent.press(screen.getByRole("button", { name: "Not Now" }));
  expect(screen.getByRole("header", { name: "Sign in to add friends." })).toBeOnTheScreen();
  expect(screen.getAllByRole("button", { name: "Sign in" })).toHaveLength(1);
  await fireEvent.press(screen.getByRole("button", { name: "Browse Global" }));
  expect(screen.getByRole("button", { name: "Global", selected: true })).toBeOnTheScreen();
});

it("keeps the guest header consistent across feeds, including after dismissing the invitation", async () => {
  mockSession = { ...mockSession, key: "guest", status: "signed-out", token: null, profileId: undefined };
  await renderHome();
  expect(screen.getByText("Add your friends.")).toBeOnTheScreen();
  await layOutHeader(232);
  expect(scrollViewHolding(screen.getByRole("button", { name: "Sign In" })).props.scrollEnabled).toBe(true);
  await fireEvent.press(screen.getByRole("button", { name: "Friends" }));
  expect(screen.getByText("Add your friends.")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Leaderboards" })).toBeOnTheScreen();
  expect(within(screen.getByRole("button", { name: "Find Friends" })).queryByText(/\d/)).toBeNull();
  expect(within(screen.getByRole("button", { name: "Notifications" })).queryByText(/\d/)).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Not Now" }));
  expect(screen.queryByText("Add your friends.")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Global" }));
  expect(screen.queryByText("Add your friends.")).toBeNull();
  await fireEvent.press(screen.getByRole("button", { name: "Friends" }));
  expect(screen.queryByText("Add your friends.")).toBeNull();
});

it("keeps the judges' demo on Global without friend sign-in prompts", async () => {
  mockJudgesDemo = true;
  mockSession = { ...mockSession, key: "guest", status: "signed-out", token: null, profileId: undefined };
  await renderHome();
  await deliver({ "sharedVisits:listPublic:first": page("Guest museum") });
  expect(screen.getByText("Guest museum")).toBeOnTheScreen();
  expect(screen.queryByText("Add your friends.")).toBeNull();
  expect(screen.queryByRole("button", { name: "Friends" })).toBeNull();
});

it("sends guests from the invitation to sign in for friends", async () => {
  mockSession = { ...mockSession, key: "guest", status: "signed-out", token: null, profileId: undefined };
  await renderHome();
  await fireEvent.press(screen.getByRole("button", { name: "Sign In" }));
  expect(mockPush).toHaveBeenCalledWith({ pathname: "/sign-in", params: { context: "friends" } });
});

it("opens the requested feed after posting and still lets the user switch feeds", async () => {
  await renderHome();
  await deliver({
    "sharedVisits:listFeed:first": page("Friends museum"),
    "sharedVisits:listPublic:first": page("Global museum"),
  });
  mockParams = { feed: "global", posted: "post-one" };
  await screen.rerender(<HomeScreen />);
  expect(screen.getByRole("button", { name: "Global", selected: true })).toBeOnTheScreen();
  expect(screen.getByText("Global museum")).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Friends" }));
  expect(screen.getByText("Friends museum")).toBeOnTheScreen();
});

it("opens Global when friends have no visits and keeps it when a friend posts later", async () => {
  await renderHome();
  await deliver({ "sharedVisits:listPublic:first": page("Global museum") });
  expect(screen.queryByRole("button", { name: "Friends", selected: true })).toBeNull();
  expect(screen.queryByText("Global museum")).toBeNull();
  await deliver({ "sharedVisits:listFeed:first": { page: [], cursor: null, isDone: true } });
  expect(screen.getByRole("button", { name: "Global", selected: true })).toBeOnTheScreen();
  expect(screen.getByText("Global museum")).toBeOnTheScreen();
  await deliver({ "sharedVisits:listFeed:first": page("Friends museum") });
  expect(screen.getByRole("button", { name: "Global", selected: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Friends" }));
  expect(screen.getByText("Friends museum")).toBeOnTheScreen();
});

it("asks for people to add to someone with enough friends only while their Friends feed is empty", async () => {
  const empty = { page: [], cursor: null, isDone: true };
  const maya = {
    profile: {
      profileId: "maya",
      name: "Maya Chen",
      username: "maya",
      avatar: "klee",
      relationship: { state: "none" },
    },
    reason: { kind: "museum", venueName: "MoMA" },
  };
  const asked = () => requests("suggestions:list");
  await renderHome();
  await deliver({ "suggestions:list:first": { friendCount: 5, people: [] } });
  expect(asked()).toEqual([{ fewerThan: 5 }]);
  await deliver({ "sharedVisits:listFeed:first": page("Friends museum") });
  expect(asked()).toEqual([{ fewerThan: 5 }]);

  await deliver({ "sharedVisits:listFeed:first": empty });
  expect(asked()).toEqual([{ fewerThan: 5 }, {}]);
  await deliver({ "suggestions:list:first": { friendCount: 5, people: [maya] } });
  expect(screen.getByRole("button", { name: "View Maya Chen’s profile" })).toBeOnTheScreen();
  await act(async () => void lastRefreshControl().onRefresh?.());
  expect(asked()).toEqual([{ fewerThan: 5 }, {}]);

  await deliver({ "sharedVisits:listFeed:first": page("Friends museum") });
  expect(asked()).toEqual([{ fewerThan: 5 }]);
});

it("lands a newly signed-in account by its own Friends feed, not the feed chosen as a guest", async () => {
  switchOwner("device:guest");
  const signedIn = mockSession;
  mockSession = { ...mockSession, key: "guest", status: "signed-out", token: null, profileId: undefined };
  await renderHome();
  await fireEvent.press(screen.getByRole("button", { name: "Global" }));
  expect(screen.getByRole("button", { name: "Global", selected: true })).toBeOnTheScreen();
  await act(() => switchOwner("account:a"));
  mockSession = signedIn;
  await screen.rerender(<HomeScreen />);
  await deliver({ "sharedVisits:listFeed:first": page("Friends museum") });
  expect(screen.getByRole("button", { name: "Friends", selected: true })).toBeOnTheScreen();
  expect(screen.getByText("Friends museum")).toBeOnTheScreen();
});

it("keeps the chosen feed when the same account reconnects", async () => {
  switchOwner("account:a");
  await renderHome();
  await deliver({ "sharedVisits:listFeed:first": page("Friends museum") });
  await fireEvent.press(screen.getByRole("button", { name: "Global" }));
  mockSession = { ...mockSession, key: "account-a-reconnected" };
  await screen.rerender(<HomeScreen />);
  expect(screen.getByRole("button", { name: "Global", selected: true })).toBeOnTheScreen();
});

it("names the open feed on the toolbar menu, hiding it until Home knows which feed opens", async () => {
  await renderHome();
  expect(screen.queryByLabelText(/ feed$/)).toBeNull();
  await deliver({ "sharedVisits:listFeed:first": page("Friends museum") });
  expect(screen.getByLabelText("Friends feed")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Friends", selected: true })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Global" }));
  expect(screen.getByLabelText("Global feed")).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Global", selected: true })).toBeOnTheScreen();
  expect(screen.getByRole("button", { name: "Friends", selected: false })).toBeOnTheScreen();
});

it.each([
  ["without a visit", undefined],
  ["under the Now card during a visit", { localId: "visit-1" }],
])("offers the empty feeds’ next steps %s", async (_, visit) => {
  mockVisit = visit;
  await renderHome();
  await deliver({
    "sharedVisits:listFeed:first": { page: [], cursor: null, isDone: true },
    "sharedVisits:listPublic:first": { page: [], cursor: null, isDone: true },
  });
  expect(screen.getByRole("header", { name: "No public visits yet." })).toBeOnTheScreen();
  // The empty feed's own Find friends follows the toolbar's.
  await fireEvent.press(screen.getAllByRole("button", { name: "Find friends" }).at(-1)!);
  expect(mockPush).toHaveBeenLastCalledWith("/people");
  await fireEvent.press(screen.getByRole("button", { name: "Scan an artwork" }));
  expect(mockNavigate).toHaveBeenLastCalledWith("/scan");
  await fireEvent.press(screen.getByRole("button", { name: "Friends" }));
  expect(screen.getByRole("header", { name: "No visits from friends yet." })).toBeOnTheScreen();
  await fireEvent.press(screen.getByRole("button", { name: "Browse Global" }));
  expect(screen.getByRole("button", { name: "Global", selected: true })).toBeOnTheScreen();
});

const subscribedQueries = () =>
  [...mockSubscriptions.values()].flatMap(Object.values).map(({ query }) => getFunctionName(query));

it("asks for both feeds while the session loads and shows them only once it is ready", async () => {
  const ready = mockSession;
  mockSession = {
    ...ready,
    status: "loading",
    scope: undefined,
    profileId: undefined,
    accountReady: false,
    prefetch: { public: true, profile: true },
  };
  await renderHome();
  expect(subscribedQueries()).toEqual(["sharedVisits:listFeed", "sharedVisits:listPublic"]);
  await deliver({
    "sharedVisits:listFeed:first": page("Friends museum"),
    "sharedVisits:listPublic:first": page("Global museum"),
  });
  expect(screen.getByLabelText("Loading your account…")).toBeOnTheScreen();
  expect(screen.queryByText("Friends museum")).toBeNull();
  expect(screen.queryByText("Global museum")).toBeNull();
  mockSession = ready;
  await screen.rerender(<HomeScreen />);
  expect(screen.getByText("Friends museum")).toBeOnTheScreen();
  expect(screen.queryByLabelText("Loading visits…")).toBeNull();
});

it("keeps a profile_required failure of an early Friends feed off screen and unreported", async () => {
  mockSession = {
    ...mockSession,
    status: "loading",
    scope: undefined,
    profileId: undefined,
    accountReady: false,
    prefetch: { public: true, profile: true },
  };
  await renderHome();
  await deliver({
    "sharedVisits:listFeed:first": new ConvexError({ code: "profile_required" }),
    "sharedVisits:listPublic:first": page("Global museum"),
  });
  expect(screen.getByLabelText("Loading your account…")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  mockSession = { ...mockSession, status: "profile-required", prefetch: { public: false, profile: false } };
  await screen.rerender(<HomeScreen />);
  expect(subscribedQueries()).toEqual(["sharedVisits:listPublic"]);
  expect(screen.getByText("Global museum")).toBeOnTheScreen();
  expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  expect(reportError).not.toHaveBeenCalled();
});
