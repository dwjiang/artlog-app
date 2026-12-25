import { createHash } from "node:crypto";

import { afterEach, expect, it, vi } from "vitest";

import { internal } from "./_generated/api";
import type { Id } from "./_generated/dataModel";
import { SWEEP_BATCH } from "./files";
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
  // A sweep for another file leaves the failed ones to their own wait.
  const [other] = await storeFiles(t, 1);
  await t.run((ctx) => fileStorage.delete(ctx, other));
  await runScheduled(t, Date.now());
  expect(await remaining(t)).toMatchObject([{ deleteAttempts: 1 }, { deleteAttempts: 1 }]);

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

  vi.setSystemTime(Date.now() + 60 * 60_000);
  await t.mutation(internal.files.expire, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await remaining(t)).toEqual([]);
});

it("finishes a batch whose sweep died halfway once its claim ends", async () => {
  vi.useFakeTimers();
  const t = harness();
  const ids = await storeFiles(t, 4);
  await t.run(async (ctx) => {
    for (const id of ids) await fileStorage.delete(ctx, id);
    for (const job of await ctx.db.system.query("_scheduled_functions").collect()) await ctx.scheduler.cancel(job._id);
  });
  // The sweep claimed all four and removed two objects, then its action was killed.
  expect((await t.mutation(internal.files.claimDeletions, {})).ids).toEqual(ids);
  await r2.remove(ids[0]);
  await r2.remove(ids[1]);
  vi.mocked(r2.remove).mockClear();

  vi.setSystemTime(Date.now() + 59 * 60_000);
  await t.mutation(internal.files.expire, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(r2.remove).not.toHaveBeenCalled();
  expect(await remaining(t)).toHaveLength(4);

  vi.setSystemTime(Date.now() + 60_000);
  await t.mutation(internal.files.expire, {});
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await remaining(t)).toEqual([]);
  for (const id of ids) expect(await r2.get(id)).toBeNull();
});

it("gives overlapping sweeps different files", async () => {
  vi.useFakeTimers();
  const t = harness();
  const ids = await storeFiles(t, 60);
  await t.run(async (ctx) => {
    for (const id of ids) await fileStorage.delete(ctx, id);
  });
  await Promise.all([t.action(internal.files.sweep, {}), t.action(internal.files.sweep, {})]);
  await t.finishAllScheduledFunctions(vi.runAllTimers);
  expect(await remaining(t)).toEqual([]);
  expect(
    vi
      .mocked(r2.remove)
      .mock.calls.map(([id]) => id)
      .toSorted(),
  ).toEqual(ids.toSorted());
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
