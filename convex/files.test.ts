import { createHash } from "node:crypto";

import { afterEach, expect, it, vi } from "vitest";

import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import type { ActionCtx } from "./_generated/server";
import { sweep, SWEEP_BATCH, SWEEP_LEASE_MS } from "./files";
import { fileStorage, FILE_LEASE_MS, findFile, reserveFile, retainFile } from "./lib/fileStorage";
import { r2 } from "./lib/r2";
import { seedDevice, seedMuseum } from "./lib/testFactories";
import { harness, runScheduled, type Harness } from "./test.helpers";

vi.mock("./lib/fileStorage", async (importOriginal) => {
  const original = await importOriginal<typeof import("./lib/fileStorage")>();
  return { ...original, findFile: vi.fn<typeof findFile>(original.findFile) };
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("stores an HTTP request body, which the Convex runtime streams only once", async () => {
  class StreamingBlob extends Blob {
    #read = false;
    override async arrayBuffer() {
      if (this.#read) throw new TypeError("Can't re-read streaming Blob");
      this.#read = true;
      return super.arrayBuffer();
    }
  }
  const uploaded: string[] = [];
  vi.mocked(r2.put).mockImplementationOnce(async (_key, blob) => {
    uploaded.push(new TextDecoder().decode(await blob.arrayBuffer()));
  });
  const t = harness();
  const id = await t.action((ctx) =>
    fileStorage.store(ctx, new StreamingBlob(["photo bytes"], { type: "image/jpeg" })),
  );
  expect(uploaded).toEqual(["photo bytes"]);
  expect(await t.query(internal.files.metadata, { id })).toMatchObject({
    state: "ready",
    contentType: "image/jpeg",
    size: 11,
    sha256: createHash("sha256").update("photo bytes").digest("hex"),
  });
});

it("keeps private files off the direct-download endpoint and redirects published bytes without proxying them", async () => {
  const t = harness();
  const id = await t.run((ctx) => fileStorage.store(ctx, new Blob(["photo"], { type: "image/jpeg" })));
  expect(await t.run((ctx) => fileStorage.getUrl(ctx, id))).toBeNull();
  expect((await t.fetch(`/file?id=${id}`)).status).toBe(404);
  await t.run((ctx) => retainFile(ctx, id, true));
  const uri = await t.run((ctx) => fileStorage.getUrl(ctx, id));
  expect(uri).toBe(`https://test.convex.site/file?id=${id}`);
  const response = await t.fetch(`/file?id=${id}`);
  expect(response.status).toBe(302);
  expect(response.headers.get("Location")).toBe(`https://r2.test/download/${id}`);
  expect(response.headers.get("Cache-Control")).toBe("no-store");
  expect(await response.text()).toBe("");
  expect((await t.fetch("/file?id=not-a-file")).status).toBe(404);
});

it("revokes reads transactionally, retries a failed deletion, and eventually removes R2 bytes", async () => {
  vi.useFakeTimers();
  const t = harness();
  const id = await t.run((ctx) => fileStorage.store(ctx, new Blob(["photo"])));
  await t.run((ctx) => retainFile(ctx, id, true));
  const remove = vi.mocked(r2.remove).mockRejectedValueOnce(new Error("temporary R2 failure"));
  await t.run((ctx) => fileStorage.delete(ctx, id));
  expect(await t.run((ctx) => fileStorage.get(ctx, id))).toBeNull();
  expect((await t.fetch(`/file?id=${id}`)).status).toBe(404);
  expect(await r2.get(id)).not.toBeNull();
  await expect(t.run((ctx) => retainFile(ctx, id))).rejects.toMatchObject({ data: { code: "file_missing" } });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(remove).toHaveBeenCalledWith(id);
  expect(await r2.get(id)).toBeNull();
  expect(await t.query(internal.files.metadata, { id })).toBeNull();
});

it("expires abandoned uploads and uncommitted files while retaining attached files", async () => {
  vi.useFakeTimers();
  const t = harness();
  const pending = await t.mutation(internal.files.reserve, { contentType: "image/jpeg", size: 3 });
  const orphan = await t.run((ctx) => fileStorage.store(ctx, new Blob(["orphan"])));
  const retained = await t.run((ctx) => fileStorage.store(ctx, new Blob(["retained"])));
  await t.run((ctx) => retainFile(ctx, retained));
  vi.setSystemTime(Date.now() + FILE_LEASE_MS + 1);
  await t.mutation(internal.files.expire, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.query(internal.files.metadata, { id: pending })).toBeNull();
  expect(await t.query(internal.files.metadata, { id: orphan })).toBeNull();
  expect(await t.run(async (ctx) => (await fileStorage.get(ctx, retained)) !== null)).toBe(true);
});

it("delays physical deletion until a direct-upload URL has expired", async () => {
  vi.useFakeTimers();
  const t = harness();
  const user = await seedDevice(t);
  const id = await t.run((ctx) => reserveFile(ctx, "image/jpeg", 3, user.deviceId));
  await r2.put(id, new Blob(["abc"]));
  await t.mutation(internal.files.discard, { id });
  await runScheduled(t, Date.now() + 15 * 60_000);
  expect(await t.query(internal.files.metadata, { id })).toMatchObject({ state: "deleting" });
  expect(await r2.get(id)).not.toBeNull();
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.query(internal.files.metadata, { id })).toBeNull();
  expect(await r2.get(id)).toBeNull();
});

it("cleans a failed upload and recovers deletion jobs whose action never completed", async () => {
  vi.useFakeTimers();
  const t = harness();
  vi.mocked(r2.put).mockRejectedValueOnce(new Error("upload interrupted"));
  await expect(t.action((ctx) => fileStorage.store(ctx, new Blob(["photo"])))).rejects.toThrow("upload interrupted");
  const files = await t.run((ctx) => ctx.db.query("files").collect());
  expect(files).toHaveLength(1);
  expect(files[0].state).toBe("deleting");
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  const id = await t.run((ctx) => fileStorage.store(ctx, new Blob(["stranded"])));
  await t.run(async (ctx) =>
    ctx.db.patch("files", (await fileStorage.getMetadata(ctx, id))!._id, {
      state: "deleting",
      expiresAt: Date.now() - 1,
    }),
  );
  await t.mutation(internal.files.expire, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.query(internal.files.metadata, { id })).toBeNull();
  expect(await r2.get(id)).toBeNull();
});

it("treats deleted IDs as missing", async () => {
  const t = harness();
  const deletedId = await t.mutation(internal.files.reserve, { contentType: "image/jpeg", size: 3 });
  await t.run((ctx) => ctx.db.delete("files", deletedId));
  expect(await t.query(internal.files.metadata, { id: deletedId })).toBeNull();
  expect(await t.run((ctx) => fileStorage.get(ctx, deletedId))).toBeNull();
  await t.mutation(internal.files.discard, { id: deletedId });
});

it("counts shared references atomically and releases a file only after the last attachment", async () => {
  vi.useFakeTimers();
  const t = harness();
  const id = await t.run((ctx) => fileStorage.store(ctx, new Blob(["shared photo"], { type: "image/jpeg" })));
  const [first, second] = await t.run(async (ctx) => [
    await ctx.db.insert("objectDetails", { thumbnailStorageId: id }),
    await ctx.db.insert("objectDetails", { thumbnailStorageId: id }),
  ]);
  await t.run((ctx) => retainFile(ctx, id, true));
  expect(await t.query(internal.files.metadata, { id })).toMatchObject({ refCount: 2 });
  await t.mutation(internal.files.discard, { id });
  expect((await t.fetch(`/file?id=${id}`)).status).toBe(302);
  await t.run((ctx) => ctx.db.delete("objectDetails", first));
  expect(await t.query(internal.files.metadata, { id })).toMatchObject({ refCount: 1, state: "ready" });
  await t.run((ctx) => ctx.db.patch("objectDetails", second, { medium: "changed without touching the file" }));
  expect(await t.query(internal.files.metadata, { id })).toMatchObject({ refCount: 1 });
  await t.run((ctx) => ctx.db.delete("objectDetails", second));
  expect(await t.run((ctx) => fileStorage.getMetadata(ctx, id))).toBeNull();
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.query(internal.files.metadata, { id })).toBeNull();
});

it("allows a reference to move within a transaction and rolls back an invalid replacement", async () => {
  vi.useFakeTimers();
  const t = harness();
  const id = await t.run((ctx) => fileStorage.store(ctx, new Blob(["photo"], { type: "image/jpeg" })));
  const first = await t.run((ctx) => ctx.db.insert("objectDetails", { thumbnailStorageId: id }));
  const second = await t.run(async (ctx) => {
    await ctx.db.delete("objectDetails", first);
    return ctx.db.insert("objectDetails", { thumbnailStorageId: id });
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await t.query(internal.files.metadata, { id })).toMatchObject({ refCount: 1, state: "ready" });
  const pending = await t.mutation(internal.files.reserve, { contentType: "image/jpeg", size: 1 });
  await expect(
    t.run((ctx) => ctx.db.patch("objectDetails", second, { thumbnailStorageId: pending })),
  ).rejects.toMatchObject({ data: { code: "file_missing" } });
  expect(await t.query(internal.files.metadata, { id })).toMatchObject({ refCount: 1 });
  expect(await t.run((ctx) => ctx.db.get("objectDetails", second))).toMatchObject({ thumbnailStorageId: id });
});

async function storeFiles(t: Harness, count: number): Promise<Id<"files">[]> {
  const ids: Id<"files">[] = [];
  for (let i = 0; i < count; i++) ids.push(await t.run((ctx) => fileStorage.store(ctx, new Blob([`file ${i}`]))));
  return ids;
}

const remaining = (t: Harness) => t.run((ctx) => ctx.db.query("files").collect());
const activeJobs = (t: Harness) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter((job) =>
      ["pending", "inProgress"].includes(job.state.kind),
    ),
  );

it.each([0, 1, SWEEP_BATCH, SWEEP_BATCH + 1, 1000])(
  "removes %i files released together and leaves the scheduler to other work",
  async (count) => {
    vi.useFakeTimers();
    const t = harness();
    const venueId = await t.run((ctx) => seedMuseum(ctx));
    const ids = await t.run(async (ctx) => {
      const ids: Id<"files">[] = [];
      for (let i = 0; i < count; i++) {
        const id = await reserveFile(ctx, "application/json", 1);
        await ctx.db.patch("files", id, { state: "ready" });
        await r2.put(id, new Blob(["{}"]));
        ids.push(id);
      }
      return ids;
    });
    const kept = await t.run((ctx) => fileStorage.store(ctx, new Blob(["kept"])));
    const packId = await t.run((ctx) =>
      ctx.db.insert("museumDownloads", {
        venueId,
        published: {
          version: "1",
          modelVersion: "m",
          size: 0,
          count: 0,
          previews: [],
          chunks: ids.map((storageId) => ({ storageId, size: 1, sha256: "" })),
        },
      }),
    );
    await t.run((ctx) => ctx.db.patch("museumDownloads", packId, { published: undefined }));
    let mostJobs = 0;
    for (let jobs = await activeJobs(t); jobs.length > 0; jobs = await activeJobs(t)) {
      mostJobs = Math.max(mostJobs, jobs.length);
      vi.runOnlyPendingTimers();
      await t.finishInProgressScheduledFunctions();
    }
    expect(mostJobs).toBe(count > 0 ? 1 : 0);
    expect((await remaining(t)).map((file) => file._id)).toEqual([kept]);
    expect(
      vi
        .mocked(r2.remove)
        .mock.calls.map(([id]) => id)
        .toSorted(),
    ).toEqual(ids.toSorted());
  },
);

it("removes the rest of a batch when some deletions fail, and retries only those", async () => {
  vi.useFakeTimers();
  const t = harness();
  const ids = await storeFiles(t, 5);
  const broken = new Set<string>([ids[1], ids[3]]);
  const remove = vi.mocked(r2.remove);
  const removeStored = remove.getMockImplementation()!;
  remove.mockImplementation(async (id) => {
    if (broken.has(id)) throw new Error("R2 failure");
    await removeStored(id);
  });
  await t.run(async (ctx) => {
    for (const id of ids) await fileStorage.delete(ctx, id);
  });
  await runScheduled(t, Date.now() + 1000);
  expect(await remaining(t)).toMatchObject([
    { _id: ids[1], state: "deleting", deleteAttempts: 1 },
    { _id: ids[3], state: "deleting", deleteAttempts: 1 },
  ]);
  // Another file leaves the failed ones to their own wait.
  const [other] = await storeFiles(t, 1);
  await t.run((ctx) => fileStorage.delete(ctx, other));
  await runScheduled(t, Date.now());
  expect(remove.mock.calls.filter(([id]) => broken.has(id))).toHaveLength(2);

  broken.delete(ids[1]);
  await runScheduled(t, Date.now() + 3000);
  expect(await remaining(t)).toMatchObject([{ _id: ids[3], state: "deleting", deleteAttempts: 2 }]);
  broken.clear();
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await remaining(t)).toEqual([]);
  expect(remove.mock.calls.filter(([id]) => id === ids[0])).toHaveLength(1);
  remove.mockImplementation(removeStored);
});

it("reports a batch with failed deletions once, with how many failed", async () => {
  vi.useFakeTimers();
  vi.stubEnv("SENTRY_DSN", "https://public@example.ingest.sentry.io/123");
  const sentry = vi.fn<typeof fetch>().mockResolvedValue(new Response("{}", { status: 200 }));
  vi.stubGlobal("fetch", sentry);
  const t = harness();
  const ids = await storeFiles(t, 5);
  for (let i = 0; i < 2; i++) {
    vi.mocked(r2.remove).mockImplementationOnce(async () => {
      throw Object.assign(new Error("R2 failure"), { code: "storage_failed", reason: "http_503" });
    });
  }
  await t.run(async (ctx) => {
    for (const id of ids) await fileStorage.delete(ctx, id);
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await remaining(t)).toEqual([]);
  expect(sentry).toHaveBeenCalledTimes(1);
  const event = String(sentry.mock.calls[0][1]?.body);
  expect(event).toContain('"operation":"files.delete"');
  expect(event).toContain('"reason":"http_503"');
  expect(event).toContain('"operation":{"failed":2,"batch":5}');
});

it("goes on with the next batch when the result of one cannot be saved", async () => {
  vi.useFakeTimers();
  const t = harness();
  const ids = await storeFiles(t, SWEEP_BATCH + 10);
  await t.run(async (ctx) => {
    for (const id of ids) await fileStorage.delete(ctx, id);
  });
  vi.mocked(findFile).mockRejectedValueOnce(new Error("Too many retries"));
  await runScheduled(t, Date.now() + 1000);
  expect((await remaining(t)).map((file) => file._id)).toEqual(ids.slice(0, SWEEP_BATCH));

  vi.setSystemTime(Date.now() + SWEEP_LEASE_MS);
  await t.mutation(internal.files.expire, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await remaining(t)).toEqual([]);
});

const worker = (t: Harness) => t.run((ctx) => ctx.db.query("fileSweepWorker").first());
const release = (t: Harness, ids: Id<"files">[]) =>
  t.run(async (ctx) => {
    for (const id of ids) await fileStorage.delete(ctx, id);
  });
const cancelJobs = (t: Harness) =>
  t.run(async (ctx) => {
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) await ctx.scheduler.cancel(job._id);
  });

/** Starts a sweep for `ids` and returns its lease, with the run itself left to the test. */
async function startSweep(t: Harness, ids: Id<"files">[]): Promise<string> {
  await release(t, ids);
  await t.mutation(internal.files.expire, {});
  await cancelJobs(t);
  return (await worker(t))!.lease;
}

it("leaves the sweep's lease to its own jobs when a change releases files", async () => {
  vi.useFakeTimers();
  const t = harness();
  await release(t, await storeFiles(t, 3));
  expect(await worker(t)).toBeNull();
  expect((await activeJobs(t)).map((job) => job.name)).toEqual(["files:expire"]);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await remaining(t)).toEqual([]);
  expect(await worker(t)).toBeNull();
});

it("runs one sweep however many changes release files at once", async () => {
  vi.useFakeTimers();
  const t = harness();
  const ids = await storeFiles(t, SWEEP_BATCH * 2 + 1);
  for (const id of ids) await release(t, [id]);
  expect(await activeJobs(t)).toHaveLength(ids.length);
  let running = 0;
  let mostAtOnce = 0;
  const remove = vi.mocked(r2.remove);
  const removeStored = remove.getMockImplementation()!;
  remove.mockImplementation(async (id) => {
    mostAtOnce = Math.max(mostAtOnce, ++running);
    await removeStored(id);
    running--;
  });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  remove.mockImplementation(removeStored);
  expect(mostAtOnce).toBe(SWEEP_BATCH);
  expect(await remaining(t)).toEqual([]);
  expect(remove.mock.calls.map(([id]) => id).toSorted()).toEqual(ids.toSorted());
});

it.each([
  { step: "before its first claim", claims: false, removes: 0, settles: false },
  { step: "after claiming", claims: true, removes: 0, settles: false },
  { step: "after some deletions", claims: true, removes: 2, settles: false },
  { step: "before saving the result", claims: true, removes: 4, settles: false },
  { step: "before its next batch", claims: true, removes: 4, settles: true },
])(
  "lets the next change after the lease take over from a sweep that died $step",
  async ({ claims, removes, settles }) => {
    vi.useFakeTimers();
    const t = harness();
    const [early, late, ...ids] = await storeFiles(t, 6);
    const lease = await startSweep(t, ids);
    if (claims) await t.mutation(internal.files.claimDeletions, { lease });
    for (const id of ids.slice(0, removes)) await r2.remove(id);
    if (settles) await t.mutation(internal.files.settleDeletions, { deleted: ids, failed: [] });
    vi.mocked(r2.remove).mockClear();

    // The sweep might still be alive, so a change leaves its files to it.
    vi.setSystemTime(Date.now() + SWEEP_LEASE_MS - 1000);
    await release(t, [early]);
    await runScheduled(t, Date.now());
    expect(r2.remove).not.toHaveBeenCalled();
    expect(await worker(t)).toMatchObject({ lease });

    vi.setSystemTime(Date.now() + 1000);
    await release(t, [late]);
    await runScheduled(t, Date.now() + 1000);
    expect(await remaining(t)).toEqual([]);
    for (const id of [early, late, ...ids]) expect(await r2.get(id)).toBeNull();
    expect(await worker(t)).toBeNull();
  },
);

it("starts again by itself after a sweep could not claim its next files", async () => {
  vi.useFakeTimers();
  const t = harness();
  const [first, meanwhile] = await storeFiles(t, 2);
  const lease = await startSweep(t, [first]);
  const { _handler: run } = sweep as unknown as {
    _handler: (ctx: ActionCtx, args: { lease: string }) => Promise<null>;
  };
  const runMutation = vi.fn<ActionCtx["runMutation"]>().mockRejectedValue(new Error("Too many retries"));
  await expect(t.action((ctx) => run({ ...ctx, runMutation }, { lease }))).rejects.toThrow("Too many retries");

  await release(t, [meanwhile]);
  await runScheduled(t, Date.now() + SWEEP_LEASE_MS - 1000);
  expect(await remaining(t)).toHaveLength(2);
  await runScheduled(t, Date.now() + SWEEP_LEASE_MS + 1000);
  expect(await remaining(t)).toEqual([]);
  expect(await worker(t)).toBeNull();
});

it.each([
  { work: "has a batch", dueIn: 0 },
  { work: "waits for a file", dueIn: 5000 },
])("keeps the lease of a sweep that still $work", async ({ dueIn }) => {
  vi.useFakeTimers();
  const t = harness();
  const [first, meanwhile] = await storeFiles(t, 2);
  const lease = await startSweep(t, [first]);
  vi.setSystemTime(Date.now() + SWEEP_LEASE_MS - 1000);
  await t.run((ctx) => ctx.db.patch("files", first, { expiresAt: Date.now() + dueIn }));
  await t.mutation(internal.files.claimDeletions, { lease });
  await cancelJobs(t);

  vi.setSystemTime(Date.now() + 2000);
  await release(t, [meanwhile]);
  await runScheduled(t, Date.now());
  expect(await worker(t)).toMatchObject({ lease });
  expect(r2.remove).not.toHaveBeenCalled();
});

it("stops a sweep whose lease another one took over", async () => {
  vi.useFakeTimers();
  const t = harness();
  const [first, second] = await storeFiles(t, 2);
  const stale = await startSweep(t, [first]);
  vi.setSystemTime(Date.now() + SWEEP_LEASE_MS);
  const lease = await startSweep(t, [second]);
  expect(lease).not.toBe(stale);
  await t.action(internal.files.sweep, { lease: stale });
  expect(r2.remove).not.toHaveBeenCalled();
  expect(await activeJobs(t)).toEqual([]);
  expect(await worker(t)).toMatchObject({ lease });
});

it("waits for a file that comes due as the sweep is about to stop", async () => {
  vi.useFakeTimers();
  const t = harness();
  const [swept, late] = await storeFiles(t, 2);
  const lease = await startSweep(t, [swept]);
  expect(await t.mutation(internal.files.claimDeletions, { lease })).toEqual([swept]);
  await t.mutation(internal.files.settleDeletions, { deleted: [swept], failed: [] });

  // Released by a machine whose clock is ahead; its own start finds the sweep still running.
  await release(t, [late]);
  await t.run((ctx) => ctx.db.patch("files", late, { expiresAt: Date.now() + 500 }));
  await t.mutation(internal.files.expire, {});
  await cancelJobs(t);
  expect(await t.mutation(internal.files.claimDeletions, { lease })).toBeNull();
  expect(await worker(t)).toMatchObject({ lease });
  await runScheduled(t, Date.now() + 499);
  expect(r2.remove).not.toHaveBeenCalled();
  await runScheduled(t, Date.now() + 1000);
  expect(await remaining(t)).toEqual([]);
  expect(await worker(t)).toBeNull();
});

it("deletes files whose upload window or retry pause ends while another sweep is running", async () => {
  vi.useFakeTimers();
  const t = harness();
  const user = await seedDevice(t);
  const direct = await t.run((ctx) => reserveFile(ctx, "image/jpeg", 3, user.deviceId));
  await r2.put(direct, new Blob(["abc"]));
  const windowEnds = (await t.query(internal.files.metadata, { id: direct }))!._creationTime + 16 * 60_000;
  await release(t, [direct]);
  await runScheduled(t, Date.now());
  expect(await t.query(internal.files.metadata, { id: direct })).toMatchObject({ state: "deleting" });

  vi.setSystemTime(windowEnds - 1500);
  const [failing, slow] = await storeFiles(t, 2);
  const remove = vi.mocked(r2.remove);
  const removeStored = remove.getMockImplementation()!;
  remove.mockImplementationOnce(async () => {
    throw new Error("R2 failure");
  });
  await release(t, [failing]);
  await runScheduled(t, Date.now());
  expect(await t.query(internal.files.metadata, { id: failing })).toMatchObject({ deleteAttempts: 1 });

  // The next deletion takes four seconds. The window and the pause both end meanwhile.
  remove.mockImplementationOnce(async (id) => {
    await new Promise((resolve) => setTimeout(resolve, 4000));
    await removeStored(id);
  });
  await release(t, [slow]);
  await runScheduled(t, Date.now() + 10_000);
  expect(await remaining(t)).toEqual([]);
  expect(await r2.get(direct)).toBeNull();
  expect(await worker(t)).toBeNull();
});

it("keeps a file that is attached again before the sweep reaches it", async () => {
  vi.useFakeTimers();
  const t = harness();
  const [restored, released] = await storeFiles(t, 2);
  const rows = await t.run(async (ctx) => [
    await ctx.db.insert("objectDetails", { thumbnailStorageId: restored }),
    await ctx.db.insert("objectDetails", { thumbnailStorageId: released }),
  ]);
  await t.run(async (ctx) => {
    for (const row of rows) await ctx.db.delete("objectDetails", row);
  });
  await t.run((ctx) => ctx.db.insert("objectDetails", { thumbnailStorageId: restored }));
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await remaining(t)).toMatchObject([{ _id: restored, state: "ready", refCount: 1 }]);
  expect(await r2.get(restored)).not.toBeNull();
  expect(await r2.get(released)).toBeNull();
});

it("finishes deletion jobs that name a single file, and the hourly job that found them", async () => {
  vi.useFakeTimers();
  const t = harness();
  const [marked, failing, unmarked, attached, lost] = await storeFiles(t, 5);
  await t.run(async (ctx) => {
    await ctx.db.insert("objectDetails", { thumbnailStorageId: attached });
    for (const id of [marked, failing, lost]) {
      await ctx.db.patch("files", id, { state: "deleting", expiresAt: Date.now() + 60 * 60_000 });
    }
    for (const id of [marked, failing, attached]) await ctx.scheduler.runAfter(0, internal.files.deleteRemote, { id });
    for (const id of [unmarked, attached]) await ctx.scheduler.runAfter(0, internal.files.discard, { id });
  });
  vi.mocked(r2.remove).mockImplementationOnce(async () => {
    throw new Error("R2 failure");
  });
  await runScheduled(t, Date.now() + 60_000);
  expect((await remaining(t)).map((file) => file._id)).toEqual([attached, lost]);

  // An action that started before a deploy reports to `deletionResult` after it.
  await t.mutation(internal.files.deletionResult, { id: lost, success: false });
  expect(await t.query(internal.files.metadata, { id: lost })).toMatchObject({ deleteAttempts: 1 });
  await t.mutation(internal.files.deletionResult, { id: attached, success: true });
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await remaining(t)).toMatchObject([{ _id: attached, state: "ready", refCount: 1 }]);
  expect(await r2.get(attached)).not.toBeNull();
});

it("never removes a file that something still references, whatever its expiry says", async () => {
  vi.useFakeTimers();
  const t = harness();
  const [id] = await storeFiles(t, 1);
  await t.run((ctx) => ctx.db.insert("objectDetails", { thumbnailStorageId: id }));
  await t.run((ctx) => ctx.db.patch("files", id, { expiresAt: Date.now() }));
  await t.mutation(internal.files.expire, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await remaining(t)).toMatchObject([{ _id: id, state: "ready", refCount: 1 }]);
  expect(await r2.get(id)).not.toBeNull();
});
