import assert from "node:assert/strict";
import { test } from "node:test";

import { responseError } from "./response-error.ts";

const FALLBACK = "The demo phone could not start.";

for (const [answer, body, shown] of [
  [
    "the demo server's message",
    '{"code":"busy","message":"All demo phones are in use."}',
    "All demo phones are in use.",
  ],
  ["the fallback for JSON without a message", "{}", FALLBACK],
  ["the fallback for a hosting error in plain text", "An error occurred\n\nFUNCTION_INVOCATION_TIMEOUT", FALLBACK],
  ["the fallback for a hosting error page", "<!DOCTYPE html><title>Bad gateway</title>", FALLBACK],
] as const) {
  await test(`a refused request shows ${answer}`, async () => {
    const error = await responseError(new Response(body, { status: 504 }), FALLBACK);

    assert.equal(error.message, shown);
  });
}
