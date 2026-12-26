import { act, render, screen } from "@testing-library/react-native";

import { reportError } from "@/lib/observability";

import { DisplayMedia } from "./display-media";

type Request = { uri: string; token?: string; answer: (result: "picture" | keyof typeof mockResults) => Promise<void> };
type MockImage = {
  source: { uri: string; headers?: { Authorization: string } } | string;
  onLoad: (event: object) => void;
  onError: (event: { error: string }) => void;
};
const mockRequests: Request[] = [];
const mockResults = {
  lost: "The network connection was lost.",
  verloren: "Die Netzwerkverbindung wurde unterbrochen.",
  refused: "Download marked as failed because of invalid response status code 404",
};
let mockOnNetwork: ((state: { isConnected: boolean; isInternetReachable: boolean }) => void) | undefined;

jest.mock("expo-network", () => ({
  addNetworkStateListener: (listener: typeof mockOnNetwork) => {
    mockOnNetwork = listener;
    return { remove: jest.fn() };
  },
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
// Like the native view, an image asks for its picture when it mounts and again on every prop change.
jest.mock("expo-image", () => {
  const { useEffect } = jest.requireActual("react");
  const { View } = jest.requireActual("react-native");
  const testing = jest.requireActual("@testing-library/react-native");
  return {
    Image: ({ source, onLoad, onError, ...props }: MockImage) => {
      const nativeProps = JSON.stringify({ source, ...props });
      const ask = () => {
        if (typeof source === "string") return;
        mockRequests.push({
          uri: source.uri,
          token: source.headers?.Authorization,
          answer: (result) =>
            testing.act(async () => (result === "picture" ? onLoad({}) : onError({ error: mockResults[result] }))),
        });
      };
      // oxlint-disable-next-line react-hooks/exhaustive-deps -- only native props make the view load
      useEffect(ask, [nativeProps]);
      return <View accessibilityRole="image" {...props} />;
    },
  };
});

const NAMES = ["Irises", "Haystacks", "The Bridge"];
const photo = (name: string, variant?: "crop") => ({
  kind: "photo" as const,
  width: 300,
  height: 400,
  reference: { kind: "sharedVisit" as const, postId: "post", itemId: name as never, photoLocalId: "photo", variant },
});
const pictures = (names = NAMES, token = "first", fit?: "cover") =>
  names.map((name) => (
    <DisplayMedia key={name} media={photo(name)} label={name} width={90} height={120} token={token} fit={fit} />
  ));
const take = () => mockRequests.splice(0);
const pass = (ms: number) => act(async () => jest.advanceTimersByTime(ms));
const asked = ({ uri }: (typeof mockRequests)[number]) => new URL(uri).searchParams.get("itemId");
const online = () => act(async () => mockOnNetwork?.({ isConnected: true, isInternetReachable: true }));
const loseEverythingFor = async (seconds: number) => {
  for (let second = 0; second <= seconds; second += 1) {
    for (const request of take()) await request.answer("lost");
    await pass(1_000);
  }
  for (const request of take()) await request.answer("lost");
};
const blank = () => screen.queryAllByRole("image", { name: /: image unavailable$/ }).length;

beforeAll(() => {
  process.env.EXPO_PUBLIC_CONVEX_SITE_URL = "https://test.convex.site";
});
beforeEach(() => {
  jest.useFakeTimers();
  jest.mocked(reportError).mockClear();
  take();
});
afterEach(async () => {
  // Long enough for the next test to start as after a quiet spell.
  await pass(120_000);
  jest.useRealTimers();
});

it.each([
  ["", "lost"],
  [" on a phone set to another language", "verloren"],
] as const)("brings back every picture lost to a short connection drop%s, without reporting it", async (_, lost) => {
  await render(<>{pictures()}</>);
  for (const request of take()) await request.answer(lost);
  expect(blank()).toBe(3);
  expect(take()).toHaveLength(0);
  await pass(2_000);
  const [first, ...early] = take();
  expect(early).toHaveLength(0);
  // The placeholder stays while the picture is asked for again.
  expect(blank()).toBe(3);
  await first!.answer("picture");
  const rest = take();
  expect(rest).toHaveLength(2);
  for (const request of rest) await request.answer("picture");
  expect(blank()).toBe(0);
  for (const name of NAMES) expect(screen.getByRole("image", { name })).toBeOnTheScreen();
  await pass(120_000);
  expect(take()).toHaveLength(0);
  expect(reportError).not.toHaveBeenCalled();
});

it("asks for one picture at a time, less and less often, while a long outage lasts", async () => {
  await render(<>{pictures()}</>);
  for (const request of take()) await request.answer("lost");
  const perMinute = [];
  for (let minute = 0; minute < 10; minute += 1) {
    let asked = 0;
    for (let second = 0; second < 60; second += 1) {
      await pass(1_000);
      const requests = take();
      expect(requests.length).toBeLessThanOrEqual(1);
      asked += requests.length;
      for (const request of requests) await request.answer("lost");
    }
    perMinute.push(asked);
  }
  expect(perMinute[0]).toBeLessThanOrEqual(6);
  expect(perMinute.slice(2).every((asked) => asked <= 2)).toBe(true);
  expect(blank()).toBe(3);
  expect(reportError).not.toHaveBeenCalled();
  // The connection is back: within half a minute, however long it was gone.
  await pass(30_000);
  await take()[0]!.answer("picture");
  for (const request of take()) await request.answer("picture");
  expect(blank()).toBe(0);
});

it("asks as quickly again when the connection drops a second time", async () => {
  const view = await render(<>{pictures()}</>);
  for (const request of take()) await request.answer("lost");
  for (let second = 0; second < 30; second += 1) {
    await pass(1_000);
    for (const request of take()) await request.answer("lost");
  }
  await online();
  for (let requests = take(); requests.length > 0; requests = take()) {
    for (const request of requests) await request.answer("picture");
  }
  expect(blank()).toBe(0);
  await view.rerender(<>{pictures(NAMES, "renewed")}</>);
  for (const request of take()) await request.answer("lost");
  await pass(2_000);
  expect(take()).toHaveLength(1);
});

it("asks soon again after a long outage when a picture is lost for the first time", async () => {
  const view = await render(<>{pictures(["Irises", "The Bridge"])}</>);
  await loseEverythingFor(100);
  await view.rerender(<>{pictures(["Irises", "The Bridge", "Sunflowers"])}</>);
  for (const request of take()) await request.answer("lost");
  await pass(2_000);
  expect(take()).toHaveLength(1);
});

it("asks soon again when the phone is back online but the first picture still fails", async () => {
  await render(<>{pictures()}</>);
  await loseEverythingFor(100);
  await online();
  for (const request of take()) await request.answer("lost");
  await pass(3_000);
  expect(take()).toHaveLength(1);
});

it("asks at most once every two seconds while the phone keeps switching between online and offline", async () => {
  await render(<>{pictures()}</>);
  await loseEverythingFor(100);
  let count = 0;
  for (let step = 0; step < 100; step += 1) {
    await act(async () => mockOnNetwork?.({ isConnected: false, isInternetReachable: false }));
    await online();
    const requests = take();
    count += requests.length;
    for (const request of requests) await request.answer("lost");
    await pass(100);
  }
  expect(count).toBeGreaterThanOrEqual(3);
  expect(count).toBeLessThanOrEqual(6);
});

it("asks soon again when a long outage ends for one picture only", async () => {
  const names = Array.from({ length: 8 }, (_, index) => `Study ${index}`);
  await render(<>{pictures(names)}</>);
  await loseEverythingFor(100);
  let [first] = take();
  while (!first) {
    await pass(1_000);
    [first] = take();
  }
  await first.answer("picture");
  for (const request of take()) await request.answer("lost");
  await pass(2_000);
  expect(take()).toHaveLength(1);
});

it("still asks for the last picture when the ones before it left the screen", async () => {
  const names = Array.from({ length: 8 }, (_, index) => `Study ${index}`);
  const view = await render(<>{pictures(names)}</>);
  for (const request of take()) await request.answer("lost");
  await pass(2_000);
  await take()[0]!.answer("picture");
  expect(take()).toHaveLength(6);
  await view.rerender(<>{pictures(["Study 7"])}</>);
  await pass(2_000);
  expect(take().map(asked)).toEqual(["Study 7"]);
});

it("lets a connection that drops after every single picture cost only a few requests", async () => {
  const names = Array.from({ length: 40 }, (_, index) => `Study ${index}`);
  await render(<>{pictures(names)}</>);
  for (const request of take()) await request.answer("lost");
  let count = 0;
  while (blank() > 0) {
    await pass(1_000);
    const [first, ...rest] = take();
    if (!first) continue;
    await first.answer("picture");
    const next = [...rest, ...take()];
    for (const request of next) await request.answer("lost");
    count += 1 + next.length;
  }
  expect(count).toBeLessThanOrEqual(7 * names.length);
});

it("keeps the others waiting when a picture loads that was not lost in this outage", async () => {
  const view = await render(<>{pictures(["Irises"])}</>);
  await take()[0]!.answer("lost");
  await pass(2_000);
  await take()[0]!.answer("picture");
  // Another outage. Pictures the phone still has keep loading.
  await view.rerender(<>{pictures(["Irises", "The Bridge", "Sunflowers"])}</>);
  for (const request of take()) await request.answer("lost");
  await view.rerender(<>{pictures(["Irises", "The Bridge", "Sunflowers", "Water Lilies"], "first", "cover")}</>);
  const cached = take();
  expect(cached.map(asked)).toEqual(["Irises", "Water Lilies"]);
  for (const request of cached) await request.answer("picture");
  expect(take()).toHaveLength(0);
});

it("asks at once when the phone comes back online", async () => {
  await render(<>{pictures()}</>);
  for (const request of take()) await request.answer("lost");
  await act(async () => mockOnNetwork?.({ isConnected: false, isInternetReachable: false }));
  expect(take()).toHaveLength(0);
  await online();
  await take()[0]!.answer("picture");
  for (const request of take()) await request.answer("picture");
  expect(blank()).toBe(0);
});

it("never asks again for a picture the server refuses, and reports it once", async () => {
  const onError = jest.fn();
  await render(
    <DisplayMedia media={photo("Irises")} label="Irises" width={90} height={120} token="first" onError={onError} />,
  );
  await take()[0]!.answer("refused");
  await pass(120_000);
  await online();
  expect(take()).toHaveLength(0);
  expect(blank()).toBe(1);
  expect(reportError).toHaveBeenCalledTimes(1);
  expect(onError).toHaveBeenCalledTimes(1);
});

it("keeps a picture blank that stopped being shared during the outage and still brings back the others", async () => {
  await render(<>{pictures()}</>);
  for (const request of take()) await request.answer("lost");
  await pass(2_000);
  await take()[0]!.answer("refused");
  for (const request of take()) await request.answer("picture");
  await pass(120_000);
  expect(take()).toHaveLength(0);
  expect(screen.getByRole("image", { name: "Irises: image unavailable" })).toBeOnTheScreen();
  expect(blank()).toBe(1);
  expect(reportError).toHaveBeenCalledTimes(1);
});

it("waits for a framed crop instead of falling back to the whole photo when the connection drops", async () => {
  const onError = jest.fn();
  await render(
    <DisplayMedia
      media={photo("Irises", "crop")}
      label="Irises"
      width={90}
      height={120}
      token="first"
      onError={onError}
    />,
  );
  await take()[0]!.answer("lost");
  await pass(2_000);
  const [again] = take();
  expect(again!.uri).toContain("variant=crop");
  await again!.answer("picture");
  expect(onError).not.toHaveBeenCalled();
});

it("stops asking for pictures that left the screen, and asks for the ones that stay", async () => {
  const view = await render(<>{pictures()}</>);
  for (const request of take()) await request.answer("lost");
  await pass(2_000);
  // The first picture leaves while it is being asked for, so its answer never comes.
  expect(take()).toHaveLength(1);
  await view.rerender(<>{pictures(["The Bridge"])}</>);
  await pass(5_000);
  const requests = take();
  expect(requests.map(asked)).toEqual(["The Bridge"]);
  await requests[0]!.answer("picture");
  await view.unmount();
  await pass(120_000);
  expect(take()).toHaveLength(0);
});

it("asks again with the new sign-in token when it was renewed during the outage", async () => {
  const view = await render(<>{pictures(["Irises"])}</>);
  await take()[0]!.answer("lost");
  await view.rerender(<>{pictures(["Irises"], "renewed")}</>);
  const [again] = take();
  expect(again!.token).toBe("Bearer renewed");
  await again!.answer("picture");
  await pass(120_000);
  expect(take()).toHaveLength(0);
  expect(blank()).toBe(0);
});
