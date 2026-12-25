import { act, renderHook } from "@testing-library/react-native";

import { useNeighborCatalog } from "./use-neighbor-catalog";

jest.mock("@/lib/venue/venue-db", () => ({
  museumsNear: async () => [{ id: "vatican", region: "country:VA" }],
  onVenueMetadataChange: () => () => {},
}));
jest.mock("@/lib/social/use-query-refresh", () => ({
  useQueryBatchRefresh: () => ({ refreshing: false, refresh: jest.fn() }),
}));
jest.mock("@/lib/observability", () => ({ reportError: jest.fn() }));
let mockName: string;
jest.mock("convex/react", () => ({
  useQueries: (requests: Record<string, unknown>) =>
    Object.fromEntries(
      Object.keys(requests).map((key) => [
        key,
        { museums: [{ museumId: "vatican", name: mockName }], exhibitions: [] },
      ]),
    ),
}));

it("keeps the same catalog until an answer changes, so Explore only then rebuilds its lists", async () => {
  mockName = "Vatican Museums";
  const rome = { lat: 41.9, lng: 12.5 };
  const { result, rerender } = await renderHook(() => useNeighborCatalog("country:IT", rome, 0));
  await act(async () => {});
  const first = result.current.data;
  expect(first?.museums).toEqual([{ museumId: "vatican", name: "Vatican Museums" }]);
  await rerender(undefined);
  expect(result.current.data).toBe(first);

  mockName = "Musei Vaticani";
  await rerender(undefined);
  expect(result.current.data?.museums).toEqual([{ museumId: "vatican", name: "Musei Vaticani" }]);
});
