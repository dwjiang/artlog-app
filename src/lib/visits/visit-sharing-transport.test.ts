import { createVisitSharingTransport } from "./visit-sharing-transport";

const mockFetch = jest.fn();
jest.mock("expo/fetch", () => ({ fetch: (...args: unknown[]) => mockFetch(...args) }));

it("uses the captured token and abort signal for every sharing operation", async () => {
  mockFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ status: "success", value: null }),
  });
  const transport = createVisitSharingTransport();
  const context = {
    token: "captured-token",
    signal: new AbortController().signal,
  };
  const args = {
    audience: "public" as const,
    visitLocalId: "visit",
    saveLocalIds: [],
    reflection: "",
    revision: 0,
    color: "#FCFCF9",
    companionIds: [],
  };
  await transport.getState({ visitLocalId: "visit" }, context);
  await transport.publish(args, context);
  expect(mockFetch.mock.calls.map(([, options]) => JSON.parse(options.body).path)).toEqual([
    "sharedVisits:getState",
    "sharedVisits:publish",
  ]);
  for (const [, options] of mockFetch.mock.calls) {
    expect(options).toMatchObject({
      signal: context.signal,
      headers: { Authorization: "Bearer captured-token" },
    });
  }
});
