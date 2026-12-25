import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { internal } from "./_generated/api";
import type { Doc, Id } from "./_generated/dataModel";
import { eachConcurrently } from "./exhibitionRefresh";
import { png } from "./lib/showImageFixtures";
import { seedMuseum } from "./lib/testFactories";
import { harness, runScheduled, type Harness } from "./test.helpers";

vi.mock("./exhibitionRefresh", async (importOriginal) => {
  const refresh = await importOriginal<typeof import("./exhibitionRefresh")>();
  return { ...refresh, eachConcurrently: vi.fn<typeof eachConcurrently>(refresh.eachConcurrently) };
});

const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
const NOW = Date.parse("2026-10-14T12:23:00Z");
const HOME = "https://museum.example";
const LISTING = `${HOME}/exhibitions`;
const TIDES_PAGE = `${HOME}/exhibitions/tides`;
const PAPER_PAGE = `${HOME}/exhibitions/paper`;
const TIDES_IMAGE = "https://cdn.museum.example/tides.jpg";
const PAPER_IMAGE = "https://cdn.museum.example/paper.jpg";

type Reply = { status?: number; type?: string; body?: string | Uint8Array };
let web: Record<string, Reply>;
const fetchMock = vi.fn<typeof fetch>();

const page = (image?: string, main = "") =>
  `<html><head>${image ? `<meta property="og:image" content="${image}">` : ""}</head><body><main>${main}</main></body></html>`;
const picture = (): Reply => ({ type: "image/jpeg", body: png(1200, 630) });
const requested = (url: string) => fetchMock.mock.calls.filter(([input]) => String(input) === url);

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(NOW);
  vi.stubEnv("FLAG_EXHIBITION_REFRESH", "on");
  web = {};
  fetchMock.mockReset();
  fetchMock.mockImplementation(async (input) => {
    const { status = 200, type = "text/html", body = "" } = web[String(input)] ?? { status: 404 };
    return new Response(typeof body === "string" ? body : new Uint8Array(body), {
      status,
      headers: { "content-type": type },
    });
  });
  vi.stubGlobal("fetch", fetchMock);
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

type SeededShow = { title: string; sourceUrl: string } & Partial<
  Pick<Doc<"exhibitions">, "finalEndAt" | "imageUrl" | "imageCheckedAt" | "imagePending">
>;

async function seedShows(t: Harness, shows: SeededShow[], museum: { website?: string; optOut?: boolean } = {}) {
  return t.run(async (ctx) => {
    const museumId = await seedMuseum(ctx, { website: HOME, region: "sf-bay-area", ...museum });
    const ids: Id<"exhibitions">[] = [];
    for (const show of shows) {
      ids.push(
        await ctx.db.insert("exhibitions", {
          museumId,
          region: "sf-bay-area",
          titleKey: show.title.toLowerCase(),
          finalEndAt: NOW + 30 * DAY,
          sourceSha256: "a".repeat(64),
          checkedAt: NOW - DAY,
          timeZone: "America/Los_Angeles",
          viewingPeriods: [{ startDate: null, endDate: "2026-11-13" }],
          ...show,
        }),
      );
    }
    return ids;
  });
}

const stored = (t: Harness, id: Id<"exhibitions">) => t.run((ctx) => ctx.db.get("exhibitions", id));

async function lookUpDue(t: Harness) {
  await t.mutation(internal.exhibitionImages.lookUpDue, {});
  await runScheduled(t);
}

/** Seeds one museum per name, each with one due show whose page offers a picture. */
async function seedMuseums(t: Harness, names: string[]) {
  const shows = new Map<string, Id<"exhibitions">>();
  for (const name of names) {
    const website = `https://${name}.example`;
    const image = `https://cdn.museum.example/${name}.jpg`;
    web[`${website}/show`] = { body: page(image) };
    web[image] = picture();
    const [id] = await seedShows(t, [{ title: `Show at ${name}`, sourceUrl: `${website}/show` }], { website });
    shows.set(name, id);
  }
  return shows;
}

const museumOf = async (t: Harness, show: Id<"exhibitions">) => (await stored(t, show))!.museumId;

/** Ends every batch the museum is in the way Convex stops one: no code of the batch runs any more. */
function stopBatchesWith(museumId: Id<"museums">) {
  const run = vi.mocked(eachConcurrently).getMockImplementation()!;
  vi.mocked(eachConcurrently).mockImplementation(async (items, limit, each) => {
    if (items.includes(museumId as never)) throw new Error("JavaScript execution ran out of memory");
    await run(items, limit, each);
  });
  return () => vi.mocked(eachConcurrently).mockImplementation(run);
}

describe("exhibition image lookups", () => {
  it("gives current shows the pictures on their own pages and does not look them up again", async () => {
    const t = harness();
    const [tides, paper, closed, checked] = await seedShows(t, [
      { title: "Tides of Light", sourceUrl: LISTING },
      { title: "Paper Worlds", sourceUrl: LISTING },
      { title: "Closed Show", sourceUrl: `${HOME}/exhibitions/closed`, finalEndAt: NOW - DAY },
      { title: "Fog", sourceUrl: `${HOME}/exhibitions/fog`, imageCheckedAt: NOW - DAY },
    ]);
    web[LISTING] = {
      body: page(
        undefined,
        `<h2><a href="/exhibitions/tides">Tides of Light</a></h2><h2><a href="/exhibitions/paper">Paper Worlds</a></h2>`,
      ),
    };
    web[TIDES_PAGE] = { body: page(TIDES_IMAGE) };
    web[PAPER_PAGE] = { body: page(PAPER_IMAGE) };
    web[TIDES_IMAGE] = picture();
    web[PAPER_IMAGE] = picture();

    await lookUpDue(t);

    expect(await stored(t, tides)).toMatchObject({ imageUrl: TIDES_IMAGE, imageCheckedAt: NOW });
    expect(await stored(t, paper)).toMatchObject({ imageUrl: PAPER_IMAGE, imageCheckedAt: NOW });
    expect(await stored(t, closed)).not.toHaveProperty("imageCheckedAt");
    expect(await stored(t, checked)).toMatchObject({ imageCheckedAt: NOW - DAY });
    expect(await stored(t, checked)).not.toHaveProperty("imageUrl");
    expect(requested(`${HOME}/exhibitions/closed`)).toHaveLength(0);
    expect(requested(`${HOME}/exhibitions/fog`)).toHaveLength(0);
    expect(
      fetchMock.mock.calls.every(([, init]) => new Headers(init?.headers).get("User-Agent")?.startsWith("artlog-bot/")),
    ).toBe(true);

    const requests = fetchMock.mock.calls.length;
    vi.setSystemTime(NOW + DAY);
    await lookUpDue(t);
    expect(fetchMock.mock.calls).toHaveLength(requests);
  });

  it("keeps a show's earlier picture when its page offers none, and retries unavailable pages the next day", async () => {
    const t = harness();
    const earlier = "https://cdn.museum.example/earlier.jpg";
    const [tides, paper] = await seedShows(t, [
      { title: "Tides of Light", sourceUrl: TIDES_PAGE, imageUrl: earlier },
      { title: "Paper Worlds", sourceUrl: PAPER_PAGE },
    ]);
    web[TIDES_PAGE] = { body: page() };
    web[PAPER_PAGE] = { status: 503 };
    web[PAPER_IMAGE] = picture();

    await lookUpDue(t);

    expect(await stored(t, tides)).toMatchObject({ imageUrl: earlier, imageCheckedAt: NOW });
    expect(await stored(t, paper)).not.toHaveProperty("imageCheckedAt");

    vi.setSystemTime(NOW + DAY);
    web[PAPER_PAGE] = { body: page(PAPER_IMAGE) };
    await lookUpDue(t);

    expect(await stored(t, paper)).toMatchObject({ imageUrl: PAPER_IMAGE, imageCheckedAt: NOW + DAY });
    expect(requested(TIDES_PAGE)).toHaveLength(1);
  });

  it("lists a new show whose two-hour wait was never released, even while its page stays unavailable", async () => {
    const t = harness();
    web[`${HOME}/robots.txt`] = { status: 503 };
    const [stranded] = await seedShows(t, [{ title: "Tides of Light", sourceUrl: TIDES_PAGE, imagePending: true }]);
    vi.setSystemTime(NOW + 2 * HOUR);
    const [waiting] = await seedShows(t, [{ title: "Paper Worlds", sourceUrl: PAPER_PAGE, imagePending: true }]);
    vi.setSystemTime(NOW + 3 * HOUR);

    await lookUpDue(t);

    expect(await stored(t, stranded)).not.toHaveProperty("imagePending");
    expect(await stored(t, stranded)).not.toHaveProperty("imageCheckedAt");
    expect(await stored(t, waiting)).toMatchObject({ imagePending: true });
  });

  it("looks up every museum with due shows, past the first page of them", async () => {
    const t = harness();
    const ids: Id<"exhibitions">[] = [];
    for (let index = 0; index < 31; index++) {
      const site = `https://museum-${index}.example`;
      const image = `https://cdn.museum.example/${index}.jpg`;
      web[`${site}/show`] = { body: page(image) };
      web[image] = picture();
      ids.push(...(await seedShows(t, [{ title: `Show ${index}`, sourceUrl: `${site}/show` }], { website: site })));
    }

    await lookUpDue(t);

    const shows = await Promise.all(ids.map((id) => stored(t, id)));
    expect(shows.filter((show) => show?.imageUrl)).toHaveLength(31);
  });

  it("reads no museum site when the refresh is off or the museum opted out", async () => {
    const t = harness();
    const [optedOut] = await seedShows(t, [{ title: "Tides of Light", sourceUrl: TIDES_PAGE }], { optOut: true });
    web[TIDES_PAGE] = { body: page(TIDES_IMAGE) };
    web[TIDES_IMAGE] = picture();

    await lookUpDue(t);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await stored(t, optedOut)).not.toHaveProperty("imageCheckedAt");

    const [open] = await seedShows(t, [{ title: "Paper Worlds", sourceUrl: PAPER_PAGE }]);
    vi.stubEnv("FLAG_EXHIBITION_REFRESH", "off");
    await lookUpDue(t);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(await stored(t, open)).not.toHaveProperty("imageCheckedAt");
  });

  it("records a lookup only for a show still citing the page it read and not checked since", async () => {
    const t = harness();
    const [moved, newer, current] = await seedShows(t, [
      { title: "Tides of Light", sourceUrl: `${HOME}/exhibitions/tides-of-light` },
      { title: "Paper Worlds", sourceUrl: PAPER_PAGE, imageCheckedAt: NOW + 1 },
      { title: "Fog", sourceUrl: `${HOME}/exhibitions/fog` },
    ]);

    await t.mutation(internal.exhibitionImages.recordImages, {
      checkedAt: NOW,
      results: [
        { exhibitionId: moved, sourceUrl: TIDES_PAGE, imageUrl: TIDES_IMAGE },
        { exhibitionId: newer, sourceUrl: PAPER_PAGE, imageUrl: PAPER_IMAGE },
        { exhibitionId: current, sourceUrl: `${HOME}/exhibitions/fog` },
      ],
    });

    expect(await stored(t, moved)).not.toHaveProperty("imageCheckedAt");
    expect(await stored(t, newer)).toMatchObject({ imageCheckedAt: NOW + 1 });
    expect(await stored(t, newer)).not.toHaveProperty("imageUrl");
    expect(await stored(t, current)).toMatchObject({ imageCheckedAt: NOW });
  });

  it("still gives the other museums their pictures when one museum's lookup throws", async () => {
    const t = harness();
    const shows = await seedMuseums(t, ["before", "broken", "after"]);
    web["https://broken.example/show"] = { body: page(undefined, "<div>".repeat(15_000)) };

    await lookUpDue(t);

    expect(await stored(t, shows.get("before")!)).toHaveProperty("imageUrl");
    expect(await stored(t, shows.get("after")!)).toHaveProperty("imageUrl");
    expect(await stored(t, shows.get("broken")!)).not.toHaveProperty("imageCheckedAt");
  });

  it("goes on after a batch that died, and looks its museums up one at a time", async () => {
    const t = harness();
    const names = Array.from({ length: 31 }, (_, index) => `museum-${index}`);
    const shows = await seedMuseums(t, names);
    const deadly = shows.get("museum-3")!;
    const restore = stopBatchesWith(await museumOf(t, deadly));

    await t.mutation(internal.exhibitionImages.lookUpDue, {});
    await runScheduled(t, NOW + 2 * HOUR);
    restore();

    const pictures = await Promise.all([...shows.values()].map((id) => stored(t, id)));
    expect(pictures.filter((show) => show?.imageUrl)).toHaveLength(30);
    expect(await stored(t, deadly)).not.toHaveProperty("imageUrl");
    for (const name of names) expect(requested(`https://${name}.example/show`).length).toBeLessThanOrEqual(1);
  });

  it("starts each batch once when none dies", async () => {
    const t = harness();
    await seedMuseums(
      t,
      Array.from({ length: 31 }, (_, index) => `museum-${index}`),
    );
    web["https://museum-3.example/show"] = { status: 503 };

    await t.mutation(internal.exhibitionImages.lookUpDue, {});
    await runScheduled(t, NOW + 2 * HOUR);

    expect(requested("https://museum-3.example/show")).toHaveLength(1);
    expect(requested("https://museum-30.example/show")).toHaveLength(1);
  });

  describe("after a museum's own batch", () => {
    async function endBatch(state: object) {
      const t = harness();
      const shows = await seedMuseums(t, ["deadly", "next"]);
      const [deadly, next] = [shows.get("deadly")!, shows.get("next")!];
      const museumIds = [await museumOf(t, deadly)];
      const batchId = await t.run(async (ctx) => {
        const id = await ctx.scheduler.runAfter(DAY, internal.exhibitionImages.lookUpBatch, { museumIds, asOf: NOW });
        await ctx.db.patch("_scheduled_functions" as never, id as never, { state } as never);
        return id;
      });
      await t.mutation(internal.exhibitionImages.checkBatch, {
        batchId,
        museumIds,
        asOf: NOW,
        alone: [await museumOf(t, next)],
      });
      await runScheduled(t);
      return { deadly: await stored(t, deadly), next: await stored(t, next) };
    }

    it.each([
      "JavaScript execution ran out of memory (maximum memory usage: 64 MB)",
      "Function execution timed out (maximum duration: 1800s)",
    ])("gives up on its shows when Convex stopped it for its work: %s", async (error) => {
      const { deadly, next } = await endBatch({ kind: "failed", error });

      expect(deadly).toMatchObject({ imageCheckedAt: NOW });
      expect(deadly).not.toHaveProperty("imageUrl");
      expect(next).toHaveProperty("imageUrl");
    });

    it("keeps its shows due when it died for another reason", async () => {
      const { deadly, next } = await endBatch({ kind: "failed", error: "Transient error while executing action" });

      expect(deadly).not.toHaveProperty("imageCheckedAt");
      expect(next).toHaveProperty("imageUrl");
    });

    it.each(["success", "canceled"])("starts nothing when it ended as %s", async (kind) => {
      const { deadly, next } = await endBatch({ kind });

      expect(deadly).not.toHaveProperty("imageCheckedAt");
      expect(next).not.toHaveProperty("imageCheckedAt");
    });
  });
});
