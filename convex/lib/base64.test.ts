import { describe, expect, it } from "vitest";

import { base64ToBytes, bytesToBase64, bytesToBase64Url } from "./base64";

describe("base64", () => {
  it("round-trips standard and url-safe alphabets", () => {
    const bytes = Uint8Array.from([0xfb, 0xff, 0xbf, 0x00, 0x01]);
    expect(base64ToBytes(bytesToBase64(bytes))).toEqual(bytes);
    expect(bytesToBase64Url(bytes)).not.toMatch(/[+/=]/);
    expect(base64ToBytes(bytesToBase64Url(bytes))).toEqual(bytes);
  });
});
