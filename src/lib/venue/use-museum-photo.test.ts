import { act, renderHook } from "@testing-library/react-native";
import type { RequestForQueries } from "convex/react";
import { AppState, type AppStateStatus } from "react-native";

import type { DeviceStatus } from "@/lib/use-device-ready";

import { forgetMuseumPhotos, useCurrentMuseumPhoto, useMuseumPhoto } from "./use-museum-photo";
import type { VenueView } from "./use-venue";

const mockRequest = jest.fn();
const appStateListeners = new Set<(state: AppStateStatus) => void>();
let mockResults: Record<string, { photo: unknown; checked: boolean } | Error>;
// The museums each `useQueries` call subscribed to, newest last.
let mockAsked: string[][];
let mockDeviceStatus: DeviceStatus;
let mockVisit: VenueView["visit"];
let mockReady: VenueView["ready"];
jest.mock("convex/react", () => ({
  useQueries: (queries: RequestForQueries) => {
    mockAsked.push(Object.values(queries).map(({ args }) => (args as { venueId: string }).venueId));
    return Object.fromEntries(
      Object.entries(queries).map(([key, { args }]) => [key, mockResults[(args as { venueId: string }).venueId]]),
    );
  },
  useMutation: () => mockRequest,
}));
jest.mock("@/lib/use-device-ready", () => ({ useDeviceStatus: () => ({ status: mockDeviceStatus }) }));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
jest.mock("./use-venue", () => ({ useVenue: () => ({ visit: mockVisit, ready: mockReady }) }));

const aic = { kind: "seeded", venueId: "id-aic" as never, name: "Art Institute of Chicago" } as const;
const photo = { imageUrl: "https://commons.wikimedia.org/wiki/Special:FilePath/AIC.jpg?width=1280", pageUrl: "p" };

beforeEach(() => {
  forgetMuseumPhotos();
  appStateListeners.clear();
  jest.spyOn(AppState, "addEventListener").mockImplementation((_event, listener) => {
    appStateListeners.add(listener);
    return { remove: () => appStateListeners.delete(listener) };
  });
  mockRequest.mockReset().mockResolvedValue(null);
  mockResults = {};
  mockAsked = [];
  mockDeviceStatus = "ready";
  mockVisit = undefined;
  mockReady = { kind: "here", venue: aic };
});
afterEach(() => jest.restoreAllMocks());

async function appStateChanged(state: AppStateStatus) {
  await act(() => {
    for (const listener of appStateListeners) listener(state);
  });
}

it("asks once for a lookup of a museum nobody has seen yet", async () => {
  mockResults["id-aic"] = { photo: null, checked: false };
  const view = await renderHook(() => useCurrentMuseumPhoto());
  await view.rerender({});
  expect(view.result.current).toBeUndefined();
  expect(mockRequest.mock.calls).toEqual([[{ venueId: "id-aic" }]]);
});

it("retries a pending lookup when the app returns after the backend timeout without remounting", async () => {
  const now = jest.spyOn(Date, "now").mockReturnValue(1_000_000);
  mockResults["id-aic"] = { photo: null, checked: false };
  const view = await renderHook(() => useCurrentMuseumPhoto());
  await appStateChanged("inactive");
  await appStateChanged("background");
  expect(mockRequest).toHaveBeenCalledTimes(1);

  now.mockReturnValue(1_000_000 + 11 * 60_000);
  await appStateChanged("active");
  expect(mockRequest.mock.calls).toEqual([[{ venueId: "id-aic" }], [{ venueId: "id-aic" }]]);

  await view.unmount();
  await appStateChanged("active");
  expect(mockRequest).toHaveBeenCalledTimes(2);
});

it.each([photo, null])("stops foreground retries once the lookup has completed with %p", async (result) => {
  mockResults["id-aic"] = { photo: null, checked: false };
  const view = await renderHook(() => useCurrentMuseumPhoto());
  mockResults["id-aic"] = { photo: result, checked: true };
  await view.rerender({});
  await appStateChanged("background");
  await appStateChanged("active");
  expect(mockRequest).toHaveBeenCalledTimes(1);
  expect(view.result.current).toEqual(result ?? undefined);
});

it("retries only the current museum after switching venues", async () => {
  mockResults["id-aic"] = { photo: null, checked: false };
  const view = await renderHook(() => useCurrentMuseumPhoto());
  mockResults["id-met"] = { photo: null, checked: false };
  mockReady = { kind: "here", venue: { ...aic, venueId: "id-met" as never, name: "The Met" } };
  await view.rerender({});
  mockRequest.mockClear();
  await appStateChanged("background");
  await appStateChanged("active");
  expect(mockRequest.mock.calls).toEqual([[{ venueId: "id-met" }]]);
});

it("follows the open visit's museum, even away from it, and has none while several museums are undecided", async () => {
  mockResults["id-met"] = { photo, checked: true };
  mockVisit = {
    localId: "visit-1",
    venueId: "id-met" as never,
    venueName: "The Met",
    startedAt: 0,
    visitedOn: "2026-10-09",
    timeZone: "America/New_York",
  };
  expect((await renderHook(() => useCurrentMuseumPhoto())).result.current).toEqual(photo);

  mockVisit = undefined;
  mockReady = { kind: "choose" };
  expect((await renderHook(() => useCurrentMuseumPhoto())).result.current).toBeUndefined();
});

it.each([photo, null])(
  "asks nothing more once a lookup has finished with %p, even when shown again",
  async (result) => {
    const shown = { photo: result ?? undefined, settled: true };
    mockResults["id-aic"] = { photo: result, checked: true };
    const first = await renderHook(() => useMuseumPhoto("id-aic"));
    expect(first.result.current).toEqual(shown);
    expect(mockAsked.at(-1)).toEqual([]);
    await first.unmount();

    mockResults = {};
    mockAsked = [];
    const again = await renderHook(() => useMuseumPhoto("id-aic"));
    expect(again.result.current).toEqual(shown);
    expect(mockAsked.flat()).toEqual([]);
  },
);

it.each([{ photo: null, checked: false }, new Error("offline")])("keeps asking after %p", async (unfinished) => {
  mockResults["id-aic"] = unfinished;
  const view = await renderHook(() => useMuseumPhoto("id-aic"));
  expect(view.result.current).toEqual({ settled: true });
  expect(mockAsked.at(-1)).toEqual(["id-aic"]);

  mockResults["id-aic"] = { photo, checked: true };
  await view.rerender({});
  expect(view.result.current).toEqual({ photo, settled: true });
});

it("settles without a photo only once the device check has failed, not while it is pending", async () => {
  mockDeviceStatus = "pending";
  mockResults["id-aic"] = { photo, checked: true };
  const view = await renderHook(() => useMuseumPhoto("id-aic"));
  expect(view.result.current).toEqual({ settled: false });

  mockDeviceStatus = "failed";
  await view.rerender({});
  expect(view.result.current).toEqual({ settled: true });

  mockDeviceStatus = "ready";
  await view.rerender({});
  expect(view.result.current).toEqual({ photo, settled: true });

  // A photo already found stays while a changed account is checked again.
  mockDeviceStatus = "pending";
  await view.rerender({});
  expect(view.result.current).toEqual({ photo, settled: true });
});

it("shares a finished lookup with everything already showing the museum", async () => {
  const tile = await renderHook(() => useMuseumPhoto("id-aic"));
  const page = await renderHook(() => useMuseumPhoto("id-aic"));
  expect(page.result.current).toEqual({ settled: false });

  mockResults["id-aic"] = { photo, checked: true };
  await tile.rerender({});
  expect(page.result.current).toEqual({ photo, settled: true });
  expect(mockAsked.slice(-2)).toEqual([[], []]);
});

it("never shows one museum's photo for another", async () => {
  mockResults["id-aic"] = { photo, checked: true };
  const view = await renderHook(({ venueId }: { venueId: string }) => useMuseumPhoto(venueId), {
    initialProps: { venueId: "id-aic" },
  });
  await view.rerender({ venueId: "id-met" });
  expect(view.result.current).toEqual({ settled: false });

  const metPhoto = { ...photo, pageUrl: "met", author: "Jane Doe", license: "CC BY-SA 4.0" };
  mockResults["id-met"] = { photo: metPhoto, checked: true };
  await view.rerender({ venueId: "id-met" });
  expect(view.result.current.photo).toEqual(metPhoto);

  await view.rerender({ venueId: "id-aic" });
  expect(view.result.current.photo).toEqual(photo);
});
