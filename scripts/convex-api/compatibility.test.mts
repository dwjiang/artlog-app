import assert from "node:assert/strict";
import { test } from "node:test";

import { breakingChanges, type FunctionSpec, type Validator } from "./compatibility.mts";

const string: Validator = { type: "string" };
const number: Validator = { type: "number" };
const literal = (value: string): Validator => ({ type: "literal", value });
const union = (...value: Validator[]): Validator => ({ type: "union", value });
const object = (fields: Record<string, Validator | [Validator, "optional"]>): Validator => ({
  type: "object",
  value: Object.fromEntries(
    Object.entries(fields).map(([name, field]) =>
      Array.isArray(field)
        ? [name, { fieldType: field[0], optional: true }]
        : [name, { fieldType: field, optional: false }],
    ),
  ),
});

function query(
  args: Validator,
  returns: Validator | null = { type: "null" },
  overrides: Partial<Extract<FunctionSpec, { identifier: string }>> = {},
): FunctionSpec {
  return {
    identifier: "scans.js:confirm",
    functionType: "Query",
    visibility: { kind: "public" },
    args,
    returns,
    ...overrides,
  };
}

const changes = (before: FunctionSpec, after: FunctionSpec | undefined) =>
  breakingChanges([before], after ? [after] : []);
const removed = ["scans:confirm: removed or made internal"];
const rejects = ["scans:confirm: rejects arguments the previous version accepted"];
const returnsNew = ["scans:confirm: can return values the previous version never returned"];
const noArgs = object({});

await test("reports a removed public function or one made internal", () => {
  assert.deepEqual(changes(query(noArgs), undefined), removed);
  assert.deepEqual(changes(query(noArgs), query(noArgs, undefined, { visibility: { kind: "internal" } })), removed);
});

await test("lets a removable function go but still reports a reshaped one", () => {
  const removable = new Set(["scans.js:confirm"]);
  assert.deepEqual(breakingChanges([query(noArgs)], [], removable), []);
  assert.deepEqual(breakingChanges([query(noArgs, string)], [query(noArgs, number)], removable), returnsNew);
});

await test("reports a changed function type", () => {
  assert.deepEqual(changes(query(noArgs), query(noArgs, undefined, { functionType: "Mutation" })), [
    "scans:confirm: changed from Query to Mutation",
  ]);
});

await test("ignores internal functions and added functions", () => {
  assert.deepEqual(changes(query(noArgs, undefined, { visibility: { kind: "internal" } }), undefined), []);
  assert.deepEqual(breakingChanges([], [query(noArgs)]), []);
});

await test("accepts a new optional argument and rejects a new required one", () => {
  const before = query(object({ scanId: string }));
  assert.deepEqual(changes(before, query(object({ scanId: string, note: [string, "optional"] }))), []);
  assert.deepEqual(changes(before, query(object({ scanId: string, note: string }))), rejects);
});

await test("rejects a removed argument because validation rejects unknown fields", () => {
  assert.deepEqual(
    changes(query(object({ scanId: string, note: string })), query(object({ scanId: string }))),
    rejects,
  );
});

await test("rejects an optional argument made required and accepts the reverse", () => {
  const optional = query(object({ note: [string, "optional"] }));
  const required = query(object({ note: string }));
  assert.deepEqual(changes(optional, required), rejects);
  assert.deepEqual(changes(required, optional), []);
});

await test("accepts widened argument types and rejects narrowed ones", () => {
  const literals = query(object({ status: union(literal("kept"), literal("dropped")) }));
  const anyString = query(object({ status: string }));
  const fewerLiterals = query(object({ status: literal("kept") }));
  assert.deepEqual(changes(literals, anyString), []);
  assert.deepEqual(changes(anyString, literals), rejects);
  assert.deepEqual(changes(literals, fewerLiterals), rejects);
  assert.deepEqual(changes(fewerLiterals, literals), []);
});

await test("compares nested arrays, records and ids", () => {
  const ids = (tableName: string): Validator => ({ type: "array", value: { type: "id", tableName } });
  assert.deepEqual(changes(query(object({ ids: ids("scans") })), query(object({ ids: ids("scans") }))), []);
  assert.deepEqual(changes(query(object({ ids: ids("scans") })), query(object({ ids: ids("visits") }))), rejects);
  const record = (value: Validator): Validator => ({
    type: "record",
    keys: string,
    values: { fieldType: value, optional: false },
  });
  assert.deepEqual(
    changes(query(object({ counts: record(number) })), query(object({ counts: record(string) }))),
    rejects,
  );
});

await test("accepts added return fields, including required ones", () => {
  const before = query(noArgs, object({ title: string }));
  assert.deepEqual(changes(before, query(noArgs, object({ title: string, artist: string }))), []);
});

await test("reports a removed return field or one made optional", () => {
  const before = query(noArgs, object({ title: string, artist: string }));
  assert.deepEqual(changes(before, query(noArgs, object({ title: string }))), returnsNew);
  assert.deepEqual(changes(before, query(noArgs, object({ title: string, artist: [string, "optional"] }))), returnsNew);
});

await test("reports a new returned union member and accepts a removed one", () => {
  const two = query(noArgs, union(literal("kept"), literal("dropped")));
  const three = query(noArgs, union(literal("kept"), literal("dropped"), literal("pending")));
  assert.deepEqual(changes(two, three), returnsNew);
  assert.deepEqual(changes(three, two), []);
});

await test("treats a function without a returns validator as returning anything", () => {
  assert.deepEqual(changes(query(noArgs, object({ title: string })), query(noArgs, null)), returnsNew);
  assert.deepEqual(changes(query(noArgs, null), query(noArgs, object({ title: string }))), []);
});

await test("reports a removed HTTP route", () => {
  const route: FunctionSpec = { functionType: "HttpAction", method: "GET", path: "/privacy" };
  assert.deepEqual(breakingChanges([route], []), ["GET /privacy: route removed"]);
  assert.deepEqual(breakingChanges([route], [route]), []);
});
