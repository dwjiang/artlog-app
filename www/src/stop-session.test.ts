import assert from "node:assert/strict";
import { test, type TestContext } from "node:test";

import { stopSession } from "./stop-session.ts";

function fakeServer(t: TestContext, responses: (number | Error)[]) {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const requests: { url: string; init?: RequestInit }[] = [];
  t.mock.method(globalThis, "fetch", async (url: string, init?: RequestInit) => {
    requests.push({ url, init });
    const next = responses.shift() ?? 204;
    if (next instanceof Error) throw next;
    return new Response(null, { status: next });
  });
  return requests;
}

async function finish(t: TestContext, stopping: Promise<void>) {
  let done = false;
  void stopping.then(() => (done = true));
  for (let tick = 0; tick < 10 && !done; tick++) {
    await new Promise((resolve) => setImmediate(resolve));
    t.mock.timers.tick(2000);
  }
  await stopping;
}

await test("tries a stop again after network and server failures until it goes through", async (t) => {
  const requests = fakeServer(t, [new TypeError("Failed to fetch"), 500, 204, 204]);

  await finish(t, stopSession("/demo/api", "ios_1", 3));

  assert.equal(requests.length, 3);
  assert.ok(requests.every(({ url }) => url === "/demo/api/sessions/ios_1/stop"));
  assert.ok(requests.every(({ init }) => init?.method === "POST" && init.keepalive === true));
});

await test("gives up after its attempts", async (t) => {
  const requests = fakeServer(t, [502, 502, 502, 502]);

  await finish(t, stopSession("/demo/api", "ios_1", 3));

  assert.equal(requests.length, 3);
});

await test("does not retry a stop for a phone that is gone", async (t) => {
  const requests = fakeServer(t, [404, 204]);

  await finish(t, stopSession("/demo/api", "ios_1", 3));

  assert.equal(requests.length, 1);
});

await test("sends a single stop when the page is closing", async (t) => {
  const requests = fakeServer(t, [500, 204]);

  await finish(t, stopSession("/demo/api", "ios_1", 1));

  assert.equal(requests.length, 1);
});
