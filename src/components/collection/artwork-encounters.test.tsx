import { act, fireEvent, renderHook, screen } from "@testing-library/react-native";
import { router, useLocalSearchParams } from "expo-router";
import { Stack } from "expo-router/stack";
import { renderRouter } from "expo-router/testing-library";
import { Alert, Text, type AlertButton } from "react-native";

import { linkArtworkVisit, selectArtworkEncounters, unlinkArtworkVisit } from "@/db/repos/artwork-album";
import { insertSavedWork, listSavedWorks } from "@/db/repos/saved-works";
import { upsertVisit } from "@/db/repos/visits";
import type { SavedWork } from "@/db/schema";
import { dismissToast, useToast } from "@/lib/ui/toast";

import type { Id } from "../../../convex/_generated/dataModel";
import { ArtworkEncounterList, useArtworkEncounters } from "./artwork-encounters";

jest.mock("@/db/client", () => ({
  db: jest.requireActual("@/db/test-db").createTestDatabase(),
}));
jest.mock("@/db/repos/artwork-album", () => {
  const actual = jest.requireActual<typeof import("@/db/repos/artwork-album")>("@/db/repos/artwork-album");
  return { ...actual, unlinkArtworkVisit: jest.fn(actual.unlinkArtworkVisit) };
});

const paris = "00000000-0000-4000-8000-000000000081";
let lilies: SavedWork;

function ArtworkPage() {
  const { visitId } = useLocalSearchParams<{ visitId?: string }>();
  const { encounters } = useArtworkEncounters(lilies);
  return <ArtworkEncounterList work={lilies} encounters={encounters} visitId={visitId} />;
}

let alert: jest.SpyInstance;
beforeAll(async () => {
  await insertSavedWork({ localId: "lilies", savedAt: 1, title: "Water Lilies", artist: "Claude Monet" });
  [lilies] = listSavedWorks().all();
  await upsertVisit({
    localId: paris,
    venueId: "orsay" as Id<"museums">,
    venueName: "Musée d’Orsay",
    visitedOn: "2026-09-01",
    timeZone: "Europe/Paris",
  });
});
beforeEach(() => {
  dismissToast();
  alert = jest.spyOn(Alert, "alert").mockImplementation(() => {});
  linkArtworkVisit("lilies", paris);
});
afterEach(() => jest.restoreAllMocks());

const linked = () =>
  selectArtworkEncounters()
    .all()
    .filter((row) => row.deletedAt === null);

async function unlinkFromVisit() {
  const view = await renderRouter(
    {
      _layout: () => <Stack />,
      index: () => <Text>Home</Text>,
      "journal/[visitId]": () => <Text>Musée d’Orsay visit</Text>,
      "saved/[savedId]": ArtworkPage,
    },
    { initialUrl: "/" },
  );
  await act(() => router.push(`/journal/${paris}`));
  await act(() => router.push({ pathname: "/saved/[savedId]", params: { savedId: "lilies", visitId: paris } }));
  await fireEvent.press(await screen.findByRole("button", { name: "Unlink from this visit" }));
  const confirm = (alert.mock.calls[0][2] as AlertButton[]).find((button) => button.text === "Unlink");
  await act(() => confirm?.onPress?.());
  return view;
}

it("keeps the artwork open, outside the visit it was unlinked from", async () => {
  const view = await unlinkFromVisit();
  expect(linked()).toEqual([]);
  expect(view.getPathname()).toBe("/saved/lilies");
  expect(view.getSearchParams()).toEqual({ savedId: "lilies" });
});

it("unlinks from a late Retry without replacing the screen the person went back to", async () => {
  const toast = await renderHook(useToast);
  jest.mocked(unlinkArtworkVisit).mockImplementationOnce(() => {
    throw new Error("Error code 14: unable to open database file");
  });
  const view = await unlinkFromVisit();
  expect(toast.result.current?.message).toBe("Couldn’t unlink this visit.");
  expect(linked()).toHaveLength(1);
  await act(() => router.back());
  await act(() => toast.result.current?.action?.onPress());
  expect(linked()).toEqual([]);
  expect(view.getPathname()).toBe(`/journal/${paris}`);
});
