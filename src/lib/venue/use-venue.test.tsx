import { act, render } from "@testing-library/react-native";
import { AppState, type AppStateStatus } from "react-native";

import type { NewVisit, Visit } from "@/db/schema";
import { anonymousOwner, getLocalOwner, invalidateOwnerIdentity, switchOwner } from "@/lib/account/owner-store";
import { museumDay } from "@/lib/journal/visit-date";
import { reportError } from "@/lib/observability";
import { calendarDate } from "@/shared/journal/limits";

import type { Id } from "../../../convex/_generated/dataModel";
import type { VenueCandidate } from "./resolve";
import {
  createVenueController,
  useVenue,
  VenueResolver,
  VisitInProgressError,
  type VenueController,
  type VenueView,
} from "./use-venue";

const mockActivateVisit = jest.fn();
const mockDiscardVisit = jest.fn();
const mockRequestPermission = jest.fn();
const mockGetPermission = jest.fn();
const mockGetPosition = jest.fn();
const mockPush = jest.fn();
const mockMutation = jest.fn();
const mockSearchNearby = jest.fn();
const mockNearest = jest.fn();
const mockFilterExcludedPlaces = jest.fn();
const mockInsertConfirmed = jest.fn();
const mockCoordinates = jest.fn();
const mockVenueName = jest.fn();
const mockSignPayload = jest.fn();
const mockRefresh = jest.fn();
const mockGetSetting = jest.fn();
const mockAuth = { isAuthenticated: true };
let mockReachable = true;
const mockSettings = new Map<string, string>();
const mockDeviceId = "this-phone" as Id<"devices">;
jest.mock("@/lib/journal/wrap-up", () => ({
  markWrapUp: async (owner: string, visitId: string) => {
    mockSettings.set(`wrapUpVisit:${owner}`, visitId);
  },
}));
const mockVisits = new Map<string, Visit>();
const mockLatestSaves = new Map<string, number>();
let mockNow = 1_000_000;
let mockUuid = 0;
let mockIntroduction: "pending" | "justEnded" | "over" = "over";
let mockPatchFailure: Error | undefined;

jest.mock("expo-location", () => ({
  Accuracy: { Balanced: 3 },
  requestForegroundPermissionsAsync: () => mockRequestPermission(),
  getForegroundPermissionsAsync: () => mockGetPermission(),
  getCurrentPositionAsync: (...args: unknown[]) => mockGetPosition(...args),
}));
jest.mock("expo-crypto", () => ({ randomUUID: () => `uuid-${++mockUuid}` }));
jest.mock("expo-router", () => ({ useRouter: () => ({ push: mockPush }) }));
jest.mock("@/lib/account/introduction", () => ({ useIntroduction: () => mockIntroduction }));
jest.mock("@/lib/use-device-ready", () => ({ useDeviceReady: () => mockAuth.isAuthenticated }));
jest.mock("convex/react", () => ({
  useQuery: (_query: unknown, args: unknown) => (args === "skip" ? undefined : { deviceId: mockDeviceId }),
}));
jest.mock("expo-network", () => ({
  useNetworkState: () => ({ isInternetReachable: mockReachable }),
}));
jest.mock("../../../convex/_generated/api", () => ({
  api: {
    devices: { me: "me" },
    museums: { confirmPoiVenue: "confirmPoiVenue" },
  },
}));
jest.mock("../../../modules/poi-search/src", () => ({
  getPoiSearch: () => ({
    searchNearby: (...args: unknown[]) => mockSearchNearby(...args),
  }),
}));
jest.mock("@/db/repos/settings", () => ({
  getSetting: (key: string) => mockGetSetting(key),
  listSettings: async (prefix: string) =>
    [...mockSettings].filter(([key]) => key.startsWith(prefix)).map(([key, value]) => ({ key, value })),
  setSetting: async (key: string, value: string) => {
    mockSettings.set(key, value);
  },
  removeSetting: async (key: string) => {
    mockSettings.delete(key);
  },
}));
jest.mock("@/db/repos/current-visit", () => ({
  activateVisit: (...args: unknown[]) => mockActivateVisit(...args),
  deactivateVisit: (localId: string, owner: string, at: number) => {
    if (mockPatchFailure) throw mockPatchFailure;
    const row = mockVisits.get(localId);
    if (!row) throw new Error("not_found");
    const earlier = row.endedAt ?? row.deletedAt;
    if (earlier === null) mockVisits.set(localId, { ...row, endedAt: at, syncedAt: null });
    for (const key of [`currentVisit:${owner}`, `manualVisit:${owner}`]) {
      if (mockSettings.get(key) === localId) mockSettings.delete(key);
    }
    mockSettings.set(`endedVisit:${owner}`, localId);
    return earlier ?? at;
  },
  visitSettingKeys: (owner: string) => ({
    current: `currentVisit:${owner}`,
    manual: `manualVisit:${owner}`,
    ended: `endedVisit:${owner}`,
    displacedPrefix: `displacedVisit:${owner}:`,
  }),
}));
jest.mock("@/db/repos/visits", () => ({
  upsertVisit: async (visit: NewVisit) => {
    const existing = mockVisits.get(visit.localId);
    const merged = {
      owner: "device:test-installation",
      endedAt: null,
      remoteVisitId: null,
      visitedOn: "1970-01-01",
      timeZone: "America/New_York",
      reflection: null,
      syncedAt: null,
      syncedBy: null,
      revision: 0,
      deletedAt: null,
      ...existing,
      ...Object.fromEntries(Object.entries(visit).filter(([, v]) => v !== undefined)),
    } as Visit;
    mockVisits.set(visit.localId, merged);
  },
  getVisit: async (localId: string, _owner: string, { discarded = false } = {}) => {
    const row = mockVisits.get(localId);
    return discarded || !row?.deletedAt ? row : undefined;
  },
  findVisitOnDay: async (venueId: string, visitedOn: string, _owner: string, { open = false } = {}) =>
    [...mockVisits.values()]
      .filter(
        (visit) =>
          visit.venueId === venueId
          && visit.visitedOn === visitedOn
          && !visit.deletedAt
          && (!open || visit.endedAt === null),
      )
      .sort((a, b) => (b.startedAt ?? -Infinity) - (a.startedAt ?? -Infinity))[0],
  patchVisit: async (localId: string, fields: Partial<Visit>) => {
    if (mockPatchFailure) throw mockPatchFailure;
    const row = mockVisits.get(localId);
    if (row) mockVisits.set(localId, { ...row, ...fields, syncedAt: null });
  },
  moveVisit: async (localId: string, to: Partial<Visit>) => {
    const row = mockVisits.get(localId);
    if (row) mockVisits.set(localId, { ...row, ...to, syncedAt: null });
  },
  latestVisitSaveAt: async (localId: string) => mockLatestSaves.get(localId),
  listOpenVisits: async () =>
    [...mockVisits.values()].filter(
      (visit) => visit.startedAt !== null && visit.endedAt === null && visit.deletedAt === null,
    ),
  discardVisit: (...args: unknown[]) => mockDiscardVisit(...args),
}));
jest.mock("@/lib/observability", () => ({
  reportError: jest.fn(),
  addBreadcrumb: jest.fn(),
}));
const mockMarkSeen = jest.fn();
jest.mock("@/lib/journal/visit-seen", () => ({
  markVisitSeen: (...args: unknown[]) => mockMarkSeen(...args),
}));
jest.mock("@/lib/attested-write", () => ({
  signPayload: (...args: unknown[]) => mockSignPayload(...args),
}));
jest.mock("@/lib/convex-client", () => ({
  convex: { mutation: (...args: unknown[]) => mockMutation(...args) },
}));
jest.mock("./venue-db", () => ({
  venueCoordinates: (...args: unknown[]) => mockCoordinates(...args),
  venueNameById: (...args: unknown[]) => mockVenueName(...args),
  openVenueDb: async () => "venue-db",
  nearest: (...args: unknown[]) => mockNearest(...args),
  filterExcludedPlaces: (...args: unknown[]) => mockFilterExcludedPlaces(...args),
  applyVenueMetadata: (...args: unknown[]) => mockInsertConfirmed(...args),
}));
let mockSyncRunning: Promise<void> | undefined;
jest.mock("@/lib/account/collection-sync", () => ({
  flushJournal: async () => {
    if (mockSyncRunning) await mockSyncRunning;
    mockSyncRunning = (async () => {
      for (const visit of mockVisits.values()) {
        if (visit.syncedAt !== null) continue;
        const result = await mockMutation("syncVisit", { ...visit });
        visit.remoteVisitId = result?.visitId ?? visit.remoteVisitId;
        visit.syncedAt = mockNow;
        visit.syncedBy = mockDeviceId;
      }
    })();
    try {
      await mockSyncRunning;
    } finally {
      mockSyncRunning = undefined;
    }
  },
}));
jest.mock("./refresh", () => ({
  refreshVenueTableInBackground: () => mockRefresh(),
}));

const met = { lat: 40.779444444, lng: -73.963333333 };
const metId = "id-met" as Id<"museums">;
const neueId = "id-neue" as Id<"museums">;
const metRow: VenueCandidate = {
  id: metId,
  key: "wikidata:Q160236",
  name: "Metropolitan Museum of Art",
  ...met,
  website: "https://www.metmuseum.org/",
  region: "new-york",
  distanceM: 40,
};
const neueRow: VenueCandidate = {
  ...metRow,
  id: neueId,
  key: "wikidata:Q1",
  name: "Neue Galerie",
  website: null,
  distanceM: 320,
};
const place = {
  name: "Corner Gallery",
  lat: 40.78,
  lng: -73.96,
  website: "https://corner.example",
  category: "unknown",
  distanceMeters: 80,
};
const signature = { nonce: "nonce", assertionBase64: "assertion", payloadJson: "{}" };
/** The server's answer for `place` once confirmed. */
const confirmation = {
  venueId: "id-corner",
  venue: { id: "id-corner", key: "poi:corner", region: "US", name: "Corner Gallery", lat: 40.8, lng: -73.9 },
};
const CURRENT = "currentVisit:device:test-installation";
const ENDED = "endedVisit:device:test-installation";
const DAY = 24 * 60 * 60 * 1000;
/** The phone's first midnight after the starting `mockNow`, in the America/Los_Angeles zone Jest pins. */
const NEXT_MIDNIGHT = 8 * 60 * 60 * 1000;
const PICKER = { pathname: "/venue-picker", params: { mode: "choose" } };
/** A museum picked from search on the museum's current day. */
const byHand = () => museumDay(met, mockNow);
/** A visit open on the books at a New York museum, dated by its start. */
const openVisitRow = (localId: string, venueId: Id<"museums">, startedAt: number): Visit => ({
  visibility: "private",
  owner: "device:test-installation",
  localId,
  venueId,
  venueName: venueId === metId ? "Met" : "Neue",
  startedAt,
  endedAt: null,
  remoteVisitId: null,
  visitedOn: calendarDate(startedAt, "America/New_York"),
  timeZone: "America/New_York",
  reflection: null,
  syncedAt: null,
  syncedBy: null,
  revision: 0,
  deletedAt: null,
});

const presetAppState = AppState.currentState;
afterAll(() => Object.assign(AppState, { currentState: presetAppState }));

let controller: VenueController;
let appStateListener: ((state: AppStateStatus) => void) | undefined;

beforeEach(() => {
  jest.resetAllMocks();
  Object.assign(AppState, { currentState: "active" });
  jest.spyOn(console, "warn").mockImplementation(() => {});
  jest.spyOn(Date, "now").mockImplementation(() => mockNow);
  jest.spyOn(AppState, "addEventListener").mockImplementation((_event, listener) => {
    appStateListener = listener;
    return { remove: jest.fn() };
  });
  mockNow = 1_000_000;
  mockUuid = 0;
  mockIntroduction = "over";
  mockPatchFailure = undefined;
  mockAuth.isAuthenticated = true;
  mockReachable = true;
  mockSettings.clear();
  mockVisits.clear();
  mockLatestSaves.clear();
  mockGetSetting.mockImplementation(async (key: string) => mockSettings.get(key));
  mockActivateVisit.mockImplementation(
    (
      visit: NewVisit,
      owner: string,
      options: {
        manual?: boolean;
        endPrevious?: { localId: string; at: number };
      },
    ) => {
      const old = options.endPrevious && mockVisits.get(options.endPrevious.localId);
      if (old) mockVisits.set(old.localId, { ...old, endedAt: options.endPrevious!.at, syncedAt: null });
      const existing = mockVisits.get(visit.localId);
      mockVisits.set(visit.localId, {
        owner,
        endedAt: null,
        remoteVisitId: null,
        reflection: null,
        syncedAt: null,
        syncedBy: null,
        revision: 0,
        deletedAt: null,
        ...Object.fromEntries(Object.entries(visit).filter(([, value]) => value !== undefined)),
        ...existing,
        startedAt: visit.startedAt,
      } as Visit);
      mockSettings.delete(`endedVisit:${owner}`);
      mockSettings.delete(`manualVisit:${owner}`);
      if (options.manual) mockSettings.set(`manualVisit:${owner}`, visit.localId);
      mockSettings.set(`currentVisit:${owner}`, visit.localId);
    },
  );
  mockDiscardVisit.mockImplementation((localId: string, owner: string, at: number) => {
    const row = mockVisits.get(localId);
    if (!row || row.deletedAt !== null) throw new Error("not_found");
    mockVisits.set(localId, { ...row, deletedAt: at, reflection: null, syncedAt: null });
    if (mockSettings.get(`currentVisit:${owner}`) === localId) mockSettings.set(`endedVisit:${owner}`, localId);
    for (const key of [`currentVisit:${owner}`, `manualVisit:${owner}`, `wrapUpVisit:${owner}`]) {
      if (mockSettings.get(key) === localId) mockSettings.delete(key);
    }
  });
  mockRequestPermission.mockResolvedValue({ granted: true });
  mockGetPermission.mockResolvedValue({ granted: true });
  mockGetPosition.mockResolvedValue({
    coords: { latitude: met.lat, longitude: met.lng },
    timestamp: mockNow,
  });
  mockNearest.mockResolvedValue([]);
  mockFilterExcludedPlaces.mockImplementation(async (_db, places) => places);
  mockSearchNearby.mockResolvedValue([]);
  mockMutation.mockImplementation(async (ref: string) =>
    ref === "syncVisit" ? { visitId: "remote-1" } : confirmation,
  );
  mockSignPayload.mockResolvedValue(signature);
  mockInsertConfirmed.mockResolvedValue(undefined);
  mockCoordinates.mockResolvedValue({ lat: 40.779, lng: -73.963 });
  mockVenueName.mockResolvedValue(undefined);
  controller = createVenueController();
});
afterEach(() => jest.restoreAllMocks());

async function mountResolver() {
  await act(() => render(<VenueResolver controller={controller} />));
  await act(() => controller.resolve());
}

describe("resolving the museum", () => {
  it("resolves a single nearby venue without a visit; the first save starts one dated by the shutter and syncs it", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    expect(mockGetPosition).toHaveBeenCalledWith({ accuracy: 3 });
    expect(mockNearest).toHaveBeenCalledWith("venue-db", { lat: met.lat, lng: met.lng, at: mockNow }, 400);
    expect(controller.getState().status).toBe("resolved");
    expect(controller.getContext()).toEqual({ venueId: "id-met" });
    expect(mockVisits.size).toBe(0);
    expect(mockMutation).not.toHaveBeenCalled();
    expect(controller.visitByDefault(metId)).toBe(true);
    const visit = await controller.visitForSave(metId, mockNow - 500);
    await controller.syncRemoteVisit();
    expect(visit).toMatchObject({
      localId: "uuid-1",
      venueId: "id-met",
      venueName: "Metropolitan Museum of Art",
      startedAt: mockNow - 500,
      timeZone: "America/New_York",
    });
    expect(controller.getContext()).toEqual({
      visitLocalId: "uuid-1",
      venueId: "id-met",
      visitId: "remote-1",
    });
    expect(mockMutation).toHaveBeenCalledWith(
      "syncVisit",
      expect.objectContaining({ venueId: "id-met", localId: "uuid-1" }),
    );
    expect(mockVisits.get("uuid-1")).toMatchObject({
      venueId: "id-met",
      startedAt: mockNow - 500,
      endedAt: null,
      remoteVisitId: "remote-1",
    });
    expect(mockSettings.get(CURRENT)).toBe("uuid-1");
  });

  it("reuses the fix for three minutes and asks again after the app was backgrounded", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await mountResolver();
    expect(mockGetPosition).toHaveBeenCalledTimes(1);
    mockNow += 2 * 60 * 1000;
    await act(() => controller.resolve());
    expect(mockGetPosition).toHaveBeenCalledTimes(1);
    await act(async () => {
      appStateListener?.("background");
      appStateListener?.("active");
    });
    expect(mockGetPosition).toHaveBeenCalledTimes(2);
    expect(mockVisits.size).toBe(0);
    expect(mockRefresh).toHaveBeenCalledTimes(1);
  });

  it("lists MapKit places when nothing seeded is near without opening the picker, and confirms one through the attested mutation", async () => {
    mockSearchNearby.mockResolvedValue([place]);
    await mountResolver();
    expect(mockSearchNearby).toHaveBeenCalledWith(met.lat, met.lng, 300);
    expect(controller.getState()).toMatchObject({
      status: "none",
      options: [{ kind: "poi", name: "Corner Gallery", distanceM: 80 }],
    });
    await act(async () => controller.promptChooser());
    expect(mockPush).not.toHaveBeenCalled();
    await act(() => controller.confirm(controller.getState().options[0]));
    const fields = {
      name: "Corner Gallery",
      lat: 40.78,
      lng: -73.96,
      website: "https://corner.example",
    };
    expect(mockSignPayload).toHaveBeenCalledWith({
      action: "museums.confirmPoiVenue",
      ...fields,
    });
    expect(mockMutation).toHaveBeenCalledWith("confirmPoiVenue", {
      ...fields,
      ...signature,
    });
    expect(mockInsertConfirmed).toHaveBeenCalledWith("venue-db", [
      expect.objectContaining({ id: "id-corner", name: "Corner Gallery" }),
    ]);
    // The start-visit map pins a listed museum only where its option says it is.
    expect(controller.getState().options).toEqual([expect.objectContaining({ kind: "seeded", lat: 40.8, lng: -73.9 })]);
    expect(controller.getContext()).toEqual({ venueId: "id-corner" });
    expect(mockVisits.size).toBe(0);
    await expect(controller.visitForSave("id-corner" as Id<"museums">, mockNow)).resolves.toMatchObject({
      venueId: "id-corner",
      venueName: "Corner Gallery",
    });
    expect(mockMutation).toHaveBeenCalledWith(
      "syncVisit",
      expect.objectContaining({ venueId: "id-corner", localId: "uuid-1" }),
    );
  });

  it("does not open the picker when MapKit finds nothing, and refuses a place on a device that cannot attest", async () => {
    await mountResolver();
    expect(controller.getState().status).toBe("none");
    expect(mockPush).not.toHaveBeenCalled();
    mockSignPayload.mockResolvedValue(null);
    await expect(
      controller.confirm({
        kind: "poi",
        name: "X",
        lat: 1,
        lng: 2,
        distanceM: 5,
        category: "unknown",
      }),
    ).rejects.toThrow("cannot confirm");
    expect(mockMutation).not.toHaveBeenCalled();
  });

  it("never opens the picker on launch or when the app comes back; only the camera asks", async () => {
    mockNearest.mockResolvedValue([metRow, neueRow]);
    await act(() => render(<VenueResolver controller={controller} />));
    await act(async () => {});
    mockNow += 5 * 60 * 1000;
    await act(async () => {
      appStateListener?.("background");
      appStateListener?.("active");
    });
    expect(mockGetPosition).toHaveBeenCalledTimes(2);
    expect(controller.getState().status).toBe("choose");
    expect(mockPush).not.toHaveBeenCalled();
    await act(async () => controller.promptChooser());
    expect(mockPush).toHaveBeenCalledWith(PICKER);
  });

  it("opens the picker only when the camera asks, not when the journal owner changes after an ask", async () => {
    const owner = getLocalOwner();
    mockNearest.mockResolvedValue([metRow, neueRow]);
    await mountResolver();
    await act(async () => controller.promptChooser());
    expect(mockPush).toHaveBeenCalledTimes(1);
    try {
      await act(async () => switchOwner("account:other", "other-scope"));
      await act(async () => {});
      expect(mockPush).toHaveBeenCalledTimes(1);
      expect(controller.getState().status).toBe("choose");
      await act(async () => controller.promptChooser());
      expect(mockPush).toHaveBeenCalledTimes(2);
    } finally {
      await act(async () => switchOwner(owner, "test-scope"));
    }
    expect(mockPush).toHaveBeenCalledTimes(2);
  });

  it("checks location only after the welcome", async () => {
    mockIntroduction = "pending";
    mockNearest.mockResolvedValue([metRow, neueRow]);
    const view = await render(<VenueResolver controller={controller} />);
    await act(async () => {});
    expect(mockGetPermission).not.toHaveBeenCalled();

    mockIntroduction = "justEnded";
    await act(() => view.rerender(<VenueResolver controller={controller} />));
    await act(async () => {});
    expect(mockGetPermission).toHaveBeenCalledTimes(1);
    expect(controller.getState().status).toBe("choose");
  });

  it("waits for the app to become active before locating after a launch in the background", async () => {
    Object.assign(AppState, { currentState: "background" });
    mockNearest.mockResolvedValue([metRow, neueRow]);
    await render(<VenueResolver controller={controller} />);
    await act(async () => {});
    expect(mockGetPosition).not.toHaveBeenCalled();

    Object.assign(AppState, { currentState: "active" });
    await act(async () => appStateListener?.("active"));
    expect(mockGetPosition).toHaveBeenCalledTimes(1);
    expect(controller.getState().status).toBe("choose");
  });

  it("leaves the system location prompt to a scan: launch and foreground only check the answer", async () => {
    mockGetPermission.mockResolvedValue({ granted: false });
    await mountResolver();
    expect(mockRequestPermission).not.toHaveBeenCalled();
    expect(controller.getState().status).toBe("denied");

    mockNearest.mockResolvedValue([metRow]);
    await act(() => controller.resolveForScan(mockNow));
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
    expect(controller.getContext()).toEqual({ venueId: "id-met" });
  });

  it("removes known excluded MapKit fallback places while retaining unknown places and other branches", async () => {
    const excluded = { ...place, name: "Transport Museum" };
    const otherBranch = { ...excluded, lat: excluded.lat + 0.002, distanceMeters: 240 };
    mockSearchNearby.mockResolvedValue([excluded, place, otherBranch]);
    mockFilterExcludedPlaces.mockResolvedValue([place, otherBranch]);
    await mountResolver();
    expect(mockFilterExcludedPlaces).toHaveBeenCalledWith("venue-db", [excluded, place, otherBranch]);
    expect(controller.getState().options).toEqual([
      expect.objectContaining({ kind: "poi", name: place.name, lat: place.lat }),
      expect.objectContaining({ kind: "poi", name: excluded.name, lat: otherBranch.lat }),
    ]);
    expect(mockMutation).not.toHaveBeenCalled();
    expect(mockVisits.size).toBe(0);
  });

  it("pauses the visit while an expired Allow Once leaves location unanswered, and still only pauses it once declined", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    const visit = await controller.visitForSave(metId, mockNow);
    controller.appStateChanged("background");
    mockGetPermission.mockResolvedValue({ granted: false, canAskAgain: true });
    await controller.resolve();
    expect(controller.getState().status).toBe("denied");
    expect(mockVisits.get(visit.localId)).toMatchObject({ endedAt: null });

    await expect(controller.resolveForScan(mockNow)).resolves.toMatchObject({
      venueId: "id-met",
      visitLocalId: visit.localId,
    });

    controller.appStateChanged("background");
    mockGetPermission.mockResolvedValue({ granted: false, canAskAgain: false });
    await controller.resolve();
    expect(controller.getState()).toMatchObject({ status: "denied", visit: { localId: visit.localId } });
    expect(mockVisits.get(visit.localId)).toMatchObject({ endedAt: null });
  });

  it("records the position-request lifecycle without copying native text into diagnostic fields", async () => {
    const cause = new Error("private native message with location and identifiers");
    mockGetPosition.mockImplementation(async () => {
      Object.assign(AppState, { currentState: "background" });
      throw cause;
    });
    await expect(controller.resolve()).resolves.toEqual({ failure: "unavailable" });
    expect(reportError).toHaveBeenCalledWith(cause, "venue.resolve", {
      level: "warning",
      data: {
        stage: "position",
        for_scan: false,
        app_state_at_start: "active",
        app_state_at_failure: "background",
      },
    });
    expect(mockGetPermission).toHaveBeenCalledTimes(1);
    expect(mockRequestPermission).not.toHaveBeenCalled();
    expect(mockGetPosition).toHaveBeenCalledTimes(1);
  });

  it("distinguishes a scan permission failure and bounds unknown lifecycle values", async () => {
    const cause = new Error("permission lookup failed");
    Object.assign(AppState, { currentState: "unexpected-private-value" });
    mockRequestPermission.mockRejectedValue(cause);
    await controller.resolveForScan(mockNow);
    expect(reportError).toHaveBeenCalledWith(cause, "venue.resolve", {
      level: "warning",
      data: {
        stage: "permission",
        for_scan: true,
        app_state_at_start: "unknown",
        app_state_at_failure: "unknown",
      },
    });
    expect(mockGetPosition).not.toHaveBeenCalled();
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
  });

  it("distinguishes lookup failures while retaining the successful fix", async () => {
    const cause = new Error("database lookup failed");
    Object.assign(AppState, { currentState: "inactive" });
    mockNearest.mockRejectedValue(cause);
    await expect(controller.resolve()).resolves.toEqual({ fix: { lat: met.lat, lng: met.lng, at: mockNow } });
    expect(reportError).toHaveBeenCalledWith(cause, "venue.resolve", {
      level: "warning",
      data: {
        stage: "lookup",
        for_scan: false,
        app_state_at_start: "inactive",
        app_state_at_failure: "inactive",
      },
    });
  });

  it("keeps the last venue when the fix fails and reports the error", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    await controller.visitForSave(metId, mockNow);
    mockNow += 10 * 60 * 1000;
    const cause = new Error("Calling the 'getCurrentPositionAsync' function has failed (kCLErrorDomain error 0.)");
    mockGetPosition.mockRejectedValue(cause);
    await expect(controller.resolve()).resolves.toEqual({ failure: "unavailable" });
    await controller.syncRemoteVisit();
    expect(controller.getContext()).toEqual({
      visitLocalId: "uuid-1",
      venueId: "id-met",
      visitId: "remote-1",
    });
    expect(controller.getState()).toMatchObject({ status: "resolved", error: "location" });
    expect(reportError).toHaveBeenCalledWith(cause, "venue.resolve", expect.objectContaining({ level: "warning" }));
  });

  it("tells a failed fix from a failed museum lookup, never keeping the native error text", async () => {
    const renders: VenueView[] = [];
    function Probe() {
      renders.push(useVenue(controller));
      return null;
    }
    await render(<Probe />);
    mockGetPosition.mockRejectedValue(new Error("Cannot obtain current location (kCLErrorDomain error 0.)"));
    await act(() => controller.resolve());
    expect(renders.at(-1)).toMatchObject({ status: "none", failure: "location" });

    mockNow += 10 * 60 * 1000;
    mockGetPosition.mockResolvedValue({ coords: { latitude: met.lat, longitude: met.lng }, timestamp: mockNow });
    mockNearest.mockRejectedValue(new Error("SQLITE_CORRUPT"));
    await act(async () => {
      await expect(controller.resolve()).resolves.toEqual({ fix: { lat: met.lat, lng: met.lng, at: mockNow } });
    });
    expect(renders.at(-1)).toMatchObject({ status: "none", failure: "lookup" });

    mockNearest.mockResolvedValue([metRow]);
    await act(async () => {
      await expect(controller.resolve()).resolves.toEqual({ fix: { lat: met.lat, lng: met.lng, at: mockNow } });
    });
    expect(renders.at(-1)?.failure).toBeUndefined();
  });

  it("lets a scan that arrives during a launch resolve still ask for location", async () => {
    mockGetPermission.mockResolvedValue({ granted: false });
    mockNearest.mockResolvedValue([metRow]);
    const launch = controller.resolve();
    const scan = controller.resolveForScan(mockNow);
    await expect(launch).resolves.toEqual({ failure: "denied" });
    await expect(scan).resolves.toEqual({ venueId: "id-met" });
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
    expect(controller.getState().status).toBe("resolved");
  });

  it("locates afresh for the next owner instead of joining a resolve the owner change superseded", async () => {
    mockNearest.mockResolvedValue([metRow]);
    const position = Promise.withResolvers<{ coords: { latitude: number; longitude: number } }>();
    const locating = Promise.withResolvers<void>();
    mockGetPosition.mockImplementationOnce(() => {
      locating.resolve();
      return position.promise;
    });
    const superseded = controller.resolve();
    await locating.promise;
    try {
      switchOwner("account:next", "test-scope");
      const next = controller.resolve();
      position.resolve({ coords: { latitude: met.lat, longitude: met.lng } });
      await expect(next).resolves.toEqual({ fix: { lat: met.lat, lng: met.lng, at: mockNow } });
      await superseded;
      expect(controller.getState()).toMatchObject({ status: "resolved", venue: { venueId: metId } });
    } finally {
      switchOwner("device:test-installation", "test-scope");
    }
  });

  it("answers a fresh fix without locating again", async () => {
    await controller.resolve();
    mockNow += 60 * 1000;
    await expect(controller.resolve()).resolves.toEqual({
      fix: { lat: met.lat, lng: met.lng, at: mockNow - 60 * 1000 },
    });
    expect(mockGetPosition).toHaveBeenCalledTimes(1);
  });
});

describe("the visit a save links to", () => {
  it("joins the visit open at the museum on the capture day and moves its start back to an earlier shutter", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    const first = await controller.visitForSave(metId, mockNow);
    expect(await controller.visitForSave(metId, mockNow + 60_000)).toMatchObject({
      localId: first.localId,
      startedAt: mockNow,
    });
    expect(await controller.visitForSave(metId, mockNow - 60_000)).toMatchObject({
      localId: first.localId,
      startedAt: mockNow - 60_000,
    });
    expect(mockVisits.get("uuid-1")).toMatchObject({
      startedAt: mockNow - 60_000,
      endedAt: null,
    });
    expect(controller.getState().visit?.startedAt).toBe(mockNow - 60_000);
    expect(mockVisits.size).toBe(1);
  });

  it("says whether each save started, joined or logged a past visit, even for saves queued together", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    const [first, second] = await Promise.all([
      controller.linkVisitForSave(metId, mockNow),
      controller.linkVisitForSave(metId, mockNow + 60_000),
    ]);
    expect(first).toMatchObject({ outcome: "started", visit: { localId: "uuid-1" } });
    expect(second).toMatchObject({ outcome: "joined", visit: { localId: "uuid-1" } });
    await expect(controller.linkVisitForSave(metId, mockNow - 60_000)).resolves.toMatchObject({
      outcome: "joined",
      visit: { localId: "uuid-1", startedAt: mockNow - 60_000 },
    });
    await expect(controller.linkVisitForSave(metId, mockNow - DAY)).resolves.toMatchObject({
      outcome: "past",
      visit: { localId: "uuid-2" },
    });
    await expect(controller.linkVisitForSave(metId, mockNow, { past: true })).resolves.toMatchObject({
      outcome: "joined",
      visit: { localId: "uuid-1" },
    });
  });

  it("gives a capture from an earlier day its own visit without disturbing the one open today", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    const today = await controller.visitForSave(metId, mockNow);
    const yesterday = await controller.visitForSave(metId, mockNow - DAY);
    expect(yesterday.localId).not.toBe(today.localId);
    expect(yesterday.visitedOn < today.visitedOn).toBe(true);
    expect(controller.getState().visit?.localId).toBe(today.localId);
    expect(mockVisits.get(today.localId)).toMatchObject({ endedAt: null });
    // Yesterday is over: the visit spans exactly its saves instead of staying open with nothing to close it.
    expect(mockVisits.get(yesterday.localId)).toMatchObject({
      startedAt: mockNow - DAY,
      endedAt: mockNow - DAY,
    });
    expect(mockSettings.get(CURRENT)).toBe(today.localId);
  });

  it("joins the visit already on the books for an earlier day instead of starting another, stretching it over the shutter", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    const today = await controller.visitForSave(metId, mockNow);
    const yesterday = await controller.visitForSave(metId, mockNow - DAY);
    await expect(controller.visitForSave(metId, mockNow - DAY + 60_000)).resolves.toMatchObject({
      localId: yesterday.localId,
      startedAt: mockNow - DAY,
    });
    await expect(controller.visitForSave(metId, mockNow - DAY - 60_000)).resolves.toMatchObject({
      localId: yesterday.localId,
      startedAt: mockNow - DAY - 60_000,
    });
    // A later save from that day moves the ending after its shutter; an earlier one moves only the start.
    expect(mockVisits.get(yesterday.localId)).toMatchObject({
      startedAt: mockNow - DAY - 60_000,
      endedAt: mockNow - DAY + 60_000,
    });
    expect(mockVisits.size).toBe(2);
    expect(controller.getState().visit?.localId).toBe(today.localId);
  });

  it("joins a visit created by hand for today at the museum, giving it the shutter as its start", async () => {
    const manual = { ...openVisitRow("manual", metId, mockNow), startedAt: null };
    mockVisits.set(manual.localId, manual);
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    await expect(controller.visitForSave(metId, mockNow)).resolves.toMatchObject({
      localId: "manual",
      startedAt: mockNow,
    });
    expect(mockVisits.get("manual")).toMatchObject({
      startedAt: mockNow,
      endedAt: null,
    });
    expect(controller.getContext()).toMatchObject({
      venueId: "id-met",
      visitLocalId: "manual",
    });
    expect(mockSettings.get(CURRENT)).toBe("manual");
  });

  it("never opens a second visit: a capture from before the open one began gets a visit spanning its saves", async () => {
    const openVisits = () => [...mockVisits.values()].filter((visit) => visit.endedAt === null);
    mockNearest.mockResolvedValueOnce([metRow]).mockResolvedValueOnce([{ ...neueRow, distanceM: 30 }]);
    await controller.resolve();
    const morning = mockNow;
    mockNow += 10 * 60 * 1000;
    await controller.resolve();
    expect(controller.getContext()).toEqual({ venueId: "id-neue" });
    await controller.visitForSave(neueId, mockNow);
    mockVenueName.mockResolvedValue("Metropolitan Museum of Art");
    const met = await controller.visitForSave(metId, morning);
    await expect(controller.visitForSave(metId, morning + 60_000)).resolves.toMatchObject({ localId: met.localId });
    expect(mockVisits.get(met.localId)).toMatchObject({
      venueId: "id-met",
      startedAt: morning,
      endedAt: morning + 60_000,
    });
    expect(openVisits().map((visit) => visit.localId)).toEqual(["uuid-1"]);
    expect(controller.getState().visit?.localId).toBe("uuid-1");
    expect(mockSettings.get(CURRENT)).toBe("uuid-1");
  });

  it("files saves sorted after the fact under the museum day's visit instead of opening one", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    const first = await controller.visitForSave(metId, mockNow - 60_000, { past: true });
    await expect(controller.visitForSave(metId, mockNow, { past: true })).resolves.toMatchObject({
      localId: first.localId,
    });
    expect(mockVisits.get(first.localId)).toMatchObject({ startedAt: mockNow - 60_000, endedAt: mockNow });
    expect(controller.getState().visit).toBeUndefined();
    expect(mockActivateVisit).not.toHaveBeenCalled();
    // An open visit at the museum takes them in.
    const open = await controller.visitForSave(metId, mockNow + 60_000);
    await expect(controller.visitForSave(metId, mockNow + 120_000, { past: true })).resolves.toMatchObject({
      localId: open.localId,
    });
  });

  it("files saves under a visit still open on another phone without ending it, until its museum day is over", async () => {
    const other = { ...openVisitRow("other-phone", metId, mockNow), remoteVisitId: "remote-1", syncedAt: mockNow };
    mockVisits.set(other.localId, other as Visit);
    await controller.hydrate();
    await expect(controller.visitForSave(metId, mockNow + 60_000, { past: true })).resolves.toMatchObject({
      localId: other.localId,
    });
    expect(mockVisits.get(other.localId)).toEqual(other);
    await controller.visitForSave(metId, mockNow - 60_000, { past: true });
    expect(mockVisits.get(other.localId)).toMatchObject({ startedAt: mockNow - 60_000, endedAt: null });
    expect(mockMarkSeen).not.toHaveBeenCalled();
    expect(controller.getState().visit).toBeUndefined();
    mockNow += DAY;
    await controller.visitForSave(metId, mockNow - DAY + 120_000, { past: true });
    expect(mockVisits.get(other.localId)).toMatchObject({ endedAt: mockNow - DAY + 120_000 });
  });

  it("never badges a visit that was not open as new: one filed after the fact, or one logged by hand that a save joins", async () => {
    const owner = "device:test-installation";
    const byHandVisit = { ...openVisitRow("manual", neueId, mockNow), startedAt: null };
    mockVisits.set(byHandVisit.localId, byHandVisit);
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    const past = await controller.visitForSave(metId, mockNow - 60_000, { past: true });
    await controller.visitForSave(neueId, mockNow, { past: true });
    expect(mockVisits.get("manual")).toMatchObject({ startedAt: mockNow, endedAt: mockNow });
    expect(mockMarkSeen.mock.calls).toEqual([
      [past.localId, owner],
      ["manual", owner],
    ]);
    // A visit that was open is new once it ends.
    const open = await controller.visitForSave(metId, mockNow);
    await controller.end(open.localId);
    expect(mockMarkSeen).not.toHaveBeenCalledWith(open.localId, owner);
  });

  it("files a save after the fact at its own museum while a visit is open at another", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    await controller.visitForSave(metId, mockNow);
    mockVenueName.mockResolvedValue("Neue Galerie");
    const neue = await controller.visitForSave(neueId, mockNow + 60_000, { past: true });
    expect(neue).toMatchObject({ venueId: "id-neue", venueName: "Neue Galerie" });
    expect(mockVisits.get(neue.localId)).toMatchObject({ endedAt: mockNow + 60_000 });
    expect(controller.getState().visit?.localId).toBe("uuid-1");
  });

  it("starts the visit for a capture whose museum is no longer the resolved one, naming it from the table", async () => {
    mockNearest.mockResolvedValueOnce([metRow]).mockResolvedValueOnce([]);
    await controller.resolve();
    mockNow += 10 * 60 * 1000;
    await controller.resolve();
    expect(controller.getContext()).toEqual({});
    mockVenueName.mockResolvedValue("Metropolitan Museum of Art");
    const visit = await controller.visitForSave(metId, mockNow - 5 * 60 * 1000);
    expect(mockVenueName).toHaveBeenCalledWith("id-met");
    expect(visit).toMatchObject({
      venueId: "id-met",
      venueName: "Metropolitan Museum of Art",
      startedAt: mockNow - 5 * 60 * 1000,
    });
    expect(controller.getState().visit?.localId).toBe(visit.localId);
    // Paused away from the museum: scans out here carry nothing.
    expect(controller.getContext()).toEqual({});
  });

  it("keeps a visit open at another museum until it is ended by hand; only then does a save there start one", async () => {
    mockMutation.mockImplementation(async (ref: string, args: { localId?: string }) =>
      ref === "syncVisit" ? { visitId: args.localId === "uuid-2" ? "remote-2" : "remote-1" } : {},
    );
    mockNearest.mockResolvedValueOnce([metRow]).mockResolvedValueOnce([{ ...neueRow, distanceM: 30 }]);
    await controller.resolve();
    await controller.visitForSave(metId, mockNow);
    mockNow += 10 * 60 * 1000;
    await controller.resolve();
    expect(controller.getContext()).toEqual({ venueId: "id-neue" });
    expect(controller.getState().visit?.localId).toBe("uuid-1");
    await expect(controller.visitForSave(neueId, mockNow)).rejects.toMatchObject({ visit: { localId: "uuid-1" } });
    expect(mockVisits.get("uuid-1")).toMatchObject({ endedAt: null });
    expect(mockVisits.size).toBe(1);
    await controller.end("uuid-1");
    await controller.visitForSave(neueId, mockNow);
    await controller.syncRemoteVisit();
    expect(controller.getContext()).toEqual({
      visitLocalId: "uuid-2",
      venueId: "id-neue",
      visitId: "remote-2",
    });
    expect(mockVisits.get("uuid-1")).toMatchObject({
      endedAt: mockNow,
      remoteVisitId: "remote-1",
    });
    expect(mockVisits.get("uuid-2")).toMatchObject({
      venueId: "id-neue",
      endedAt: null,
      remoteVisitId: "remote-2",
    });
    expect(mockSettings.get(CURRENT)).toBe("uuid-2");
  });

  it("carries a move of the open visit into the venue state and leaves it alone for another visit", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    const open = await controller.visitForSave(metId, mockNow);
    const to = { venueId: neueId, venueName: "Neue Galerie", visitedOn: open.visitedOn, timeZone: open.timeZone };
    await controller.move(open.localId, to);
    expect(controller.getState().visit).toMatchObject({ localId: open.localId, ...to, startedAt: open.startedAt });
    await controller.move("elsewhere", { ...to, venueId: metId, venueName: "Metropolitan Museum of Art" });
    expect(controller.getState().visit).toMatchObject({ localId: open.localId, venueId: neueId });
  });

  it("starts the server visit later when the session was not ready at the save", async () => {
    mockAuth.isAuthenticated = false;
    mockNearest.mockResolvedValue([metRow]);
    mockMutation.mockRejectedValue(new Error("unauthenticated"));
    const view = await render(<VenueResolver controller={controller} />);
    await act(async () => {
      await controller.resolve();
      await controller.visitForSave(metId, mockNow);
    });
    expect(controller.getContext()).toEqual({
      visitLocalId: "uuid-1",
      venueId: "id-met",
    });
    expect(mockVisits.get("uuid-1")).toMatchObject({ remoteVisitId: null });
    mockAuth.isAuthenticated = true;
    mockMutation.mockResolvedValue({ visitId: "remote-1" });
    await act(() => view.rerender(<VenueResolver controller={controller} />));
    expect(mockMutation).toHaveBeenLastCalledWith(
      "syncVisit",
      expect.objectContaining({ venueId: "id-met", localId: "uuid-1" }),
    );
    expect(controller.getContext()).toEqual({
      visitLocalId: "uuid-1",
      venueId: "id-met",
      visitId: "remote-1",
    });
  });
});

describe("scans", () => {
  it("lets a scan go out with the last context when the fix takes longer than three seconds", async () => {
    jest.useFakeTimers();
    try {
      mockGetPosition.mockReturnValue(new Promise(() => {}));
      const pending = controller.resolveForScan(mockNow);
      jest.advanceTimersByTime(3000);
      await expect(pending).resolves.toEqual({});
      expect(controller.getState().status).toBe("locating");
    } finally {
      jest.useRealTimers();
    }
  });

  it("carries the museum only until the first save, then the open visit, moved back to an earlier shutter", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await expect(controller.resolveForScan(mockNow)).resolves.toEqual({
      venueId: "id-met",
    });
    expect(mockVisits.size).toBe(0);
    await controller.visitForSave(metId, mockNow);
    await controller.syncRemoteVisit();
    await expect(controller.resolveForScan(mockNow + 1000)).resolves.toEqual({
      venueId: "id-met",
      visitLocalId: "uuid-1",
      visitId: "remote-1",
    });
    await expect(controller.resolveForScan(mockNow - 1000)).resolves.toEqual({
      venueId: "id-met",
      visitLocalId: "uuid-1",
      visitId: "remote-1",
    });
    expect(mockVisits.get("uuid-1")).toMatchObject({
      startedAt: mockNow - 1000,
    });
    expect(mockVisits.size).toBe(1);
  });

  it("never opens the sheet over a scan", async () => {
    mockNearest.mockResolvedValue([metRow, neueRow]);
    mockSearchNearby.mockResolvedValue([place]);
    await act(() => render(<VenueResolver controller={controller} />));
    mockPush.mockClear();
    mockNow += 5 * 60 * 1000;
    await act(() => controller.resolveForScan(mockNow));
    expect(controller.getState().status).toBe("choose");
    mockNearest.mockResolvedValue([]);
    mockNow += 5 * 60 * 1000;
    await act(() => controller.resolveForScan(mockNow));
    expect(controller.getState().options).toEqual([expect.objectContaining({ kind: "poi" })]);
    expect(mockPush).not.toHaveBeenCalled();
  });
});

describe("scanning while the camera keeps the museum current", () => {
  const MINUTE = 60 * 1000;
  const neueAlone = { ...neueRow, distanceM: 40 };
  const atMetVisit = { venueId: metId, visitLocalId: "uuid-1", visitId: "remote-1" };
  let close: (() => void) | undefined;
  const openCamera = () => (close = controller.keepLocated());
  /** Where the phone is, and how long Core Location takes to say so; without a place it fails to. */
  const position = (rows: VenueCandidate[] | undefined, delayMs: number) => async () => {
    await new Promise((resolve) => setTimeout(resolve, delayMs));
    if (!rows) throw new Error("Cannot obtain current location (kCLErrorDomain error 0.)");
    mockNearest.mockResolvedValue(rows);
    return { coords: { latitude: met.lat, longitude: met.lng } };
  };
  const phoneAt = (rows: VenueCandidate[] | undefined, delayMs: number) =>
    mockGetPosition.mockImplementation(position(rows, delayMs));
  const nextPhoneAt = (rows: VenueCandidate[] | undefined, delayMs: number) =>
    mockGetPosition.mockImplementationOnce(position(rows, delayMs));
  const elapse = (ms: number) => jest.advanceTimersByTimeAsync(ms);
  /** What the person gets and how long they waited for it. */
  async function timed<T>(pending: Promise<T>) {
    let done: { value: T } | undefined;
    void pending.then((value) => (done = { value }));
    let waited = 0;
    await elapse(0);
    while (!done) {
      await elapse(100);
      waited += 100;
    }
    return { value: done.value, waited };
  }
  async function scan() {
    const { value, waited } = await timed(controller.resolveForScan(Date.now()));
    return { context: value, waited };
  }

  beforeEach(async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    await controller.visitForSave(metId, mockNow);
    await controller.syncRemoteVisit();
    mockGetPosition.mockClear();
    mockRequestPermission.mockClear();
    // The clock moves with the timers, on top of `mockNow`.
    jest.useFakeTimers({ doNotFake: ["Date"] });
    const start = performance.now();
    jest.mocked(Date.now).mockImplementation(() => mockNow + performance.now() - start);
  });
  afterEach(() => {
    close?.();
    close = undefined;
    jest.useRealTimers();
  });

  it.each([1, 2, 4, 6])("sends the open visit at once %i minutes after the last fix", async (minutes) => {
    phoneAt([metRow], 2000);
    openCamera();
    await elapse(minutes * MINUTE);
    await expect(scan()).resolves.toEqual({ context: atMetVisit, waited: 0 });
  });

  it.each([2.5, 5])(
    "keeps the name on a walk to the next museum until a scan %d minutes in looks for itself",
    async (minutes) => {
      phoneAt([neueAlone], 1000);
      openCamera();
      await elapse(minutes * MINUTE);
      expect(controller.getContext()).toEqual(atMetVisit);
      await expect(scan()).resolves.toEqual({ context: { venueId: neueId }, waited: 1000 });
      expect(mockVisits.get("uuid-1")).toMatchObject({ endedAt: null });
    },
  );

  it("locates the phone for a tap on My location after a renewal found another museum", async () => {
    phoneAt([neueAlone], 1000);
    openCamera();
    await elapse(2.5 * MINUTE);
    await expect(timed(controller.resolve())).resolves.toMatchObject({
      value: { fix: { lat: met.lat } },
      waited: 1000,
    });
    expect(controller.getContext()).toEqual({ venueId: neueId });
  });

  it.each([
    ["the next renewal finds the museum again", () => elapse(2 * MINUTE), atMetVisit],
    [
      "the person confirms the museum",
      () => controller.confirm({ kind: "seeded", venueId: metId, name: "The Met" }),
      atMetVisit,
    ],
    [
      "the person picks a museum by hand",
      () => controller.confirm({ kind: "seeded", venueId: neueId, name: "Neue Galerie", manual: byHand() }),
      { venueId: neueId },
    ],
    ["the person continues without a museum", () => controller.dismiss(), {}],
  ])("forgets that a renewal found another museum once %s", async (_, settle, context) => {
    nextPhoneAt([neueAlone], 500);
    phoneAt([metRow], 500);
    openCamera();
    await elapse(2 * MINUTE + 10_000);
    await settle();
    const requests = mockGetPosition.mock.calls.length;
    await expect(scan()).resolves.toEqual({ context, waited: 0 });
    expect(mockGetPosition).toHaveBeenCalledTimes(requests);
  });

  it("forgets that a renewal found another museum when the journal owner changes", async () => {
    nextPhoneAt([neueAlone], 500);
    phoneAt([metRow], 500);
    openCamera();
    await elapse(2 * MINUTE + 10_000);
    try {
      switchOwner("account:next", "test-scope");
      await timed(controller.resolve());
      await expect(scan()).resolves.toEqual({ context: { venueId: metId }, waited: 0 });
    } finally {
      switchOwner("device:test-installation", "test-scope");
    }
  });

  it("lands on the next museum after a walk with the phone in a pocket, waiting for its first fix", async () => {
    phoneAt([metRow], 5000);
    openCamera();
    await elapse(2 * MINUTE);
    // The phone is pocketed while a renewal still looks for the old museum.
    close!();
    controller.appStateChanged("background");
    mockNow += 4 * MINUTE;
    phoneAt([neueAlone], 2500);
    controller.appStateChanged("active");
    openCamera();
    await elapse(1000);
    await expect(scan()).resolves.toEqual({ context: { venueId: neueId }, waited: 1500 });
    // One for the renewal, one for coming back.
    expect(mockGetPosition).toHaveBeenCalledTimes(2);
  });

  it("drops the answer of a renewal under way when the phone is pocketed", async () => {
    phoneAt([metRow], 5000);
    openCamera();
    await elapse(2 * MINUTE);
    expect(mockGetPosition).toHaveBeenCalledTimes(1);
    close!();
    controller.appStateChanged("background");
    await elapse(10_000);
    expect(controller.getContext()).toEqual(atMetVisit);
    expect(controller.getState().fix).toBeUndefined();
  });

  it("renews every two minutes while the camera is open, without syncing or showing a search", async () => {
    phoneAt([metRow], 500);
    mockMutation.mockClear();
    const statuses = new Set<string>();
    const unsubscribe = controller.subscribe(() => statuses.add(controller.getState().status));
    openCamera();
    await elapse(10 * MINUTE + 5000);
    expect(mockGetPosition).toHaveBeenCalledTimes(5);
    expect(mockMutation).not.toHaveBeenCalled();
    expect([...statuses]).toEqual(["resolved"]);
    unsubscribe();
    close!();
    await elapse(10 * MINUTE);
    expect(mockGetPosition).toHaveBeenCalledTimes(5);
  });

  it("keeps what a renewal under way finds after the camera closes, and locates no more", async () => {
    phoneAt([metRow], 5000);
    const before = controller.getState().fix!;
    openCamera();
    await elapse(2 * MINUTE);
    close!();
    await elapse(10 * MINUTE);
    expect(controller.getState().fix!.at - before.at).toBe(2 * MINUTE + 5000);
    expect(mockGetPosition).toHaveBeenCalledTimes(1);
  });

  it("locates once in two minutes at most, however often the camera opens and nothing answers", async () => {
    phoneAt(undefined, 30_000);
    await elapse(3 * MINUTE);
    for (let opened = 0; opened < 30; opened++) {
      openCamera();
      await elapse(1000);
      close!();
    }
    expect(mockGetPosition).toHaveBeenCalledTimes(1);
    openCamera();
    await elapse(1.5 * MINUTE);
    expect(mockGetPosition).toHaveBeenCalledTimes(2);
  });

  it("leaves it to a request already under way when the camera opens", async () => {
    await elapse(6 * MINUTE);
    phoneAt([neueAlone], 5000);
    const tap = timed(controller.resolve());
    await elapse(1000);
    openCamera();
    await tap;
    expect(controller.getContext()).toEqual({ venueId: neueId });
    expect(mockGetPosition).toHaveBeenCalledTimes(1);
  });

  describe("a scan or a tap on My location during a renewal", () => {
    beforeEach(() => elapse(6 * MINUTE));

    it("takes the renewal's answer when it comes first, and keeps to it", async () => {
      nextPhoneAt([metRow], 2500);
      openCamera();
      await elapse(1000);
      nextPhoneAt([neueAlone], 8000);
      await expect(scan()).resolves.toEqual({ context: atMetVisit, waited: 1500 });
      // The scan's own request is still out: the next scan does not join it, and its answer changes nothing.
      await expect(scan()).resolves.toEqual({ context: atMetVisit, waited: 0 });
      await elapse(10_000);
      expect(controller.getContext()).toEqual(atMetVisit);
    });

    it("waits for its own answer when the renewal finds another museum first", async () => {
      nextPhoneAt([neueAlone], 1000);
      openCamera();
      nextPhoneAt([metRow], 2000);
      await expect(scan()).resolves.toEqual({ context: atMetVisit, waited: 2000 });
    });

    it("takes its own answer when that comes first, and keeps to it", async () => {
      nextPhoneAt([metRow], 5000);
      openCamera();
      nextPhoneAt([neueAlone], 1000);
      await expect(scan()).resolves.toEqual({ context: { venueId: neueId }, waited: 1000 });
      await elapse(10_000);
      await expect(scan()).resolves.toEqual({ context: { venueId: neueId }, waited: 0 });
    });

    it("locates the phone itself without waiting for a renewal that fails", async () => {
      nextPhoneAt(undefined, 1500);
      openCamera();
      nextPhoneAt([neueAlone], 2000);
      await expect(scan()).resolves.toEqual({ context: { venueId: neueId }, waited: 2000 });
    });

    it("says nothing when its own request fails after the renewal answered", async () => {
      nextPhoneAt([metRow], 1000);
      openCamera();
      nextPhoneAt(undefined, 10_000);
      await expect(scan()).resolves.toEqual({ context: atMetVisit, waited: 1000 });
      await elapse(10_000);
      expect(reportError).not.toHaveBeenCalled();
      expect(controller.getState()).toMatchObject({ status: "resolved", error: undefined });
    });

    it("is not held up by a renewal that never answers", async () => {
      mockGetPosition.mockReturnValueOnce(new Promise(() => {}));
      openCamera();
      phoneAt([metRow], 500);
      await expect(timed(controller.resolve())).resolves.toMatchObject({
        value: { fix: { lat: met.lat } },
        waited: 500,
      });
      await elapse(5 * MINUTE);
      await expect(scan()).resolves.toEqual({ context: atMetVisit, waited: 0 });
    });
  });

  it("does not hold up a scan whose fix is still good behind a slow renewal", async () => {
    phoneAt([neueAlone], 30_000);
    openCamera();
    await elapse(2 * MINUTE + 1000);
    expect(mockGetPosition).toHaveBeenCalledTimes(1);
    await expect(scan()).resolves.toEqual({ context: atMetVisit, waited: 0 });
  });

  it("sends the last known museum and visit after three seconds when no fix ever comes", async () => {
    phoneAt([metRow], 60 * MINUTE);
    openCamera();
    await elapse(6 * MINUTE);
    await expect(scan()).resolves.toEqual({ context: atMetVisit, waited: 3000 });
  });

  it("stays silent when renewals fail; the scan then locates the phone and reports once", async () => {
    phoneAt(undefined, 0);
    openCamera();
    await elapse(10 * MINUTE + 5000);
    expect(mockGetPosition).toHaveBeenCalledTimes(5);
    expect(reportError).not.toHaveBeenCalled();
    expect(controller.getState()).toMatchObject({ status: "resolved", error: undefined });
    await expect(scan()).resolves.toEqual({ context: atMetVisit, waited: 0 });
    expect(reportError).toHaveBeenCalledTimes(1);
    expect(reportError).toHaveBeenCalledWith(expect.any(Error), "venue.resolve", expect.anything());
  });

  it.each([
    ["no museum near", []],
    [
      "several museums near and none chosen",
      [
        { ...neueRow, distanceM: 90 },
        { ...neueRow, id: "id-other" as Id<"museums"> },
      ],
    ],
    ["only a museum turned down today", [neueAlone]],
  ])(
    "keeps the museum and its fix through one stray reading with %s, and lets the next scan look",
    async (_, stray) => {
      // Turned down before coming to the Met.
      phoneAt([neueAlone], 0);
      controller.appStateChanged("background");
      await timed(controller.resolve());
      controller.dismiss();
      phoneAt([metRow], 0);
      controller.appStateChanged("background");
      await timed(controller.resolve());
      const { fix } = controller.getState();
      mockSearchNearby.mockClear();
      nextPhoneAt(stray, 500);
      phoneAt([metRow], 700);
      openCamera();
      await elapse(2 * MINUTE + 10_000);
      expect(controller.getState()).toMatchObject({ status: "resolved", options: [{ venueId: metId }] });
      expect(controller.getState().fix).toBe(fix);
      expect(mockSearchNearby).not.toHaveBeenCalled();
      await expect(scan()).resolves.toEqual({ context: atMetVisit, waited: 0 });
      await elapse(MINUTE);
      await expect(scan()).resolves.toEqual({ context: atMetVisit, waited: 700 });
    },
  );

  it("keeps renewing where several museums are near and the open visit names one", async () => {
    phoneAt([metRow, neueRow], 500);
    openCamera();
    await elapse(6 * MINUTE);
    await expect(scan()).resolves.toEqual({ context: atMetVisit, waited: 0 });
    expect(controller.getState().options).toHaveLength(2);
    expect(controller.getState().prompt).toBe(0);
  });

  it.each([
    ["several museums are near and none is chosen", [metRow, neueRow], () => {}],
    ["the person continues without a museum", [metRow], () => controller.dismiss()],
    ["the person continues without any of several museums", [metRow, neueRow], () => controller.dismiss()],
    ["no museum is near", [], () => {}],
  ])("leaves the phone alone while %s", async (_, rows, answer) => {
    await controller.end("uuid-1");
    controller.appStateChanged("background");
    phoneAt(rows, 0);
    await timed(controller.resolve());
    answer();
    mockGetPosition.mockClear();
    openCamera();
    await elapse(10 * MINUTE);
    expect(mockGetPosition).not.toHaveBeenCalled();
    expect(controller.getContext()).toEqual({});
  });

  it("does not bring a museum back when the person continues without one during a renewal", async () => {
    phoneAt([metRow, neueRow], 5000);
    openCamera();
    await elapse(2 * MINUTE);
    controller.dismiss();
    await elapse(10_000);
    await expect(scan()).resolves.toEqual({ context: {}, waited: 0 });
    await elapse(10 * MINUTE);
    expect(mockGetPosition).toHaveBeenCalledTimes(1);
  });

  it("never asks for access, and leaves the phone alone once access is refused", async () => {
    mockGetPermission.mockResolvedValue({ granted: false });
    mockRequestPermission.mockResolvedValue({ granted: false });
    openCamera();
    await elapse(5 * MINUTE);
    expect(mockRequestPermission).not.toHaveBeenCalled();
    await expect(scan()).resolves.toEqual({ context: {}, waited: 0 });
    await elapse(10 * MINUTE);
    expect(mockRequestPermission).toHaveBeenCalledTimes(1);
    expect(mockGetPosition).not.toHaveBeenCalled();
    expect(mockVisits.get("uuid-1")).toMatchObject({ endedAt: null });
  });

  it("leaves a museum picked by hand alone", async () => {
    await controller.confirm({ kind: "seeded", venueId: neueId, name: "Neue Galerie", manual: byHand() });
    openCamera();
    await elapse(10 * MINUTE);
    expect(mockGetPosition).not.toHaveBeenCalled();
    await expect(scan()).resolves.toEqual({ context: { venueId: neueId }, waited: 0 });
  });

  it("keeps a museum confirmed while a renewal was under way", async () => {
    phoneAt([metRow], 5000);
    openCamera();
    await elapse(2 * MINUTE);
    await controller.confirm({ kind: "seeded", venueId: neueId, name: "Neue Galerie" });
    await elapse(10_000);
    await expect(scan()).resolves.toEqual({ context: { venueId: neueId }, waited: 0 });
  });

  it("forgets a renewal the previous journal owner started", async () => {
    phoneAt([neueAlone], 5000);
    openCamera();
    await elapse(2 * MINUTE);
    try {
      switchOwner("account:next", "test-scope");
      await elapse(10_000);
      expect(controller.getContext()).toEqual({});
      expect(controller.getState().fix).toBeUndefined();
    } finally {
      switchOwner("device:test-installation", "test-scope");
    }
  });
});

it("stops watching for a fix once a scan has its answer", async () => {
  mockNearest.mockResolvedValue([metRow]);
  await controller.resolveForScan(mockNow);
  jest.mocked(Date.now).mockClear();
  // Reaches every listener, and one a scan left behind would check the age of the fix.
  controller.appStateChanged("background");
  expect(Date.now).not.toHaveBeenCalled();
});

it("sends a scan away from any museum without waiting for Apple Maps, whose places still fill the sheet", async () => {
  const places = Promise.withResolvers<(typeof place)[]>();
  mockSearchNearby.mockReturnValue(places.promise);
  await expect(controller.resolveForScan(mockNow)).resolves.toEqual({});
  expect(controller.getState()).toMatchObject({ status: "none", options: [] });
  await act(async () => places.resolve([place]));
  expect(controller.getState().options).toEqual([expect.objectContaining({ name: "Corner Gallery" })]);
});

describe("pausing, ending and the day", () => {
  it("after End, saves at that museum default to no visit for the day; choosing the museum starts a fresh visit and forgets the ending", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    await controller.visitForSave(metId, mockNow);
    await controller.end("uuid-1");
    expect(mockSettings.get(ENDED)).toBe("uuid-1");
    expect(controller.visitByDefault(metId)).toBe(false);
    expect(controller.visitByDefault(neueId)).toBe(true);
    mockNow += 5 * 60 * 1000;
    await controller.resolve();
    expect(controller.getContext()).toEqual({ venueId: "id-met" });
    expect(mockVisits.size).toBe(1);
    expect(controller.getState().visit).toBeUndefined();
    // A relaunch the same day remembers the ending.
    const relaunched = createVenueController();
    await relaunched.hydrate();
    await relaunched.resolve();
    expect(relaunched.getContext()).toEqual({ venueId: "id-met" });
    expect(relaunched.visitByDefault(metId)).toBe(false);
    await expect(relaunched.visitForSave(metId, mockNow)).resolves.toMatchObject({
      localId: "uuid-2",
      venueId: "id-met",
    });
    expect(relaunched.visitByDefault(metId)).toBe(true);
    expect(mockSettings.has(ENDED)).toBe(false);
    expect(relaunched.getContext()).toMatchObject({
      venueId: "id-met",
      visitLocalId: "uuid-2",
    });
  });

  it("confirming the museum in the sheet after End also makes its visit the default again", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    await controller.visitForSave(metId, mockNow);
    await controller.end("uuid-1");
    await controller.confirm(controller.getState().options[0]);
    expect(controller.visitByDefault(metId)).toBe(true);
    expect(mockVisits.size).toBe(1);
    const relaunched = createVenueController();
    await relaunched.hydrate();
    expect(relaunched.visitByDefault(metId)).toBe(true);
  });

  it("defaults to a visit again at that museum the next day after an ending by hand", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    await controller.visitForSave(metId, mockNow);
    await controller.end("uuid-1");
    mockNow += DAY;
    const relaunched = createVenueController();
    await relaunched.hydrate();
    expect(mockSettings.has(ENDED)).toBe(false);
    await relaunched.resolve();
    expect(relaunched.getContext()).toEqual({ venueId: "id-met" });
    expect(relaunched.visitByDefault(metId)).toBe(true);
  });

  it("ends the visit on End and syncs the ending", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    await controller.visitForSave(metId, mockNow);
    await controller.syncRemoteVisit();
    mockNow += 10 * 60 * 1000;
    await controller.end("uuid-1");
    await controller.syncRemoteVisit();
    expect(mockVisits.get("uuid-1")).toMatchObject({
      endedAt: mockNow,
      remoteVisitId: "remote-1",
    });
    expect(mockMutation).toHaveBeenCalledWith(
      "syncVisit",
      expect.objectContaining({ remoteVisitId: "remote-1", endedAt: mockNow }),
    );
    expect(mockSettings.has(CURRENT)).toBe(false);
    expect(controller.getState().visit).toBeUndefined();
    expect(controller.getContext()).toEqual({ venueId: "id-met" });
    await controller.end("uuid-1");
    expect(mockVisits.size).toBe(1);
  });

  it("discards the open visit as an ending and syncs it, so saves at its museum start no visit for the rest of the day", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    await controller.visitForSave(metId, mockNow);
    await controller.syncRemoteVisit();
    mockNow += 10 * 60 * 1000;
    await controller.discard("uuid-1");
    expect(mockVisits.get("uuid-1")).toMatchObject({ deletedAt: mockNow });
    expect(mockMutation).toHaveBeenLastCalledWith("syncVisit", expect.objectContaining({ deletedAt: mockNow }));
    expect(controller.getState().visit).toBeUndefined();
    expect(controller.visitByDefault(metId)).toBe(false);
    const relaunched = createVenueController();
    await relaunched.hydrate();
    expect(relaunched.getState().visit).toBeUndefined();
    expect(relaunched.visitByDefault(metId)).toBe(false);
  });

  it("keeps the open visit as it was when the phone cannot discard it, and discards it on a retry", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    await controller.visitForSave(metId, mockNow);
    await controller.syncRemoteVisit();
    const { visit } = controller.getState();
    const row = { ...mockVisits.get("uuid-1") };
    const settings = [...mockSettings];
    mockMutation.mockClear();
    mockNow += 10 * 60 * 1000;
    mockDiscardVisit.mockImplementationOnce(() => {
      throw new Error("Storage unavailable");
    });
    await expect(controller.discard("uuid-1")).rejects.toThrow("Storage unavailable");
    await controller.syncRemoteVisit();
    expect(mockVisits.get("uuid-1")).toEqual(row);
    expect([...mockSettings]).toEqual(settings);
    expect(mockMutation).not.toHaveBeenCalled();
    expect(controller.getState().visit).toEqual(visit);
    const relaunched = createVenueController();
    await relaunched.hydrate();
    expect(relaunched.getState().visit).toMatchObject({ localId: "uuid-1", startedAt: visit?.startedAt });

    await controller.discard("uuid-1");
    expect(mockVisits.get("uuid-1")).toMatchObject({ deletedAt: mockNow });
    expect(controller.getState().visit).toBeUndefined();
  });

  it("carries a move and a discard of the open visit into the venue state when the sync scope changes before they run", async () => {
    const owner = getLocalOwner();
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    const { localId, timeZone } = await controller.visitForSave(metId, mockNow);
    try {
      const moving = controller.move(localId, { venueId: neueId, venueName: "Neue Galerie", timeZone });
      switchOwner(owner, "next-scope");
      await moving;
      expect(controller.getState().visit).toMatchObject({ localId, venueId: neueId });
      const discarding = controller.discard(localId);
      switchOwner(owner, "later-scope");
      await discarding;
      expect(mockVisits.get(localId)).toMatchObject({ deletedAt: mockNow });
      expect(controller.getState().visit).toBeUndefined();
      expect(controller.visitByDefault(neueId)).toBe(false);
    } finally {
      switchOwner(owner, "test-scope");
    }
  });

  it.each(["endedAt", "deletedAt"] as const)(
    "closes the open visit once another device sets its %s, and a relaunch remembers the ending",
    async (field) => {
      mockNearest.mockResolvedValue([metRow]);
      await controller.resolve();
      await controller.visitForSave(metId, mockNow);
      mockVisits.set("uuid-1", { ...mockVisits.get("uuid-1")!, [field]: mockNow + 1000 });
      mockNow += 5000;
      await controller.syncRemoteVisit();
      expect(controller.getState().visit).toBeUndefined();
      expect(controller.visitByDefault(metId)).toBe(false);
      expect(mockSettings.has(CURRENT)).toBe(false);
      expect(mockSettings.get(ENDED)).toBe("uuid-1");
      expect(mockVisits.get("uuid-1")).toMatchObject({ [field]: mockNow - 4000 });
      const relaunched = createVenueController();
      await relaunched.hydrate();
      expect(relaunched.getState().visit).toBeUndefined();
      expect(relaunched.visitByDefault(metId)).toBe(false);
    },
  );

  it.each(["endedAt", "deletedAt"] as const)(
    "ends the visit at launch when another device set its %s while the app was closed",
    async (field) => {
      mockNearest.mockResolvedValue([metRow]);
      await controller.resolve();
      await controller.visitForSave(metId, mockNow);
      mockVisits.set("uuid-1", { ...mockVisits.get("uuid-1")!, [field]: mockNow + 1000 });
      mockNow += 5000;
      const relaunched = createVenueController();
      await relaunched.hydrate();
      expect(relaunched.getState().visit).toBeUndefined();
      expect(relaunched.visitByDefault(metId)).toBe(false);
      expect(mockSettings.has(CURRENT)).toBe(false);
      expect(mockSettings.get(ENDED)).toBe("uuid-1");
    },
  );

  it("restores the open visit when the sync scope changes while it loads", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    await controller.visitForSave(metId, mockNow);
    const relaunched = createVenueController();
    try {
      const hydration = relaunched.hydrate();
      switchOwner("device:test-installation", "next-scope");
      await hydration;
    } finally {
      switchOwner("device:test-installation", "test-scope");
    }
    expect(relaunched.getState()).toMatchObject({ hydrated: true, visit: { localId: "uuid-1" } });
  });

  it("lets a start that arrives while the open visit loads at launch replace that visit", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    const open = await controller.visitForSave(metId, mockNow);
    mockVenueName.mockResolvedValue(neueRow.name);
    const loading = Promise.withResolvers<void>();
    mockGetSetting.mockImplementationOnce(async (key: string) => {
      const value = mockSettings.get(key);
      await loading.promise;
      return value;
    });
    const relaunched = createVenueController();
    const hydration = relaunched.hydrate();
    const starting = relaunched.startVisit(neueId, { replaceVisitLocalId: open.localId });
    // Gives a start that skipped the queue every chance to finish before the load does.
    await new Promise((settle) => setTimeout(settle, 0));
    loading.resolve();
    const [, next] = await Promise.all([hydration, starting]);
    expect(relaunched.getState()).toMatchObject({ hydrated: true, visit: { localId: next.localId } });
    expect(mockSettings.get(CURRENT)).toBe(next.localId);
    expect(mockVisits.get(open.localId)?.endedAt).toBe(mockNow);
  });

  it("keeps the open visit through a sign-in that leaves the owner unchanged, and forgets it when the owner switches", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.hydrate();
    await controller.resolve();
    const { localId } = await controller.startVisit(metId);

    invalidateOwnerIdentity();
    switchOwner(anonymousOwner(), "test-scope");
    expect(controller.getState()).toMatchObject({ hydrated: true, visit: { localId } });

    switchOwner("account:someone");
    switchOwner(anonymousOwner(), "test-scope");
    expect(controller.getState().hydrated).toBe(false);
    expect(controller.getState().visit).toBeUndefined();
  });

  it("closes every visit left open from an earlier day at launch where its saves stopped, and queues the newest one's wrap-up", async () => {
    const startedAt = mockNow - 5 * 60 * 60 * 1000;
    const stale = {
      ...openVisitRow("stale", metId, startedAt),
      remoteVisitId: "remote-old" as Id<"visits">,
      visitedOn: "1969-12-31",
      timeZone: "UTC",
    };
    mockVisits.set("stale", stale);
    // Open on the books but named by no pointer, as a journal claim that kept the account's open visit leaves it.
    mockSettings.set("displacedVisit:device:test-installation:elsewhere", "elsewhere");
    mockVisits.set("elsewhere", {
      ...stale,
      localId: "elsewhere",
      venueId: neueId,
      venueName: "Neue",
      startedAt: startedAt + 60 * 60 * 1000,
      remoteVisitId: null,
    });
    mockLatestSaves.set("stale", startedAt + 2 * 60 * 60 * 1000);
    mockSettings.set(CURRENT, "stale");
    mockNearest.mockResolvedValue([metRow]);
    await mountResolver();
    expect(mockVisits.get("stale")).toMatchObject({ endedAt: startedAt + 2 * 60 * 60 * 1000 });
    expect(mockVisits.get("elsewhere")).toMatchObject({ endedAt: startedAt + 60 * 60 * 1000 });
    expect(mockSettings.get(CURRENT)).toBeUndefined();
    expect(mockSettings.get(ENDED)).toBe("stale");
    // Each closed with its review queued first; the later one replaces the earlier.
    expect(mockSettings.get("wrapUpVisit:device:test-installation")).toBe("elsewhere");
    // Yesterday's ending does not block today's visit at the same museum.
    expect(controller.visitByDefault(metId)).toBe(true);
    expect(controller.getContext()).toEqual({ venueId: "id-met" });
    expect(mockMutation).toHaveBeenCalledWith(
      "syncVisit",
      expect.objectContaining({ localId: "stale", endedAt: startedAt + 2 * 60 * 60 * 1000 }),
    );
  });

  it("does not restore a visit left open from an earlier day at launch", async () => {
    mockVisits.set("stale", openVisitRow("stale", metId, mockNow - DAY));
    mockSettings.set(CURRENT, "stale");
    const visits: unknown[] = [];
    const unsubscribe = controller.subscribe(() => visits.push(controller.getState().visit));
    await controller.hydrate();
    unsubscribe();
    expect(controller.getState().hydrated).toBe(true);
    expect(visits.filter(Boolean)).toEqual([]);
  });

  it("keeps a visit no pointer names open while its museum day lasts, so a visit there today reuses it", async () => {
    mockVisits.set("account", openVisitRow("account", metId, mockNow - 60 * 60 * 1000));
    mockVisits.set("device-today", openVisitRow("device-today", neueId, mockNow - 30 * 60 * 1000));
    mockVisits.set("device-yesterday", openVisitRow("device-yesterday", neueId, mockNow - DAY));
    mockLatestSaves.set("device-yesterday", mockNow - DAY + 30 * 60 * 1000);
    mockSettings.set(CURRENT, "account");
    await controller.hydrate();
    expect(controller.getState().visit).toMatchObject({ localId: "account" });
    expect(mockVisits.get("device-yesterday")).toMatchObject({ endedAt: mockNow - DAY + 30 * 60 * 1000 });
    expect(mockSettings.get("wrapUpVisit:device:test-installation")).toBe("device-yesterday");
    expect(mockVisits.get("device-today")).toMatchObject({ endedAt: null });
    expect(mockSettings.get(CURRENT)).toBe("account");
    expect(mockSettings.has(ENDED)).toBe(false);

    await controller.end("account");
    await expect(controller.startVisit(neueId)).resolves.toMatchObject({ localId: "device-today" });
    expect(mockSettings.get(CURRENT)).toBe("device-today");
  });

  it("leaves another phone's open visit from an earlier day to that phone, and closes this phone's own", async () => {
    await mountResolver();
    const synced = (localId: string, startedAt: number): Visit => ({
      ...openVisitRow(localId, neueId, startedAt),
      remoteVisitId: `remote-${localId}` as Id<"visits">,
      syncedAt: startedAt,
      syncedBy: localId as Id<"devices">,
    });
    // Pulled from the account: one this phone pushed, one another phone started and still names as its open visit.
    mockVisits.set("this-phone", synced("this-phone", mockNow - DAY));
    mockSettings.set("displacedVisit:device:test-installation:this-phone", "this-phone");
    mockVisits.set("other-phone", synced("other-phone", mockNow - DAY + 60 * 60 * 1000));
    const other = synced("other-edited", mockNow - DAY + 2 * 60 * 60 * 1000);
    mockVisits.set(other.localId, { ...other, reflection: "Edited here", syncedAt: null });
    const pushed = synced("other-pushed", mockNow - DAY + 3 * 60 * 60 * 1000);
    mockVisits.set(pushed.localId, { ...pushed, reflection: "Synced here", syncedBy: mockDeviceId });

    await createVenueController().hydrate();
    expect(mockVisits.get("other-phone")).toMatchObject({ endedAt: null });
    expect(mockVisits.get(other.localId)).toMatchObject({ endedAt: null });
    expect(mockVisits.get(pushed.localId)).toMatchObject({ endedAt: null });
    expect(mockVisits.get("this-phone")).toMatchObject({ endedAt: mockNow - DAY });
    expect(mockSettings.has("displacedVisit:device:test-installation:this-phone")).toBe(false);
    expect(mockSettings.get("wrapUpVisit:device:test-installation")).toBe("this-phone");
  });

  it("still restores the open visit when one no pointer names cannot close, and closes that one at the next launch", async () => {
    mockVisits.set("account", openVisitRow("account", metId, mockNow - 60 * 60 * 1000));
    mockVisits.set("orphan", openVisitRow("orphan", neueId, mockNow - DAY));
    mockSettings.set(CURRENT, "account");
    mockPatchFailure = new Error("disk I/O error");
    await controller.hydrate();
    expect(controller.getState().visit).toMatchObject({ localId: "account" });
    expect(reportError).toHaveBeenCalledWith(mockPatchFailure, "venue.visit.expire");
    expect(mockVisits.get("orphan")).toMatchObject({ endedAt: null });

    mockPatchFailure = undefined;
    await createVenueController().hydrate();
    expect(mockVisits.get("orphan")).toMatchObject({ endedAt: mockNow - DAY });
  });

  it("keeps a visit open past midnight while the app stays up, then closes it on the next foreground and lets a new one start", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    await controller.visitForSave(metId, mockNow);
    const lateSave = mockNow + 2 * 60 * 60 * 1000;
    mockNow = lateSave;
    await expect(controller.visitForSave(metId, mockNow)).resolves.toMatchObject({ localId: "uuid-1" });
    mockLatestSaves.set("uuid-1", lateSave);
    expect(mockVisits.get("uuid-1")).toMatchObject({ endedAt: null });
    mockNow += DAY;
    await controller.resolve();
    expect(controller.getContext()).toEqual({ venueId: "id-met" });
    expect(mockVisits.get("uuid-1")).toMatchObject({ endedAt: lateSave });
    expect(mockSettings.get("wrapUpVisit:device:test-installation")).toBe("uuid-1");
    expect(controller.visitByDefault(metId)).toBe(true);
    await expect(controller.visitForSave(metId, mockNow)).resolves.toMatchObject({ localId: "uuid-2" });
    expect(mockVisits.get("uuid-2")).toMatchObject({ endedAt: null });
  });

  it("queues an expired visit's wrap-up before closing it, so a close that fails keeps the review for the retry", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    const visit = await controller.visitForSave(metId, mockNow);
    mockNow += DAY;
    mockPatchFailure = new Error("disk I/O error");
    await controller.resolve();
    expect(reportError).toHaveBeenCalledWith(mockPatchFailure, "venue.visit.expire");
    expect(mockVisits.get(visit.localId)).toMatchObject({ endedAt: null });
    expect(mockSettings.get("wrapUpVisit:device:test-installation")).toBe(visit.localId);

    mockPatchFailure = undefined;
    await controller.resolve();
    expect(mockVisits.get(visit.localId)).toMatchObject({ endedAt: visit.startedAt });
    expect(mockSettings.get("wrapUpVisit:device:test-installation")).toBe(visit.localId);
  });
});

describe("the sheet", () => {
  it("keeps resolving local venues and confirming seeded choices while the server is offline", async () => {
    const remote = Promise.withResolvers<{ visitId: string }>();
    mockMutation.mockReturnValueOnce(remote.promise);
    mockNearest.mockResolvedValueOnce([metRow]).mockResolvedValueOnce([{ ...neueRow, distanceM: 30 }]);
    await controller.resolve();
    expect(controller.getContext()).toEqual({ venueId: "id-met" });
    await expect(controller.visitForSave(metId, mockNow)).resolves.toMatchObject({
      localId: "uuid-1",
    });
    mockNow += 5 * 60 * 1000;
    await controller.resolve();
    expect(controller.getContext()).toEqual({ venueId: "id-neue" });
    await controller.confirm(controller.getState().options[0]);
    expect(mockGetPosition).toHaveBeenCalledTimes(2);
    expect(mockVisits.get("uuid-1")?.endedAt).toBeNull();
    expect(controller.getState().visit?.localId).toBe("uuid-1");
    expect(controller.getContext()).toEqual({ venueId: "id-neue" });
    await controller.end("uuid-1");
    await expect(controller.visitForSave(neueId, mockNow)).resolves.toMatchObject({
      localId: "uuid-2",
      venueId: "id-neue",
    });
    expect(mockVisits.get("uuid-1")?.endedAt).toBe(mockNow);
    remote.resolve({ visitId: "remote-old" });
    await controller.syncRemoteVisit();
    expect(mockVisits.get("uuid-2")?.remoteVisitId).toBeTruthy();
  });

  it("honors Not here when a subsequent fix automatically finds the same venue", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    controller.dismiss();
    mockNow += 5 * 60 * 1000;
    await controller.resolve();
    expect(controller.getContext()).toEqual({});
    expect(mockVisits.size).toBe(0);
    await controller.confirm(controller.getState().options[0]);
    expect(controller.getContext()).toEqual({ venueId: "id-met" });
  });

  it("pauses the visit when Not here is tapped over its own museum; it stays open until ended by hand", async () => {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    await controller.visitForSave(metId, mockNow);
    await act(async () => {
      controller.dismiss();
    });
    expect(mockVisits.get("uuid-1")).toMatchObject({ endedAt: null });
    expect(controller.getState().visit?.localId).toBe("uuid-1");
    expect(controller.getContext()).toEqual({});
    expect(controller.visitByDefault(metId)).toBe(true);
  });

  it("ignores a POI confirmation dismissed while signing", async () => {
    mockSearchNearby.mockResolvedValue([place]);
    await controller.resolve();
    const signed = Promise.withResolvers<typeof signature>();
    mockSignPayload.mockReturnValue(signed.promise);
    const confirming = controller.confirm(controller.getState().options[0]);
    controller.dismiss();
    signed.resolve(signature);
    await expect(confirming).resolves.toBeUndefined();
    expect(controller.getContext()).toEqual({});
    expect(mockMutation).not.toHaveBeenCalled();
  });

  it("keeps a place chosen while journal sync sets the server scope for the same owner", async () => {
    const owner = getLocalOwner();
    mockSearchNearby.mockResolvedValue([place]);
    await controller.resolve();
    const signed = Promise.withResolvers<typeof signature>();
    mockSignPayload.mockReturnValue(signed.promise);
    const confirming = controller.confirm(controller.getState().options[0]);
    try {
      switchOwner(owner, "other-scope");
      signed.resolve({ nonce: "nonce", assertionBase64: "assertion", payloadJson: "{}" });
      await expect(confirming).resolves.toBe("id-corner");
    } finally {
      switchOwner(owner, "test-scope");
    }
    expect(controller.getContext()).toEqual({ venueId: "id-corner" });
    expect(JSON.parse(mockSettings.get(`venuePick:${owner}`)!)).toMatchObject({ venueId: "id-corner" });
  });

  it("does not resolve the place if the sheet unmounts while the server confirms it", async () => {
    mockSearchNearby.mockResolvedValue([place]);
    await controller.resolve();
    const remote = Promise.withResolvers<typeof confirmation>();
    mockMutation.mockReturnValueOnce(remote.promise);
    const abort = new AbortController();
    const confirming = controller.confirm(controller.getState().options[0], abort.signal);
    await Promise.resolve();
    abort.abort();
    remote.resolve(confirmation);
    await confirming;
    expect(controller.getContext()).toEqual({});
    expect(mockInsertConfirmed).not.toHaveBeenCalled();
  });

  it("retries an unsent visit ending when connectivity returns", async () => {
    mockNearest.mockResolvedValue([metRow]);
    const view = await render(<VenueResolver controller={controller} />);
    await act(async () => {
      await controller.resolve();
      await controller.visitForSave(metId, mockNow);
      await controller.syncRemoteVisit();
    });
    mockReachable = false;
    await view.rerender(<VenueResolver controller={controller} />);
    mockMutation.mockRejectedValue(new Error("offline"));
    await act(() => controller.end("uuid-1"));
    await controller.syncRemoteVisit();
    expect(mockVisits.get("uuid-1")).toMatchObject({
      endedAt: mockNow,
      syncedAt: null,
    });
    mockMutation.mockResolvedValue(null);
    mockReachable = true;
    await act(() => view.rerender(<VenueResolver controller={controller} />));
    expect(mockMutation).toHaveBeenLastCalledWith(
      "syncVisit",
      expect.objectContaining({ remoteVisitId: "remote-1", endedAt: mockNow }),
    );
    expect(mockVisits.get("uuid-1")).toMatchObject({ syncedAt: mockNow });
  });

  it("keeps a confirmed museum and its visit when an older fix returns", async () => {
    mockNearest.mockResolvedValueOnce([metRow, neueRow]);
    await controller.resolve();
    const selected = controller.getState().options[1];
    mockNow += 5 * 60 * 1000;
    const fix = Promise.withResolvers<{
      coords: { latitude: number; longitude: number };
    }>();
    mockGetPosition.mockReturnValueOnce(fix.promise);
    const resolving = controller.resolve();
    await Promise.resolve();
    await controller.confirm(selected);
    await controller.visitForSave(neueId, mockNow);
    fix.resolve({ coords: { latitude: met.lat, longitude: met.lng } });
    await resolving;
    await controller.syncRemoteVisit();
    expect(controller.getContext().venueId).toBe("id-neue");
    expect([...mockVisits.values()].filter((visit) => visit.endedAt === null)).toEqual([
      expect.objectContaining({ localId: "uuid-1", venueId: "id-neue" }),
    ]);
    expect(mockSettings.get(CURRENT)).toBe("uuid-1");
    await controller.hydrate();
    expect(controller.getContext().venueId).toBe("id-neue");
  });

  it("keeps a museum picked from the list through backgrounding and a relaunch without asking again", async () => {
    mockNearest.mockResolvedValue([metRow, neueRow]);
    await mountResolver();
    await act(async () => controller.promptChooser());
    expect(mockPush).toHaveBeenCalledTimes(1);
    await act(() => controller.confirm(controller.getState().options[1]));
    mockNow += 60 * 1000;
    await act(async () => {
      appStateListener?.("background");
      appStateListener?.("active");
    });
    expect(mockGetPosition).toHaveBeenCalledTimes(2);
    expect(controller.getContext()).toEqual({ venueId: "id-neue" });
    controller = createVenueController();
    await mountResolver();
    await act(async () => controller.promptChooser());
    expect(controller.getContext()).toEqual({ venueId: "id-neue" });
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it("forgets a pick once a visit starts at another museum, also after a relaunch", async () => {
    mockNearest.mockResolvedValue([metRow, neueRow]);
    await mountResolver();
    await act(() => controller.confirm(controller.getState().options[1]));
    mockNearest.mockResolvedValue([metRow]);
    mockNow += 5 * 60 * 1000;
    await act(async () => {
      await controller.resolve();
      await controller.visitForSave(metId, mockNow);
    });
    mockNearest.mockResolvedValue([metRow, neueRow]);
    controller = createVenueController();
    await mountResolver();
    expect(controller.getContext()).toMatchObject({
      venueId: "id-met",
      visitLocalId: "uuid-1",
    });
  });

  it("follows a correction of the open visit from a museum picked from the list, for scans, saves and a relaunch", async () => {
    mockNearest.mockResolvedValue([metRow, neueRow]);
    await controller.resolve();
    await controller.confirm(controller.getState().options[0]);
    const { localId, visitedOn, timeZone } = await controller.visitForSave(metId, mockNow);
    await controller.syncRemoteVisit();
    await controller.move(localId, { venueId: neueId, venueName: neueRow.name, visitedOn, timeZone });
    const context = { venueId: neueId, visitLocalId: localId, visitId: "remote-1" };
    expect(await controller.resolveForScan(mockNow)).toEqual(context);
    expect(await controller.visitForSave(neueId, mockNow)).toMatchObject({ localId });
    expect(controller.getState().options.map((option) => option.name)).toEqual([metRow.name, neueRow.name]);
    controller.appStateChanged("background");
    await controller.resolve();
    expect(controller.getContext()).toEqual(context);
    const restored = createVenueController();
    await restored.hydrate();
    expect(await restored.resolveForScan(mockNow)).toEqual(context);
  });

  it("declines a swiped-away prompt like Not here unless a museum resolved while it was open", async () => {
    const neueAlone = [neueRow];
    const moveTo = async (rows: VenueCandidate[]) => {
      mockNearest.mockResolvedValue(rows);
      mockNow += 5 * 60 * 1000;
      await act(async () => {
        appStateListener?.("background");
        appStateListener?.("active");
      });
      await act(async () => controller.promptChooser());
    };
    mockNearest.mockResolvedValue([metRow]);
    await mountResolver();
    await act(() => controller.visitForSave(metId, mockNow));
    await moveTo(neueAlone);
    expect(mockPush).toHaveBeenCalledTimes(1);
    await moveTo([metRow]);
    await act(async () => {
      controller.declinePrompt();
    });
    expect(controller.getContext()).toMatchObject({
      venueId: "id-met",
      visitLocalId: "uuid-1",
    });
    expect(mockVisits.get("uuid-1")?.endedAt).toBeNull();
    await moveTo(neueAlone);
    expect(mockPush).toHaveBeenCalledTimes(2);
    await act(async () => {
      controller.declinePrompt();
    });
    await moveTo(neueAlone);
    expect(mockPush).toHaveBeenCalledTimes(2);
    expect(controller.getState().visit?.localId).toBe("uuid-1");
  });

  it("remembers Not here across a relaunch for the rest of the day, then asks again", async () => {
    const cameraAsksAt = async (at: number) => {
      mockNow = at;
      await act(() => controller.resolve());
      await act(async () => controller.promptChooser());
    };
    mockNearest.mockResolvedValue([metRow, neueRow]);
    await mountResolver();
    await act(async () => {
      controller.dismiss();
    });
    controller = createVenueController();
    await mountResolver();
    await cameraAsksAt(NEXT_MIDNIGHT - 1);
    expect(mockPush).not.toHaveBeenCalled();
    await cameraAsksAt(NEXT_MIDNIGHT);
    expect(mockPush).toHaveBeenCalledTimes(1);
  });

  it("keeps the other same-name place available after confirming one branch", async () => {
    const otherBranch = {
      ...place,
      lat: place.lat + 0.001,
      distanceMeters: 190,
    };
    mockSearchNearby.mockResolvedValue([place, otherBranch]);
    await controller.resolve();
    await controller.confirm(controller.getState().options[0]);
    expect(controller.getState().options).toEqual([
      expect.objectContaining({ kind: "seeded", venueId: "id-corner" }),
      expect.objectContaining({
        kind: "poi",
        name: place.name,
        lat: otherBranch.lat,
      }),
    ]);
  });
});

it("keeps a searched museum through denied location, relaunch, and scans until the visit ends", async () => {
  mockGetPermission.mockResolvedValue({ granted: false });
  const controller = createVenueController();
  await controller.confirm({
    kind: "seeded",
    venueId: "id-Met" as Id<"museums">,
    name: "Met",
    manual: byHand(),
  });
  expect(controller.getState().visit).toBeUndefined();
  await controller.resolve();
  expect(controller.getContext()).toEqual({ venueId: "id-Met" });
  const visit = await controller.visitForSave("id-Met" as Id<"museums">, mockNow);
  await controller.resolve();
  expect(controller.getContext()).toMatchObject({
    venueId: "id-Met",
    visitLocalId: visit.localId,
  });
  expect(mockRequestPermission).not.toHaveBeenCalled();
  expect(mockGetPosition).not.toHaveBeenCalled();
  const restored = createVenueController();
  await restored.hydrate();
  await restored.resolve();
  expect(restored.getContext()).toMatchObject({
    venueId: "id-Met",
    visitLocalId: visit.localId,
  });
  await restored.end(visit.localId);
  expect(restored.getContext()).toEqual({});
  expect(mockVisits.get(visit.localId)?.endedAt).not.toBeNull();
});

it("keeps an Apple Maps place found by name through denied location, unlike one found near the phone", async () => {
  mockGetPermission.mockResolvedValue({ granted: false });
  const found = { kind: "poi", name: place.name, lat: place.lat, lng: place.lng, category: "unknown" } as const;
  await controller.confirm({ ...found, manual: true });
  expect(controller.getState().venue?.manual).toEqual(museumDay({ lat: 40.8, lng: -73.9 }, mockNow));
  await controller.resolve();
  expect(controller.getContext()).toEqual({ venueId: "id-corner" });
  const nearby = createVenueController();
  await nearby.confirm(found);
  expect(nearby.getState().venue?.manual).toBeUndefined();
  await nearby.resolve();
  expect(nearby.getContext()).toEqual({});
});

it.each([false, true])(
  "refreshes location without replacing a manually selected museum (open visit: %s)",
  async (openVisit) => {
    await controller.confirm({ kind: "seeded", venueId: metId, name: metRow.name, manual: byHand() });
    if (openVisit) await controller.visitForSave(metId, mockNow);
    const selected = controller.getState().venue;
    mockGetPermission.mockResolvedValue({ granted: false });
    await controller.resolve();
    expect(controller.getState().venue).toEqual(selected);
    expect(mockGetPosition).not.toHaveBeenCalled();

    mockGetPermission.mockResolvedValue({ granted: true });
    mockNearest.mockResolvedValue([neueRow]);
    await controller.resolve();
    expect(controller.getState()).toMatchObject({ status: "resolved", fix: { lat: met.lat, lng: met.lng } });
    expect(controller.getState().venue).toEqual(selected);
    expect(mockPush).not.toHaveBeenCalled();
    expect(mockRequestPermission).not.toHaveBeenCalled();
  },
);

it("lets location take over the day after a museum was picked from search without a visit", async () => {
  mockGetPermission.mockResolvedValue({ granted: false });
  await controller.confirm({
    kind: "seeded",
    venueId: metId,
    name: metRow.name,
    manual: byHand(),
  });
  await controller.resolve();
  expect(controller.getContext()).toEqual({ venueId: metId });
  expect(mockRequestPermission).not.toHaveBeenCalled();
  expect(mockGetPosition).not.toHaveBeenCalled();
  mockNow += DAY;
  mockGetPermission.mockResolvedValue({ granted: true });
  mockNearest.mockResolvedValue([{ ...neueRow, distanceM: 40 }]);
  await controller.resolve();
  expect(controller.getContext()).toEqual({ venueId: neueId });
  expect(mockGetPosition).toHaveBeenCalledTimes(1);
  expect(controller.getState().venue?.manual).toBeUndefined();
});

it("starts a museum visit privately until the owner chooses to share", async () => {
  await controller.confirm({
    kind: "seeded",
    venueId: metRow.id,
    name: metRow.name,
  });
  expect(mockVisits.size).toBe(0);
  await controller.visitForSave(metRow.id, mockNow);
  expect([...mockVisits.values()]).toEqual([expect.objectContaining({ visibility: "private" })]);
});

it("keeps a manually selected museum when its first save follows ending the previous visit", async () => {
  await controller.confirm({
    kind: "seeded",
    venueId: metId,
    name: metRow.name,
    manual: byHand(),
  });
  const previous = await controller.visitForSave(metId, mockNow);
  await controller.confirm({
    kind: "seeded",
    venueId: neueId,
    name: neueRow.name,
    manual: byHand(),
  });
  expect(controller.getState().visit?.localId).toBe(previous.localId);
  await controller.end(previous.localId);
  const next = await controller.visitForSave(neueId, mockNow);
  expect(mockVisits.get(previous.localId)?.endedAt).not.toBeNull();
  mockGetPermission.mockResolvedValue({ granted: false });
  const restored = createVenueController();
  await restored.hydrate();
  await restored.resolve();
  expect(restored.getContext()).toMatchObject({
    venueId: neueId,
    visitLocalId: next.localId,
  });
});

it("keeps a searched museum across relaunch when its visit was already open", async () => {
  await controller.confirm({
    kind: "seeded",
    venueId: metId,
    name: metRow.name,
  });
  const visit = await controller.visitForSave(metId, mockNow);
  await controller.confirm({
    kind: "seeded",
    venueId: metId,
    name: metRow.name,
    manual: byHand(),
  });
  expect(mockVisits.size).toBe(1);
  mockGetPermission.mockResolvedValue({ granted: false });
  const restored = createVenueController();
  await restored.hydrate();
  await restored.resolve();
  expect(restored.getContext()).toMatchObject({
    venueId: metId,
    visitLocalId: visit.localId,
  });
});

it.each(["local", "remote"])(
  "follows a %s move of the manually selected open visit for captures, saves and relaunch",
  async (source) => {
    await controller.confirm({ kind: "seeded", venueId: metId, name: metRow.name, manual: byHand() });
    const open = await controller.visitForSave(metId, mockNow);
    await controller.syncRemoteVisit();
    const to = { venueId: neueId, venueName: neueRow.name, visitedOn: open.visitedOn, timeZone: open.timeZone };
    if (source === "local") {
      await controller.move(open.localId, to);
    } else {
      mockVisits.set(open.localId, { ...mockVisits.get(open.localId)!, ...to, syncedAt: mockNow });
      await controller.syncRemoteVisit();
    }
    const context = { venueId: neueId, visitLocalId: open.localId, visitId: "remote-1" };
    expect(await controller.resolveForScan(mockNow)).toEqual(context);
    expect(await controller.visitForSave(neueId, mockNow)).toMatchObject({ localId: open.localId });
    expect(JSON.parse(mockSettings.get("venuePick:device:test-installation")!)).toMatchObject({ venueId: neueId });
    const restored = createVenueController();
    mockGetPermission.mockResolvedValue({ granted: false });
    await restored.hydrate();
    expect(await restored.resolveForScan(mockNow)).toEqual(context);
  },
);

it("keeps an unrelated manually selected museum when the open visit moves", async () => {
  await controller.confirm({ kind: "seeded", venueId: metId, name: metRow.name, manual: byHand() });
  const open = await controller.visitForSave(metId, mockNow);
  const elsewhere = "id-elsewhere" as Id<"museums">;
  await controller.confirm({ kind: "seeded", venueId: elsewhere, name: "Elsewhere", manual: byHand() });
  await controller.move(open.localId, {
    venueId: neueId,
    venueName: neueRow.name,
    visitedOn: open.visitedOn,
    timeZone: open.timeZone,
  });
  expect(await controller.resolveForScan(mockNow)).toEqual({ venueId: elsewhere });
});

describe("starting a visit from the museum prompt", () => {
  async function prepareReplacement() {
    mockNearest.mockResolvedValue([metRow]);
    await controller.resolve();
    const previous = await controller.startVisit(metId);
    await controller.confirm({ kind: "seeded", venueId: neueId, name: neueRow.name });
    return previous;
  }

  it("replaces only the visit the prompt offered to end", async () => {
    const previous = await prepareReplacement();
    await expect(controller.startVisit(neueId, { replaceVisitLocalId: "stale-visit" })).rejects.toBeInstanceOf(
      VisitInProgressError,
    );
    expect(mockVisits.get(previous.localId)?.endedAt).toBeNull();
    const next = await controller.startVisit(neueId, { replaceVisitLocalId: previous.localId });
    expect(mockVisits.get(previous.localId)?.endedAt).toBe(mockNow);
    expect(controller.getState().visit?.localId).toBe(next.localId);
    expect(mockSettings.get(CURRENT)).toBe(next.localId);
  });

  it("ignores an End for the visit a start queued before it has replaced", async () => {
    const previous = await prepareReplacement();
    const coordinates = Promise.withResolvers<{ lat: number; lng: number }>();
    mockCoordinates.mockImplementationOnce(() => coordinates.promise);
    const replacedAt = mockNow;
    const starting = controller.startVisit(neueId, { replaceVisitLocalId: previous.localId });
    const ending = controller.end(previous.localId);
    mockNow += 60_000;
    coordinates.resolve(met);
    const next = await starting;
    await ending;
    expect(mockVisits.get(previous.localId)?.endedAt).toBe(replacedAt);
    expect(mockSettings.has(ENDED)).toBe(false);
    expect(controller.getState().visit?.localId).toBe(next.localId);
    expect(controller.visitByDefault(metId)).toBe(true);
  });

  it("cancels during the venue lookup without changing visits", async () => {
    const previous = await prepareReplacement();
    const coordinates = Promise.withResolvers<{ lat: number; lng: number }>();
    const locating = Promise.withResolvers<void>();
    mockCoordinates.mockImplementationOnce(() => {
      locating.resolve();
      return coordinates.promise;
    });
    const abort = new AbortController();
    const starting = controller.startVisit(neueId, { signal: abort.signal, replaceVisitLocalId: previous.localId });
    await locating.promise;
    abort.abort();
    controller.dismiss();
    coordinates.resolve(met);
    await expect(starting).rejects.toMatchObject({ name: "AbortError" });
    expect(controller.getState().visit?.localId).toBe(previous.localId);
    expect([...mockVisits.values()].map(({ localId, endedAt }) => ({ localId, endedAt }))).toEqual([
      { localId: previous.localId, endedAt: null },
    ]);
  });

  it.each(["lookup", "commit"])(
    "preserves the previous visit after a %s failure and permits retry",
    async (failure) => {
      const previous = await prepareReplacement();
      if (failure === "lookup") {
        mockCoordinates.mockRejectedValueOnce(new Error("storage failure"));
      } else {
        mockActivateVisit.mockImplementationOnce(() => {
          throw new Error("storage failure");
        });
      }
      await expect(controller.startVisit(neueId, { replaceVisitLocalId: previous.localId })).rejects.toThrow(
        "storage failure",
      );
      expect(controller.getState().visit?.localId).toBe(previous.localId);
      expect(mockVisits.get(previous.localId)?.endedAt).toBeNull();
      expect(mockSettings.get(CURRENT)).toBe(previous.localId);
      const next = await controller.startVisit(neueId, { replaceVisitLocalId: previous.localId });
      expect(controller.getState().visit?.localId).toBe(next.localId);
    },
  );
});
