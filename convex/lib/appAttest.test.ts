import { describe, expect, it } from "vitest";

import { decodeAssertion, derToRaw, sha256, verifyAssertion } from "./appAttest";
import { authenticatorData, encodeAssertion, makeSigner, signAssertion } from "./appAttest.fixtures";
import { base64ToBytes, bytesToBase64 } from "./base64";
import phoneFixture from "./fixtures/app-attest-assertion.json";

const hex = (s: string) => Uint8Array.from(s.match(/../g)!.map((b) => parseInt(b, 16)));

describe("derToRaw", () => {
  it("strips the sign padding byte and left-pads short integers on a known vector", () => {
    const r = "ff" + "11".repeat(31);
    const s = "01".repeat(31);
    const der = hex("30" + "44" + "02" + "21" + "00" + r + "02" + "1f" + s);
    expect(bytesToBase64(derToRaw(der))).toBe(bytesToBase64(hex(r + "00" + s)));
  });

  it("rejects input that is not a DER sequence", () => {
    expect(() => derToRaw(hex("0201ff"))).toThrow("DER sequence expected");
  });

  it.each([
    ["3007020101020101", "invalid DER sequence length"], // Wrong sequence length.
    ["300702010102010100", "trailing DER data"], // Trailing bytes.
    ["3006020101020201", "invalid DER integer length"], // Truncated integer.
    ["3006020180020101", "DER integer must be minimally encoded and positive"], // Negative integer.
    ["300702020001020101", "DER integer must be minimally encoded and positive"], // Redundant sign padding.
    ["3006020002020101", "invalid DER integer length"], // Empty integer.
  ])("rejects malformed DER %s", (der, message) => {
    expect(() => derToRaw(hex(der))).toThrow(message);
  });
});

describe("decodeAssertion", () => {
  it("rejects malformed input", () => {
    expect(() => decodeAssertion("AAAA")).toThrow("assertion is not valid CBOR");
    expect(() => decodeAssertion(bytesToBase64(Uint8Array.from([0xa0])))).toThrow("missing signature");
  });
});

describe("verifyAssertion", () => {
  const appId = "TEAMID.app.artlog.ios";

  it("verifies the real Expo iPhone assertion and rejects payload changes", async () => {
    const check = {
      publicKeySpkiBase64: phoneFixture.publicKeySpkiBase64,
      clientData: phoneFixture.clientData,
      assertionBase64: bytesToBase64(
        encodeAssertion(
          base64ToBytes(phoneFixture.signatureDerBase64),
          base64ToBytes(phoneFixture.authenticatorDataBase64),
        ),
      ),
      expectedRpIdHash: await sha256(phoneFixture.appId),
      previousCounter: phoneFixture.previousCounter,
    };
    expect(await verifyAssertion(check)).toEqual({
      ok: true,
      counter: phoneFixture.expectedCounter,
    });
    expect(await verifyAssertion({ ...check, clientData: `${check.clientData} ` })).toMatchObject({
      ok: false,
      reason: "invalid_signature",
    });
  });

  it("rejects a foreign app id", async () => {
    const signer = await makeSigner();
    const rpIdHash = await sha256(appId);
    const clientData = 'nonce.{"objectId":"abc"}';
    const assertionBase64 = await signAssertion(signer, authenticatorData(rpIdHash, 5), clientData);
    const base = {
      publicKeySpkiBase64: signer.publicKeySpkiBase64,
      clientData,
      assertionBase64,
      expectedRpIdHash: rpIdHash,
      previousCounter: 4,
    };

    expect(
      await verifyAssertion({
        ...base,
        expectedRpIdHash: await sha256("OTHER.app"),
      }),
    ).toMatchObject({ ok: false, reason: "rp_id_mismatch" });
  });

  it("reports undecodable assertions instead of throwing", async () => {
    const result = await verifyAssertion({
      publicKeySpkiBase64: "",
      clientData: "x",
      assertionBase64: "AAAA",
      expectedRpIdHash: new Uint8Array(32),
      previousCounter: 0,
    });
    expect(result).toMatchObject({ ok: false, reason: expect.stringContaining("CBOR") });
  });
});
