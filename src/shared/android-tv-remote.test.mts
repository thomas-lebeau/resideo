import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { X509Certificate } from "node:crypto";
import {
  decodeVarint,
  encodeVarint,
  extractCurrentApp,
  extractFramedMessages,
  frameMessage,
  generateSelfSignedCert,
} from "./android-tv-remote.mts";

describe("android-tv-remote", () => {
  test("encodes and decodes varints including multi-byte values", () => {
    for (const n of [0, 1, 127, 128, 200, 622, 16384]) {
      const encoded = encodeVarint(n);
      const decoded = decodeVarint(encoded, 0);
      assert.deepEqual(decoded, { value: n, nextOffset: encoded.length });
    }
  });

  test("extracts multiple framed messages and preserves trailing partial frame", () => {
    const m1 = Buffer.from("hello");
    const m2 = Buffer.from("world!");
    const partial = Buffer.concat([encodeVarint(10), Buffer.from("abc")]);
    const combined = Buffer.concat([frameMessage(m1), frameMessage(m2), partial]);

    const { messages, remaining } = extractFramedMessages(combined);
    assert.deepEqual(messages, [m1, m2]);
    assert.deepEqual(remaining, partial);
  });

  test("extracts app package name from RemoteImeKeyInject protobuf message", () => {
    const pkg = "com.google.android.youtube.tv";
    const pkgBytes = Buffer.from(pkg, "utf8");
    // RemoteAppInfo: field 12 (wire type 2) = app_package
    const appInfo = Buffer.concat([
      encodeVarint((12 << 3) | 2),
      encodeVarint(pkgBytes.length),
      pkgBytes,
    ]);
    // RemoteImeKeyInject: field 1 (wire type 2) = app_info
    const imeKeyInject = Buffer.concat([
      encodeVarint((1 << 3) | 2),
      encodeVarint(appInfo.length),
      appInfo,
    ]);
    // RemoteMessage: field 20 (wire type 2) = remote_ime_key_inject
    const remoteMessage = Buffer.concat([
      encodeVarint((20 << 3) | 2),
      encodeVarint(imeKeyInject.length),
      imeKeyInject,
    ]);

    assert.equal(extractCurrentApp(remoteMessage), pkg);
  });

  test("generates a valid self-signed X.509 certificate and RSA key", () => {
    const { cert, key } = generateSelfSignedCert("test-tv-client");
    assert.match(cert, /^-----BEGIN CERTIFICATE-----/);
    assert.match(key, /^-----BEGIN PRIVATE KEY-----/);

    const x509 = new X509Certificate(cert);
    assert.equal(x509.subject, "CN=test-tv-client");
    assert.equal(x509.issuer, "CN=test-tv-client");
    assert.equal(x509.verify(x509.publicKey), true);
  });
});
