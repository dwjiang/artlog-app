import { expect, it } from "vitest";

import { sha256Hex } from "./sha256";

it("hashes text as UTF-8 and its bytes to the same lowercase hex", async () => {
  const known = "ca04c87cb80bc42d0fbdd37f3c6c828d93aa1666396e6ac9016713acafed3b90";
  expect(await sha256Hex("Cézanne")).toBe(known);
  expect(await sha256Hex(new TextEncoder().encode("Cézanne"))).toBe(known);
});
