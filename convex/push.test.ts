import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { api } from "./_generated/api";
import { PUSH_GRACE_MS } from "./lib/notifications";
import { befriend, socialUser, socialVisit, type SocialUser } from "./lib/socialTestFixtures";
import { seedDevice } from "./lib/testFactories";
import { LIKE_PUSH_INTERVAL_MS } from "./push";
import { harness, type Harness } from "./test.helpers";

type Sent = { to: string; body: string; badge: number; data: { url: string }; collapseId?: string };
type Ticket = { status: "ok"; id: string } | { status: "error"; details: { error: string } };

const token = (name: string) => `ExponentPushToken[${name}]`;
const everything = { friends: true, reactions: true, companions: true, mentions: true };

function stubExpo({
  tickets = (messages: Sent[]): Ticket[] => messages.map((_, index) => ({ status: "ok", id: `ticket-${index}` })),
  receipts = {} as Record<string, Ticket>,
  receiptResponses = [] as (number | Record<string, Ticket>)[],
  sendStatus = [] as number[],
  timeouts = 0,
  beforeFailure = async () => {},
} = {}) {
  const sent: Sent[][] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: string, init: RequestInit) => {
      const body = JSON.parse(init.body as string);
      if (url.endsWith("/getReceipts")) {
        const next = receiptResponses.shift() ?? receipts;
        return typeof next === "number" ? new Response("unavailable", { status: next }) : Response.json({ data: next });
      }
      const status = sendStatus.shift();
      if (status) {
        await beforeFailure();
        return new Response("unavailable", { status });
      }
      sent.push(body);
      // Expo accepted the batch, but its answer never arrived.
      if (timeouts-- > 0) throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
      return Response.json({ data: tickets(body) });
    }),
  );
  return sent;
}

const receiptChecks = () => vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith("/getReceipts")).length;

const flush = (t: Harness) => t.finishAllScheduledFunctions(vi.runAllTimers);
const pushTokens = (t: Harness) => t.run((ctx) => ctx.db.query("pushTokens").collect());
const engagementRows = (t: Harness) => t.run((ctx) => ctx.db.query("visitEngagement").collect());
const deferredBatches = (t: Harness) =>
  t.run(async (ctx) =>
    (await ctx.db.system.query("_scheduled_functions").collect()).filter(
      (job) => job.name === "push:prepareDeferredLikes" && job.state.kind === "pending",
    ),
  );

// Runs the jobs that fall due within `ms` and the sends they queue, leaving later jobs queued.
async function advance(t: Harness, ms: number) {
  await vi.advanceTimersByTimeAsync(ms);
  await t.finishInProgressScheduledFunctions();
  await vi.advanceTimersByTimeAsync(1);
  await t.finishInProgressScheduledFunctions();
}

async function publishedVisit(t: Harness, author: SocialUser) {
  const visit = await socialVisit(t, author);
  return (await author.as.action(api.sharedVisits.publish, visit.selection)).postId!;
}

beforeEach(() => {
  vi.useFakeTimers();
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("push notifications", () => {
  it("tells every device signed in to the account that allows friend notifications", async () => {
    const t = harness();
    const sent = stubExpo();
    const ana = await socialUser(t, "Ana");
    const ben = await socialUser(t, "Ben");
    await ana.as.mutation(api.push.register, { token: token("ana"), ...everything });
    await ben.as.mutation(api.push.register, { token: token("ben-phone"), ...everything });
    const quiet = await seedDevice(t);
    const signedOut = await seedDevice(t);
    await t.run(async (ctx) => {
      await ctx.db.patch("devices", quiet.deviceId, { accountId: ben.accountId });
    });
    await quiet.as.mutation(api.push.register, {
      token: token("ben-ipad"),
      friends: false,
      reactions: true,
      companions: true,
      mentions: true,
    });
    await signedOut.as.mutation(api.push.register, { token: token("old-phone"), ...everything });

    await ana.as.mutation(api.friendships.request, { profileId: ben.profileId, revision: 0 });
    await flush(t);
    expect(sent).toEqual([
      [
        {
          to: token("ben-phone"),
          body: "Ana (@u_ana) sent you a friend request.",
          badge: 1,
          sound: "default",
          data: { url: `/profile/${ana.profileId}` },
          collapseId: expect.any(String),
        },
      ],
    ]);

    await ben.as.mutation(api.friendships.accept, { profileId: ana.profileId, revision: 1 });
    await flush(t);
    expect(sent[1]).toEqual([
      expect.objectContaining({
        to: token("ana"),
        body: "Ben (@u_ben) accepted your friend request.",
        data: { url: `/profile/${ben.profileId}` },
      }),
    ]);
  });

  it("stays silent for a like taken back within the grace period and for people who turned reactions off", async () => {
    const t = harness();
    const sent = stubExpo();
    const author = await socialUser(t, "Author");
    const ana = await socialUser(t, "Ana");
    const postId = await publishedVisit(t, author);
    await author.as.mutation(api.push.register, { token: token("author"), ...everything });

    await ana.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    await ana.as.mutation(api.visitReactions.setLike, { postId, liked: false });
    await flush(t);
    expect(sent).toEqual([]);

    await author.as.mutation(api.push.register, {
      token: token("author"),
      friends: true,
      reactions: false,
      companions: true,
      mentions: true,
    });
    await ana.as.action(api.visitReactions.addComment, { postId, body: "Lovely.", requestId: crypto.randomUUID() });
    await flush(t);
    expect(sent).toEqual([]);
  });

  it("quotes a comment and opens the visit's comments", async () => {
    const t = harness();
    const sent = stubExpo();
    const author = await socialUser(t, "Author");
    const ana = await socialUser(t, "Ana");
    const postId = await publishedVisit(t, author);
    await author.as.mutation(api.push.register, { token: token("author"), ...everything });

    await ana.as.action(api.visitReactions.addComment, {
      postId,
      body: "The Seurat is huge.",
      requestId: crypto.randomUUID(),
    });
    await flush(t);
    expect(sent).toEqual([
      [
        expect.objectContaining({
          body: expect.stringMatching(/^Ana \(@u_ana\) commented on your visit to .+: “The Seurat is huge\.”$/),
          data: { url: `/visit/${postId}?comments=1` },
        }),
      ],
    ]);
  });

  it("tells a companion they were added, under their own switch", async () => {
    const t = harness();
    const sent = stubExpo();
    const author = await socialUser(t, "Author");
    const ana = await socialUser(t, "Ana");
    const ben = await socialUser(t, "Ben");
    await befriend(author, ana);
    await befriend(author, ben);
    await ana.as.mutation(api.push.register, { token: token("ana"), ...everything });
    await ben.as.mutation(api.push.register, { token: token("ben"), ...everything, companions: false });
    await flush(t);
    sent.length = 0;
    const visit = await socialVisit(t, author);
    const { postId } = await author.as.action(api.sharedVisits.publish, {
      ...visit.selection,
      companionIds: [ana.profileId, ben.profileId],
    });

    await flush(t);
    expect(sent).toEqual([
      [
        expect.objectContaining({
          to: token("ana"),
          body: expect.stringMatching(/^Author \(@u_author\) added you to a visit to .+\.$/),
          data: { url: `/visit/${postId}` },
        }),
      ],
    ]);
  });

  it("tells people they were mentioned, under their own switch, with the quoted text", async () => {
    const t = harness();
    const sent = stubExpo();
    const author = await socialUser(t, "Author");
    const ana = await socialUser(t, "Ana");
    const ben = await socialUser(t, "Ben");
    await ana.as.mutation(api.push.register, { token: token("ana"), ...everything });
    await ben.as.mutation(api.push.register, { token: token("ben"), ...everything, mentions: false });
    await flush(t);
    sent.length = 0;
    const visit = await socialVisit(t, author);
    await t.run((ctx) => ctx.db.patch("visits", visit.visit._id, { reflection: "With @u_ana and @u_ben." }));
    const { postId } = await author.as.action(api.sharedVisits.publish, {
      ...visit.selection,
      reflection: "With @u_ana and @u_ben.",
    });
    await flush(t);
    expect(sent).toEqual([
      [
        expect.objectContaining({
          to: token("ana"),
          body: expect.stringMatching(
            /^Author \(@u_author\) mentioned you in a visit to .+: “With @u_ana and @u_ben\.”$/,
          ),
          data: { url: `/visit/${postId}` },
        }),
      ],
    ]);

    sent.length = 0;
    await ben.as.action(api.visitReactions.addComment, {
      postId: postId!,
      body: "@u_ana see you there.",
      requestId: crypto.randomUUID(),
    });
    await flush(t);
    expect(sent).toEqual([
      [
        expect.objectContaining({
          to: token("ana"),
          body: expect.stringMatching(
            /^Ben \(@u_ben\) mentioned you in a comment on Author’s visit to .+: “@u_ana see you there\.”$/,
          ),
          data: { url: `/visit/${postId}?comments=1` },
        }),
      ],
    ]);
  });

  it("holds a like inside the hour after a like push and pushes it when the hour is up", async () => {
    const t = harness();
    const sent = stubExpo();
    const author = await socialUser(t, "Author");
    const [ana, ben] = [await socialUser(t, "Ana"), await socialUser(t, "Ben")];
    const postId = await publishedVisit(t, author);
    await author.as.mutation(api.push.register, { token: token("author"), ...everything });

    await ana.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    await advance(t, PUSH_GRACE_MS + 1_000);
    const [{ likePushedAt }] = await engagementRows(t);
    await ben.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    await advance(t, PUSH_GRACE_MS + 1_000);
    expect(sent.map((batch) => batch[0].body)).toEqual([expect.stringMatching(/^Ana \(@u_ana\) liked your visit to /)]);

    await flush(t);
    expect(sent).toHaveLength(2);
    expect(sent[1][0]).toMatchObject({
      body: expect.stringMatching(/^Ben \(@u_ben\) liked your visit to /),
      badge: 1,
      collapseId: expect.stringMatching(/^like:/),
      data: { url: `/visit/${postId}` },
    });
    expect(await engagementRows(t)).toEqual([
      expect.objectContaining({ likePushedAt: likePushedAt! + LIKE_PUSH_INTERVAL_MS }),
    ]);
  });

  it("holds every like inside the hour for one deferred push that counts them all", async () => {
    const t = harness();
    const sent = stubExpo();
    const author = await socialUser(t, "Author");
    const [ana, ben, cy] = [await socialUser(t, "Ana"), await socialUser(t, "Ben"), await socialUser(t, "Cy")];
    const postId = await publishedVisit(t, author);
    await author.as.mutation(api.push.register, { token: token("author"), ...everything });

    await ana.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    await advance(t, PUSH_GRACE_MS + 1_000);
    await ben.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    await advance(t, PUSH_GRACE_MS + 1_000);
    await advance(t, 10 * 60_000);
    await cy.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    await advance(t, PUSH_GRACE_MS + 1_000);
    expect(await deferredBatches(t)).toHaveLength(1);

    await flush(t);
    expect(sent.flat().map(({ body }) => body)).toEqual([
      expect.stringMatching(/^Ana \(@u_ana\) liked/),
      expect.stringMatching(/^Cy \(@u_cy\) and Ben \(@u_ben\) liked/),
    ]);
    expect(await deferredBatches(t)).toEqual([]);
  });

  it.each(["taken back", "hidden by a block"])(
    "drops a held like that was %s before the hour was up",
    async (change) => {
      const t = harness();
      const sent = stubExpo();
      const author = await socialUser(t, "Author");
      const [ana, ben] = [await socialUser(t, "Ana"), await socialUser(t, "Ben")];
      const postId = await publishedVisit(t, author);
      await author.as.mutation(api.push.register, { token: token("author"), ...everything });

      await ana.as.mutation(api.visitReactions.setLike, { postId, liked: true });
      await advance(t, PUSH_GRACE_MS + 1_000);
      await ben.as.mutation(api.visitReactions.setLike, { postId, liked: true });
      await advance(t, PUSH_GRACE_MS + 1_000);
      if (change === "taken back") {
        await ben.as.mutation(api.visitReactions.setLike, { postId, liked: false });
      } else {
        await author.as.mutation(api.friendships.block, { scope: author.scope, profileId: ben.profileId });
      }

      await flush(t);
      expect(sent.flat().map(({ body }) => body)).toEqual([expect.stringMatching(/^Ana \(@u_ana\) liked/)]);
    },
  );

  it("skips the deferred push when a newer like push already covered the held likes", async () => {
    const t = harness();
    const author = await socialUser(t, "Author");
    const [ana, ben, cy] = [await socialUser(t, "Ana"), await socialUser(t, "Ben"), await socialUser(t, "Cy")];
    const postId = await publishedVisit(t, author);
    await author.as.mutation(api.push.register, { token: token("author"), ...everything });
    let benLiked = false;
    const sent = stubExpo({
      sendStatus: [503, 503, 503],
      beforeFailure: async () => {
        if (benLiked) return;
        benLiked = true;
        await ben.as.mutation(api.visitReactions.setLike, { postId, liked: true });
      },
    });

    // Ana's push fails for good, which hands back the hour that held Ben's like.
    await ana.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    await advance(t, PUSH_GRACE_MS + 1_000);
    await advance(t, PUSH_GRACE_MS + 1_000);
    await advance(t, 2 * PUSH_GRACE_MS + 1_000);
    expect(sent).toEqual([]);
    expect(await deferredBatches(t)).toHaveLength(1);

    await cy.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    await advance(t, PUSH_GRACE_MS + 1_000);
    expect(sent.flat().map(({ body }) => body)).toEqual([expect.stringMatching(/^Cy \(@u_cy\) and 2 others liked/)]);

    await flush(t);
    expect(sent).toHaveLength(1);
    expect(await deferredBatches(t)).toEqual([]);
  });

  it.each(["rejected", "unwanted"] as const)(
    "lets the next like push when the last like push was %s before reaching the phone",
    async (outcome) => {
      const t = harness();
      const author = await socialUser(t, "Author");
      const [ana, ben] = [await socialUser(t, "Ana"), await socialUser(t, "Ben")];
      const postId = await publishedVisit(t, author);
      await author.as.mutation(api.push.register, { token: token("author"), ...everything });
      const sent = stubExpo({
        sendStatus: [outcome === "rejected" ? 400 : 503],
        beforeFailure: async () => {
          if (outcome === "unwanted") {
            await author.as.mutation(api.push.register, { token: token("author"), ...everything, reactions: false });
          }
        },
      });

      await ana.as.mutation(api.visitReactions.setLike, { postId, liked: true });
      await flush(t);
      expect(sent).toEqual([]);

      if (outcome === "unwanted") {
        await author.as.mutation(api.push.register, { token: token("author"), ...everything });
      }
      await ben.as.mutation(api.visitReactions.setLike, { postId, liked: true });
      await flush(t);
      expect(sent.flat().map(({ body }) => body)).toEqual([
        expect.stringMatching(/^Ben \(@u_ben\) and Ana \(@u_ana\) liked your visit to /),
      ]);
    },
  );

  it.each([false, true])(
    "throttles subsequent likes only if Expo accepted a ticket (accepted: %s)",
    async (accepted) => {
      const t = harness();
      const author = await socialUser(t, "Author");
      const [ana, ben] = [await socialUser(t, "Ana"), await socialUser(t, "Ben")];
      const postId = await publishedVisit(t, author);
      const other = await seedDevice(t);
      await t.run((ctx) => ctx.db.patch("devices", other.deviceId, { accountId: author.accountId }));
      await author.as.mutation(api.push.register, { token: token("phone"), ...everything });
      await other.as.mutation(api.push.register, { token: token("ipad"), ...everything });
      const sent = stubExpo({
        tickets: (messages) =>
          messages.map(({ to }) =>
            accepted && to === token("ipad")
              ? { status: "ok", id: "accepted" }
              : { status: "error", details: { error: "MessageRateExceeded" } },
          ),
      });
      await ana.as.mutation(api.visitReactions.setLike, { postId, liked: true });
      await advance(t, PUSH_GRACE_MS + 1_000);
      expect(sent[0]).toHaveLength(2);
      await ben.as.mutation(api.visitReactions.setLike, { postId, liked: true });
      await advance(t, PUSH_GRACE_MS + 1_000);
      expect(sent).toHaveLength(accepted ? 1 : 2);
      await flush(t);
      expect(sent[1][0].body).toContain(accepted ? "Ben (@u_ben) liked" : "Ben (@u_ben) and Ana (@u_ana) liked");
    },
  );

  it("resends a push whose answer timed out under the same collapse id, so the copy replaces the first", async () => {
    const t = harness();
    const author = await socialUser(t, "Author");
    const ana = await socialUser(t, "Ana");
    const postId = await publishedVisit(t, author);
    await author.as.mutation(api.push.register, { token: token("author"), ...everything });
    const sent = stubExpo({ timeouts: 1 });

    await ana.as.action(api.visitReactions.addComment, { postId, body: "Lovely.", requestId: crypto.randomUUID() });
    await flush(t);
    await ana.as.mutation(api.friendships.request, { profileId: author.profileId, revision: 0 });
    await flush(t);

    const [first, resent, request] = sent.flat();
    expect(resent).toEqual(first);
    expect(first.collapseId).toEqual(expect.any(String));
    expect(request.collapseId).toEqual(expect.any(String));
    expect(request.collapseId).not.toBe(first.collapseId);
  });

  it("checks receipts again when Expo cannot answer yet, and stops after three checks", async () => {
    const t = harness();
    const unregistered = { status: "error", details: { error: "DeviceNotRegistered" } } as const;
    stubExpo({ receiptResponses: [503, {}], receipts: { "ticket-0": unregistered } });
    const ana = await socialUser(t, "Ana");
    const ben = await socialUser(t, "Ben");
    await ben.as.mutation(api.push.register, { token: token("lapsed"), ...everything });

    await ana.as.mutation(api.friendships.request, { profileId: ben.profileId, revision: 0 });
    await flush(t);
    expect(receiptChecks()).toBe(3);
    expect(await pushTokens(t)).toEqual([]);

    stubExpo({ receiptResponses: [503, 503, 503, 503] });
    await ben.as.mutation(api.push.register, { token: token("lapsed"), ...everything });
    const cy = await socialUser(t, "Cy");
    await cy.as.mutation(api.friendships.request, { profileId: ben.profileId, revision: 0 });
    await flush(t);
    expect(receiptChecks()).toBe(3);
    expect(await pushTokens(t)).toEqual([expect.objectContaining({ token: token("lapsed") })]);
  });

  it("forgets tokens Expo reports as unregistered and retries when Expo is briefly unavailable", async () => {
    const t = harness();
    const sent = stubExpo({
      sendStatus: [503],
      tickets: (messages) =>
        messages.map((message, index): Ticket =>
          message.to === token("gone")
            ? { status: "error", details: { error: "DeviceNotRegistered" } }
            : { status: "ok", id: `ticket-${index}` },
        ),
      receipts: { "ticket-2": { status: "error", details: { error: "DeviceNotRegistered" } } },
    });
    const ana = await socialUser(t, "Ana");
    const ben = await socialUser(t, "Ben");
    await ben.as.mutation(api.push.register, { token: token("gone"), ...everything });
    const second = await seedDevice(t);
    const third = await seedDevice(t);
    await t.run(async (ctx) => {
      for (const device of [second, third]) {
        await ctx.db.patch("devices", device.deviceId, { accountId: ben.accountId });
      }
    });
    await second.as.mutation(api.push.register, { token: token("kept"), ...everything });
    await third.as.mutation(api.push.register, { token: token("lapsed"), ...everything });

    await ana.as.mutation(api.friendships.request, { profileId: ben.profileId, revision: 0 });
    await flush(t);
    expect(sent).toHaveLength(1);
    expect((await pushTokens(t)).map((row) => row.token)).toEqual([token("kept")]);
  });

  it("moves a token to the installation that registered it last and rejects anything that is not an Expo token", async () => {
    const t = harness();
    const first = await seedDevice(t);
    const second = await seedDevice(t);
    await first.as.mutation(api.push.register, { token: token("shared"), ...everything });
    await second.as.mutation(api.push.register, {
      token: token("shared"),
      friends: false,
      reactions: true,
      companions: true,
      mentions: true,
    });
    expect(await pushTokens(t)).toEqual([
      expect.objectContaining({ deviceId: second.deviceId, token: token("shared"), friends: false }),
    ]);

    await expect(second.as.mutation(api.push.register, { token: "not-a-token", ...everything })).rejects.toThrow(
      /invalid_push_token/,
    );
  });

  it.each(["sign out", "switch account", "sign out and back in", "opt out", "replace token", "ban", "delete account"])(
    "rechecks each device before a retry after %s, while still delivering to eligible devices",
    async (change) => {
      const t = harness();
      const author = await socialUser(t, "Author");
      const ana = await socialUser(t, "Ana");
      const other = await seedDevice(t);
      await t.run((ctx) => ctx.db.patch("devices", other.deviceId, { accountId: author.accountId }));
      await other.as.mutation(api.push.register, { token: token("other"), ...everything });
      await author.as.mutation(api.push.register, { token: token("author"), ...everything });
      const postId = await publishedVisit(t, author);
      const sent = stubExpo({
        sendStatus: [503],
        beforeFailure: async () => {
          switch (change) {
            case "sign out":
            case "switch account":
            case "sign out and back in":
              await author.as.mutation(api.accounts.unlink, {});
              if (change !== "sign out") {
                await t.run((ctx) =>
                  ctx.db.patch("devices", author.deviceId, {
                    accountId: change === "switch account" ? ana.accountId : author.accountId,
                  }),
                );
              }
              break;
            case "opt out":
              await author.as.mutation(api.push.register, {
                token: token("author"),
                friends: true,
                reactions: false,
                companions: true,
                mentions: true,
              });
              break;
            case "replace token":
              await author.as.mutation(api.push.register, { token: token("replacement"), ...everything });
              break;
            case "ban":
              await t.run((ctx) => ctx.db.patch("devices", author.deviceId, { banned: true }));
              break;
            case "delete account":
              await author.as.mutation(api.accounts.deleteAccount, {});
              break;
          }
        },
      });
      await ana.as.action(api.visitReactions.addComment, { postId, body: "Lovely.", requestId: crypto.randomUUID() });
      await flush(t);
      expect(sent.flat().map(({ to }) => to)).toEqual(change === "delete account" ? [] : [token("other")]);
    },
  );

  it("counts only visible notifications in the push badge", async () => {
    const t = harness();
    const sent = stubExpo();
    const author = await socialUser(t, "Author");
    const ana = await socialUser(t, "Ana");
    const ben = await socialUser(t, "Ben");
    const postId = await publishedVisit(t, author);
    await author.as.mutation(api.push.register, { token: token("author"), ...everything });
    await ben.as.action(api.visitReactions.addComment, { postId, body: "Hidden.", requestId: crypto.randomUUID() });
    await author.as.mutation(api.friendships.block, { scope: author.scope, profileId: ben.profileId });
    await ana.as.mutation(api.friendships.request, { profileId: author.profileId, revision: 0 });
    expect((await author.as.query(api.notifications.unseen, {})).page).toHaveLength(1);
    await flush(t);
    expect(sent.flat().map(({ badge }) => badge)).toEqual([1]);
  });

  it.each(["block", "delete comment"])("drops a queued comment after %s before a retry", async (change) => {
    const t = harness();
    const author = await socialUser(t, "Author");
    const ana = await socialUser(t, "Ana");
    const postId = await publishedVisit(t, author);
    await author.as.mutation(api.push.register, { token: token("author"), ...everything });
    const commentId = await ana.as.action(api.visitReactions.addComment, {
      postId,
      body: "Lovely.",
      requestId: crypto.randomUUID(),
    });
    const sent = stubExpo({
      sendStatus: [503],
      beforeFailure: async () => {
        if (change === "block") {
          await author.as.mutation(api.friendships.block, { scope: author.scope, profileId: ana.profileId });
        } else {
          await ana.as.mutation(api.visitReactions.deleteComment, { postId, commentId });
        }
      },
    });

    await flush(t);

    expect((await author.as.query(api.notifications.unseen, {})).page).toEqual([]);
    expect(sent).toEqual([]);
  });

  it("refreshes the badge when notifications are read before a retry", async () => {
    const t = harness();
    const author = await socialUser(t, "Author");
    const ana = await socialUser(t, "Ana");
    const postId = await publishedVisit(t, author);
    await author.as.mutation(api.push.register, { token: token("author"), ...everything });
    await ana.as.action(api.visitReactions.addComment, { postId, body: "Lovely.", requestId: crypto.randomUUID() });
    const sent = stubExpo({
      sendStatus: [503],
      beforeFailure: async () => {
        const { page } = await author.as.query(api.notifications.list, {});
        await author.as.mutation(api.notifications.markSeen, { through: page[0].createdAt });
      },
    });

    await flush(t);

    expect((await author.as.query(api.notifications.unseen, {})).page).toEqual([]);
    expect(sent.flat().map(({ badge }) => badge)).toEqual([0]);
  });

  it.each(["accept", "cancel"] as const)("drops a queued friend request after %s before a retry", async (change) => {
    const t = harness();
    const ana = await socialUser(t, "Ana");
    const ben = await socialUser(t, "Ben");
    await ben.as.mutation(api.push.register, { token: token("ben"), ...everything });
    const requested = await ana.as.mutation(api.friendships.request, { profileId: ben.profileId, revision: 0 });
    const sent = stubExpo({
      sendStatus: [503],
      beforeFailure: async () => {
        if (change === "accept") {
          await ben.as.mutation(api.friendships.accept, { profileId: ana.profileId, revision: requested.revision });
        } else {
          await ana.as.mutation(api.friendships.cancel, { profileId: ben.profileId, revision: requested.revision });
        }
      },
    });

    await flush(t);

    expect(sent).toEqual([]);
  });

  it.each(["block", "unlike"])("rebuilds grouped likes after %s before a retry", async (change) => {
    const t = harness();
    const author = await socialUser(t, "Author");
    const ana = await socialUser(t, "Ana");
    const ben = await socialUser(t, "Ben");
    const postId = await publishedVisit(t, author);
    await author.as.mutation(api.push.register, { token: token("author"), ...everything });
    await ana.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    await ben.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    const sent = stubExpo({
      sendStatus: [503],
      beforeFailure: async () => {
        if (change === "block") {
          await author.as.mutation(api.friendships.block, { scope: author.scope, profileId: ana.profileId });
        } else {
          await ana.as.mutation(api.visitReactions.setLike, { postId, liked: false });
        }
      },
    });

    await flush(t);

    expect(sent.flat().map(({ body }) => body)).toEqual([expect.stringMatching(/^Ben \(@u_ben\) liked/)]);
  });

  it("keeps newer likes for the next batch when retrying an earlier batch", async () => {
    const t = harness();
    const author = await socialUser(t, "Author");
    const ana = await socialUser(t, "Ana");
    const ben = await socialUser(t, "Ben");
    const postId = await publishedVisit(t, author);
    await author.as.mutation(api.push.register, { token: token("author"), ...everything });
    await ana.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    const sent = stubExpo({
      sendStatus: [503],
      beforeFailure: async () => {
        await ben.as.mutation(api.visitReactions.setLike, { postId, liked: true });
      },
    });

    await flush(t);
    expect(sent.flat().map(({ body }) => body)).toEqual([
      expect.stringMatching(/^Ana \(@u_ana\) liked/),
      expect.stringMatching(/^Ben \(@u_ben\) liked/),
    ]);
  });

  it.each([true, false])("waits out every grouped like's grace period (newer like withdrawn: %s)", async (withdraw) => {
    const t = harness();
    const sent = stubExpo();
    const author = await socialUser(t, "Author");
    const ana = await socialUser(t, "Ana");
    const ben = await socialUser(t, "Ben");
    const cy = await socialUser(t, "Cy");
    const postId = await publishedVisit(t, author);
    await author.as.mutation(api.push.register, { token: token("author"), ...everything });
    await ana.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    await vi.advanceTimersByTimeAsync(20_000);
    await ben.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    await vi.advanceTimersByTimeAsync(11_000);
    await t.finishInProgressScheduledFunctions();
    await vi.advanceTimersByTimeAsync(1);
    await t.finishInProgressScheduledFunctions();
    expect(sent.flat().map(({ body }) => body)).toEqual([expect.stringMatching(/^Ana \(@u_ana\) liked/)]);
    await vi.advanceTimersByTimeAsync(10_000);
    if (withdraw) await ben.as.mutation(api.visitReactions.setLike, { postId, liked: false });
    await flush(t);
    await vi.advanceTimersByTimeAsync(LIKE_PUSH_INTERVAL_MS);
    await cy.as.mutation(api.visitReactions.setLike, { postId, liked: true });
    await flush(t);
    const likers = sent.flat().map(({ body }) => body.match(/^(.+?) \(@\w+\) liked/)?.[1]);
    expect(likers).toEqual(withdraw ? ["Ana", "Cy"] : ["Ana", "Ben", "Cy"]);
  });
});
