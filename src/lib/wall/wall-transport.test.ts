import { createWallTransport } from "./wall-transport";

const mockFetch = jest.fn();
jest.mock("expo/fetch", () => ({ fetch: (...args: unknown[]) => mockFetch(...args) }));
beforeEach(() => mockFetch.mockReset());

it("sends one abortable HTTP mutation with the captured token and scope", async () => {
  const controller = new AbortController();
  mockFetch.mockResolvedValue({
    ok: true,
    json: async () => ({ status: "success", value: null }),
  });
  const transport = createWallTransport();
  await transport.setLayout(
    { scope: "account:a:1", revision: 0, color: "#45524B", items: [] },
    { token: "captured-token", signal: controller.signal },
  );
  expect(mockFetch).toHaveBeenCalledTimes(1);
  const [url, options] = mockFetch.mock.calls[0];
  expect(url).toBe(`${process.env.EXPO_PUBLIC_CONVEX_URL}/api/mutation`);
  expect(options).toMatchObject({
    method: "POST",
    signal: controller.signal,
    headers: { Authorization: "Bearer captured-token" },
  });
  expect(JSON.parse(options.body)).toMatchObject({
    path: "walls:setLayout",
    args: [{ scope: "account:a:1" }],
  });
});

it("does not retry a failed network request and preserves conflict error codes", async () => {
  mockFetch.mockRejectedValueOnce(new Error("Network request failed"));
  const transport = createWallTransport();
  const context = { token: "token", signal: new AbortController().signal };
  const layout = { scope: "account:a:1", revision: 0, color: "#45524B", items: [] };
  await expect(transport.setLayout(layout, context)).rejects.toThrow("Network request failed");
  expect(mockFetch).toHaveBeenCalledTimes(1);
  mockFetch.mockResolvedValueOnce({
    ok: false,
    status: 560,
    json: async () => ({
      status: "error",
      errorMessage: "Conflict",
      errorData: { code: "conflict" },
    }),
  });
  await expect(transport.setLayout(layout, context)).rejects.toMatchObject({ data: { code: "conflict" } });
});
