import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { parsePairingCode } from "./matter.mts";

// Codes of the Matter SDK example devices
const PASSCODE = 20202021;

describe("parsePairingCode", () => {
  for (const code of ["34970112332", " 3497-011-2332 ", "3497 011 2332"]) {
    test(`parses the numeric code "${code}"`, async () => {
      assert.deepEqual(await parsePairingCode(code), {
        passcode: PASSCODE,
        identifierData: { shortDiscriminator: 15 },
      });
    });
  }

  test("parses the text of a QR code", async () => {
    assert.deepEqual(await parsePairingCode("MT:Y.K90AFN00KA0648G00"), {
      passcode: PASSCODE,
      identifierData: { longDiscriminator: 3840 },
    });
  });

  test("rejects a mistyped code", async () => {
    await assert.rejects(parsePairingCode("34970112333"));
  });
});
