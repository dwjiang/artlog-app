import { claimHostSlot, politeClient } from "./polite-client";

describe("host request slots", () => {
  it("claims a free slot that holds the host for a second, or for its longer crawl delay", () => {
    expect(claimHostSlot(undefined, 5_000, 0)).toEqual({ nextAt: 6_000 });
    expect(claimHostSlot(4_000, 5_000, 2_000)).toEqual({ nextAt: 7_000 });
  });

  it("refuses a busy slot with the wait left instead of reserving a later one", () => {
    expect(claimHostSlot(6_000, 5_000, 1_000)).toEqual({ retryAfter: 1_000 });
  });

  it("asks a shared host table again after each wait before fetching", async () => {
    const answers = [1_500, 700, 0];
    const waits: number[] = [];
    const fetched: string[] = [];
    const { follow } = politeClient({
      userAgent: "artlog-bot/test",
      sleep: async (ms) => {
        waits.push(ms);
      },
      reserveHost: async () => answers.shift() ?? 0,
      fetchImpl: async (url) => {
        fetched.push(url);
        return new Response("", { status: 404 });
      },
    });

    await follow(new URL("https://museum.example/exhibitions"), "text/html", 1024, () => true);

    expect(waits).toEqual([1_500, 700]);
    expect(fetched).toEqual(["https://museum.example/robots.txt", "https://museum.example/exhibitions"]);
  });
});
