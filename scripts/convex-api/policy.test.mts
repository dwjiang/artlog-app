import assert from "node:assert/strict";
import { test } from "node:test";

import type { Release } from "../release/checks.mts";
import type { FunctionSpec } from "./compatibility.mts";
import { functionReferences, outcome, pollingGraceMs, protection, releaseProblems, type Finding } from "./policy.mts";

const day = 24 * 60 * 60 * 1000;
const raisedAt = Date.UTC(2027, 0, 1);

const fn = (identifier: string, functionType: "Query" | "Mutation" = "Query"): FunctionSpec => ({
  identifier,
  functionType,
  visibility: { kind: "public" },
  args: { type: "object", value: {} },
  returns: { type: "string" },
});
const reshaped = (spec: FunctionSpec): FunctionSpec => ({ ...spec, returns: { type: "number" } }) as FunctionSpec;
const route: FunctionSpec = { functionType: "HttpAction", method: "GET", path: "/display-media" };

const release = (version: string, build: string): Release => ({ tag: `ios-build-${build}`, version, build });
const releases = [release("1.0.2", "28"), release("1.0.3", "30"), release("1.0.4", "31"), release("1.0.5", "33")];
const broken = (build: string, findingProtection: Finding["protection"] = { level: "full" }): Finding => ({
  release: releases.find((candidate) => candidate.build === build)!,
  protection: findingProtection,
  problems: ["accounts:me: removed or made internal"],
});

await test("protects every build the minimum supports", () => {
  assert.deepEqual(protection("30", [], raisedAt), { level: "full" });
  assert.deepEqual(protection("31", [{ build: "31", raisedAt }], raisedAt), { level: "full" });
});

await test("drops a build that checks the minimum live as soon as the minimum passes it", () => {
  assert.equal(protection("31", [{ build: "33", raisedAt }], raisedAt), undefined);
});

await test("keeps a polling build whole for 30 days after the first raise past it, then only its queries", () => {
  const raises = [
    { build: "33", raisedAt: raisedAt + 5 * day },
    { build: "31", raisedAt },
  ];
  assert.deepEqual(protection("30", raises, raisedAt + 29 * day), { level: "full", until: raisedAt + pollingGraceMs });
  assert.deepEqual(protection("18", raises, raisedAt + 30 * day), { level: "queries" });
});

await test("reads function references from app source, including those the auth client makes", () => {
  const references = functionReferences([
    "useQuery(api.accounts.me); useMutation(api.lib.wall.save, {})",
    "const myapi = 1; mockapi.scans.confirm(); api.mock.calls",
  ]);
  assert.deepEqual(
    [...references].toSorted(),
    ["accounts.js:me", "auth.js:signIn", "auth.js:signOut", "lib/wall.js:save", "mock.js:calls"].toSorted(),
  );
});

await test("a supported build keeps every function it calls and every route, and nothing it never called", () => {
  const released = [fn("accounts.js:me"), fn("scans.js:confirm", "Mutation"), fn("visits.js:unused"), route];
  const references = new Set(["accounts.js:me", "scans.js:confirm"]);
  assert.deepEqual(releaseProblems("full", released, references, []), [
    "accounts:me: removed or made internal",
    "scans:confirm: removed or made internal",
    "GET /display-media: route removed",
  ]);
  assert.deepEqual(releaseProblems("full", released, references, [...released.slice(0, 2), route]), []);
});

await test("after the grace period a polling build keeps launch queries and the shape of its other queries", () => {
  const released = [fn("accounts.js:me"), fn("visits.js:list"), fn("scans.js:confirm", "Mutation"), route];
  const references = new Set(["accounts.js:me", "visits.js:list", "scans.js:confirm"]);
  assert.deepEqual(releaseProblems("queries", released, references, []), ["accounts:me: removed or made internal"]);
  assert.deepEqual(releaseProblems("queries", released, references, [fn("accounts.js:me"), reshaped(released[1])]), [
    "visits:list: can return values the previous version never returned",
  ]);
});

await test("passes when no protected build breaks", () => {
  assert.deepEqual(outcome([{ ...broken("30"), problems: [] }], releases, "1.0.4"), { kind: "pass" });
});

await test("raises the minimum to the build after the newest broken one, up to the App Store version", () => {
  assert.deepEqual(outcome([broken("31")], releases, "1.0.5"), { kind: "raise", build: "33" });
  assert.deepEqual(outcome([broken("31")], releases, "1.0.4"), {
    kind: "fail",
    reasons: ["Artlog 1.0.4 (31) is not older than the App Store version, 1.0.4."],
  });
});

await test("never breaks a polling build early by raising the minimum", () => {
  assert.deepEqual(outcome([broken("30")], releases, "1.0.5"), {
    kind: "fail",
    reasons: ["Artlog 1.0.3 (30) keeps these until 30 days after the minimum iOS build passes it."],
  });
  assert.deepEqual(outcome([broken("28", { level: "full", until: raisedAt + pollingGraceMs })], releases, "1.0.5"), {
    kind: "fail",
    reasons: ["Artlog 1.0.2 (28) keeps these until 2027-01-31."],
  });
  assert.deepEqual(outcome([broken("28", { level: "queries" })], releases, "1.0.5"), {
    kind: "fail",
    reasons: ["Artlog 1.0.2 (28) needs its launch queries and its queries' shapes."],
  });
});

await test("fails while the App Store version has no tag, since its API use is unknown", () => {
  assert.deepEqual(outcome([], releases, "1.0.6"), {
    kind: "fail",
    reasons: ["App Store version 1.0.6 has no ios-build tag, so its API use is unknown."],
  });
});
