import { act, renderHook } from "@testing-library/react-native";
import type { getFunctionName } from "convex/server";

import { switchOwner } from "@/lib/account/owner-store";
import { dismissToast, useToast } from "@/lib/ui/toast";

import type { Suggestion } from "./types";
import type { SocialSession } from "./use-social-session";
import { useSuggestions } from "./use-suggestions";

const mockMutations: Record<string, jest.Mock> = {};
const mockOptions = jest.fn();
jest.mock("expo/fetch", () => ({ fetch: jest.fn() }));
jest.mock("convex/browser", () => ({
  ConvexHttpClient: function (_url: string, options: object) {
    mockOptions(options);
    return {
      mutation: (reference: Parameters<typeof getFunctionName>[0], args: unknown) => {
        const name = jest.requireActual<typeof import("convex/server")>("convex/server").getFunctionName(reference);
        return mockMutations[name](args);
      },
    };
  },
}));
let mockPeople: Suggestion[];
type Answer = { data?: { friendCount: number; people: Suggestion[] }; error?: Error; loading: boolean };
// What the server says to someone it is asked about only when they have few friends, and to anyone.
let mockFew: Answer;
let mockAll: Answer;
let mockAsked: { fewerThan?: number }[];
jest.mock("./use-social-query", () => ({
  useSocialQuery: (_: unknown, args: { fewerThan?: number } | "skip") => {
    if (args === "skip") return { loading: false };
    // Each question once, however often the hook renders.
    if (!mockAsked.some(({ fewerThan }) => fewerThan === args.fewerThan)) mockAsked.push(args);
    return args.fewerThan ? mockFew : mockAll;
  },
}));

const session = {
  status: "ready",
  key: "a",
  scope: "scope-a",
  token: "token-a",
  profileId: "viewer-a",
  offline: false,
} as SocialSession;
const person = (name: string): Suggestion => ({
  profile: {
    profileId: name as never,
    name,
    username: name,
    avatar: "vermeer" as const,
    publishedWallCount: 0,
    relationship: { state: "none", revision: 0, requesterId: null, blocked: false, blockRevision: 0 },
  },
  reason: { kind: "museum", venueName: "MoMA" },
});

function useHarness(current = session) {
  return { suggestions: useSuggestions(current), toast: useToast() };
}

beforeEach(() => {
  jest.clearAllMocks();
  switchOwner("account:a", "scope-a");
  mockPeople = [person("maya"), person("priya")];
  mockFew = { data: { friendCount: 1, people: mockPeople }, loading: false };
  mockAll = { loading: true };
  mockAsked = [];
  mockMutations["suggestions:dismiss"] = jest.fn().mockResolvedValue(null);
  mockMutations["suggestions:restore"] = jest.fn().mockResolvedValue(null);
});

it("asks for everyone only when someone with enough friends needs people, and never for someone with few", async () => {
  const view = await renderHook(({ needed }: { needed: boolean }) => useSuggestions(session, { needed }), {
    initialProps: { needed: true },
  });
  expect(view.result.current).toMatchObject({ people: mockPeople, fewFriends: true, loading: false });
  expect(mockAsked).toEqual([{ fewerThan: 5 }]);

  mockFew = { data: { friendCount: 5, people: [] }, loading: false };
  mockAsked = [];
  await view.rerender({ needed: false });
  expect(view.result.current).toMatchObject({ people: [], fewFriends: false, loading: true });
  expect(mockAsked).toEqual([{ fewerThan: 5 }]);

  await view.rerender({ needed: true });
  expect(view.result.current).toMatchObject({ people: [], loading: true });
  mockAll = { data: { friendCount: 12, people: mockPeople }, loading: false };
  await view.rerender({ needed: true });
  expect(view.result.current).toMatchObject({ people: mockPeople, fewFriends: false, loading: false });
});

it("keeps the people on screen after a fifth friend until everyone's answer, for the same viewer only", async () => {
  const { result, rerender } = await renderHook(useHarness, { initialProps: session });
  const shown = () => result.current.suggestions.people.map((p) => p.profile.name);
  await act(async () => result.current.suggestions.dismiss(mockPeople[0]));
  const few = mockFew;
  mockFew = { data: { friendCount: 5, people: [] }, loading: false };
  await rerender({ ...session });
  expect(shown()).toEqual(["priya"]);
  mockAll = { data: { friendCount: 5, people: [person("omar")] }, loading: false };
  await rerender({ ...session });
  expect(shown()).toEqual(["omar"]);

  mockFew = few;
  await rerender({ ...session });
  mockFew = { data: { friendCount: 5, people: [] }, loading: false };
  mockAll = { error: new Error("offline"), loading: false };
  await rerender({ ...session });
  expect(shown()).toEqual([]);

  mockFew = few;
  await rerender({ ...session });
  mockFew = { data: { friendCount: 5, people: [] }, loading: false };
  mockAll = { loading: true };
  await rerender({ ...session, key: "b" });
  expect(shown()).toEqual([]);
});

it("asks a server that does not know the limit yet for everyone", async () => {
  mockFew = { error: new Error("ArgumentValidationError"), loading: false };
  mockAll = { data: { friendCount: 1, people: mockPeople }, loading: false };
  const { result } = await renderHook(() => useSuggestions(session, { needed: false }));
  expect(result.current).toMatchObject({ people: mockPeople, fewFriends: true, loading: false });
});

it("resets dismissals when the viewer changes and ignores the old Undo action", async () => {
  const { result, rerender } = await renderHook(useHarness, { initialProps: session });
  await act(async () => result.current.suggestions.dismiss(mockPeople[0]));
  const undo = result.current.toast!.action!.onPress;
  expect(result.current.suggestions.people.map((p) => p.profile.name)).toEqual(["priya"]);
  await act(() => switchOwner("account:b", "scope-b"));
  await rerender({ ...session, key: "b", scope: "scope-b", token: "token-b", profileId: "viewer-b" as never });
  expect(result.current.suggestions.people.map((p) => p.profile.name)).toEqual(["maya", "priya"]);
  await act(async () => undo());
  expect(mockMutations["suggestions:restore"]).not.toHaveBeenCalled();
});

it.each(["resolve", "reject"] as const)("ignores an old viewer's late %s after a new dismissal", async (outcome) => {
  let settle!: () => void;
  mockMutations["suggestions:dismiss"].mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        settle = () => (outcome === "resolve" ? resolve(null) : reject(new Error("old request failed")));
      }),
  );
  const { result, rerender } = await renderHook(useHarness, { initialProps: session });
  await act(async () => result.current.suggestions.dismiss(mockPeople[0]));
  expect(mockOptions).toHaveBeenCalledWith(expect.objectContaining({ auth: "token-a" }));
  await act(() => switchOwner("account:b", "scope-b"));
  await rerender({ ...session, key: "b", scope: "scope-b", token: "token-b", profileId: "viewer-b" as never });
  await act(async () => result.current.suggestions.dismiss(mockPeople[0]));
  const { toast } = result.current;
  await act(async () => settle());
  expect(result.current.toast).toBe(toast);
  expect(result.current.suggestions.people.map((p) => p.profile.name)).toEqual(["priya"]);
});
// A shown toast schedules its own dismissal; clearing it leaves no timer behind.
afterEach(() => dismissToast());

it("hides a dismissed person at once and brings them back with Undo", async () => {
  const { result } = await renderHook(useHarness);
  await act(async () => result.current.suggestions.dismiss(mockPeople[0]));
  expect(result.current.suggestions.people.map((p) => p.profile.name)).toEqual(["priya"]);
  expect(mockMutations["suggestions:dismiss"]).toHaveBeenCalledWith({ profileId: "maya", scope: "scope-a" });
  expect(result.current.toast).toMatchObject({ message: "Suggestion hidden.", action: { label: "Undo" } });

  await act(async () => result.current.toast!.action!.onPress());
  expect(mockMutations["suggestions:restore"]).toHaveBeenCalledWith({ profileId: "maya", scope: "scope-a" });
  expect(result.current.suggestions.people.map((p) => p.profile.name)).toEqual(["maya", "priya"]);
});

it("shows the person again with a retry when hiding fails", async () => {
  mockMutations["suggestions:dismiss"].mockRejectedValue(new Error("offline"));
  const { result } = await renderHook(useHarness);
  await act(async () => result.current.suggestions.dismiss(mockPeople[0]));
  expect(result.current.suggestions.people.map((p) => p.profile.name)).toEqual(["maya", "priya"]);
  expect(result.current.toast).toMatchObject({
    message: "Couldn’t hide this suggestion.",
    action: { label: "Retry" },
  });
});

it("keeps the person hidden with a retry when restoring fails", async () => {
  mockMutations["suggestions:restore"].mockRejectedValueOnce(new Error("offline"));
  const { result } = await renderHook(useHarness);
  await act(async () => result.current.suggestions.dismiss(mockPeople[0]));
  await act(async () => result.current.toast!.action!.onPress());
  expect(result.current.suggestions.people.map((p) => p.profile.name)).toEqual(["priya"]);
  expect(result.current.toast).toMatchObject({
    message: "Couldn’t restore this suggestion.",
    action: { label: "Retry" },
  });
  await act(async () => result.current.toast!.action!.onPress());
  expect(mockMutations["suggestions:restore"]).toHaveBeenCalledTimes(2);
  expect(result.current.suggestions.people.map((p) => p.profile.name)).toEqual(["maya", "priya"]);
});

function deferDismiss() {
  let settle!: () => void;
  mockMutations["suggestions:dismiss"].mockImplementationOnce(
    () =>
      new Promise((resolve) => {
        settle = () => resolve(null);
      }),
  );
  return () => settle();
}

it("finishes a hide across a network change and still offers Undo", async () => {
  const settle = deferDismiss();
  const { result, rerender } = await renderHook(useHarness, { initialProps: session });
  await act(async () => result.current.suggestions.dismiss(mockPeople[0]));
  await rerender({ ...session, key: "a:offline", status: "offline", offline: true });
  await rerender({ ...session, key: "a:online" });
  expect(result.current.suggestions.people.map((p) => p.profile.name)).toEqual(["priya"]);
  await act(async () => settle());
  expect(result.current.toast).toMatchObject({ message: "Suggestion hidden.", action: { label: "Undo" } });
  expect(result.current.suggestions.people.map((p) => p.profile.name)).toEqual(["priya"]);
});

it("confirms a hide that settles after its screen closes", async () => {
  const settle = deferDismiss();
  const toast = await renderHook(useToast);
  const screen = await renderHook(() => useSuggestions(session));
  await act(async () => screen.result.current.dismiss(mockPeople[0]));
  await screen.unmount();
  await act(async () => settle());
  expect(toast.result.current).toMatchObject({ message: "Suggestion hidden.", action: { label: "Undo" } });
});

it("sends one write per person until it settles", async () => {
  const settle = deferDismiss();
  const { result } = await renderHook(useHarness);
  const { dismiss } = result.current.suggestions;
  await act(async () => {
    dismiss(mockPeople[0]);
    dismiss(mockPeople[0]);
  });
  expect(mockMutations["suggestions:dismiss"]).toHaveBeenCalledTimes(1);
  await act(async () => settle());
  const undo = result.current.toast!.action!.onPress;
  await act(async () => {
    undo();
    undo();
  });
  expect(mockMutations["suggestions:restore"]).toHaveBeenCalledTimes(1);
});
