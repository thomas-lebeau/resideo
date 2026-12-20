import { createHash, createSign, generateKeyPairSync, randomBytes } from "node:crypto";
import tls from "node:tls";
import { HTTP_TIMEOUT } from "./timeout.mts";

const PAIRING_PORT = 6467;
const REMOTE_PORT = 6466;
const PAIRING_STATUS_OK = 200;
const ENCODING_TYPE_HEXADECIMAL = 3;
const ROLE_TYPE_INPUT = 1;
const REMOTE_ACTIVE_CODE = 622;

export type AndroidTVCredentials = {
  cert: string;
  key: string;
};

// ---------------------------------------------------------------------------
// Minimal protobuf wire-format helpers (proto3, length-delimited framing)
// ---------------------------------------------------------------------------

export function encodeVarint(value: number): Buffer {
  const bytes: number[] = [];
  let v = value >>> 0;
  while (v >= 0x80) {
    bytes.push((v & 0x7f) | 0x80);
    v >>>= 7;
  }
  bytes.push(v);
  return Buffer.from(bytes);
}

export function decodeVarint(
  buf: Buffer,
  offset: number
): { value: number; nextOffset: number } | undefined {
  let result = 0;
  let shift = 0;
  let pos = offset;

  while (pos < buf.length) {
    const byte = buf[pos++]!;
    result |= (byte & 0x7f) << shift;
    if ((byte & 0x80) === 0) {
      return { value: result >>> 0, nextOffset: pos };
    }
    shift += 7;
    if (shift > 35) {
      throw new Error("Varint overflow");
    }
  }

  return undefined;
}

function encodeVarintField(fieldNumber: number, value: number): Buffer {
  return Buffer.concat([encodeVarint((fieldNumber << 3) | 0), encodeVarint(value)]);
}

function encodeBytesField(fieldNumber: number, value: Buffer): Buffer {
  return Buffer.concat([
    encodeVarint((fieldNumber << 3) | 2),
    encodeVarint(value.length),
    value,
  ]);
}

function encodeStringField(fieldNumber: number, value: string): Buffer {
  return encodeBytesField(fieldNumber, Buffer.from(value, "utf8"));
}

export function frameMessage(payload: Buffer): Buffer {
  return Buffer.concat([encodeVarint(payload.length), payload]);
}

type ProtoField =
  | { fieldNumber: number; wireType: 0; value: number }
  | { fieldNumber: number; wireType: 2; value: Buffer };

export function decodeFields(buf: Buffer): ProtoField[] {
  const fields: ProtoField[] = [];
  let offset = 0;

  while (offset < buf.length) {
    const tag = decodeVarint(buf, offset);
    if (!tag) break;
    offset = tag.nextOffset;

    const fieldNumber = tag.value >>> 3;
    const wireType = tag.value & 0x7;

    if (wireType === 0) {
      const val = decodeVarint(buf, offset);
      if (!val) break;
      offset = val.nextOffset;
      fields.push({ fieldNumber, wireType: 0, value: val.value });
    } else if (wireType === 2) {
      const len = decodeVarint(buf, offset);
      if (!len) break;
      offset = len.nextOffset;
      const end = offset + len.value;
      if (end > buf.length) break;
      fields.push({
        fieldNumber,
        wireType: 2,
        value: buf.subarray(offset, end),
      });
      offset = end;
    } else if (wireType === 1) {
      offset += 8;
    } else if (wireType === 5) {
      offset += 4;
    } else {
      break;
    }
  }

  return fields;
}

export function extractFramedMessages(buffer: Buffer): {
  messages: Buffer[];
  remaining: Buffer;
} {
  const messages: Buffer[] = [];
  let offset = 0;

  while (offset < buffer.length) {
    const len = decodeVarint(buffer, offset);
    if (!len) break;
    const end = len.nextOffset + len.value;
    if (end > buffer.length) break;
    messages.push(buffer.subarray(len.nextOffset, end));
    offset = end;
  }

  return { messages, remaining: buffer.subarray(offset) };
}

// ---------------------------------------------------------------------------
// Minimal self-signed X.509 v3 certificate generator (pure node:crypto)
// ---------------------------------------------------------------------------

function derLength(length: number): Buffer {
  if (length < 0x80) return Buffer.from([length]);
  const bytes: number[] = [];
  let n = length;
  while (n > 0) {
    bytes.unshift(n & 0xff);
    n >>>= 8;
  }
  return Buffer.from([0x80 | bytes.length, ...bytes]);
}

function derTag(tag: number, content: Buffer): Buffer {
  return Buffer.concat([Buffer.from([tag]), derLength(content.length), content]);
}

function derSequence(...items: Buffer[]): Buffer {
  return derTag(0x30, Buffer.concat(items));
}

function derInteger(bytes: Buffer): Buffer {
  // Ensure positive sign bit in DER INTEGER
  const normalized = bytes[0]! & 0x80 ? Buffer.concat([Buffer.from([0x00]), bytes]) : bytes;
  return derTag(0x02, normalized);
}

function derUtcTime(date: Date): Buffer {
  const pad = (n: number) => String(n).padStart(2, "0");
  const str =
    pad(date.getUTCFullYear() % 100) +
    pad(date.getUTCMonth() + 1) +
    pad(date.getUTCDate()) +
    pad(date.getUTCHours()) +
    pad(date.getUTCMinutes()) +
    pad(date.getUTCSeconds()) +
    "Z";
  return derTag(0x17, Buffer.from(str, "ascii"));
}

function toPem(label: string, der: Buffer): string {
  const b64 = der.toString("base64").match(/.{1,64}/g)?.join("\n") ?? "";
  return `-----BEGIN ${label}-----\n${b64}\n-----END ${label}-----\n`;
}

export function generateSelfSignedCert(commonName = "raspberry-home-monitor"): AndroidTVCredentials {
  const { publicKey, privateKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
  });

  // OID 1.2.840.113549.1.1.11 (sha256WithRSAEncryption) + NULL
  const sha256WithRsaAlg = derSequence(
    Buffer.from([0x06, 0x09, 0x2a, 0x86, 0x48, 0x86, 0xf7, 0x0d, 0x01, 0x01, 0x0b]),
    Buffer.from([0x05, 0x00])
  );

  // Name: CN=<commonName> (OID 2.5.4.3)
  const name = derSequence(
    derTag(
      0x31,
      derSequence(
        Buffer.from([0x06, 0x03, 0x55, 0x04, 0x03]),
        derTag(0x0c, Buffer.from(commonName, "utf8"))
      )
    )
  );

  const notBefore = new Date(Date.now() - 24 * 60 * 60 * 1000);
  const notAfter = new Date(Date.UTC(2049, 11, 31, 23, 59, 59));

  const serial = randomBytes(8);
  serial[0] = serial[0]! & 0x7f; // positive

  const spki = publicKey.export({ type: "spki", format: "der" });

  const tbsCertificate = derSequence(
    derTag(0xa0, derInteger(Buffer.from([0x02]))), // version = v3 (2)
    derInteger(serial),
    sha256WithRsaAlg,
    name,
    derSequence(derUtcTime(notBefore), derUtcTime(notAfter)),
    name,
    spki
  );

  const signature = createSign("sha256").update(tbsCertificate).sign(privateKey);
  const certDer = derSequence(
    tbsCertificate,
    sha256WithRsaAlg,
    derTag(0x03, Buffer.concat([Buffer.from([0x00]), signature]))
  );

  const keyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  return {
    cert: toPem("CERTIFICATE", certDer),
    key: keyPem,
  };
}

// ---------------------------------------------------------------------------
// Pairing protocol (port 6467)
// ---------------------------------------------------------------------------

function createPairingMessage(fieldNumber: number, payload: Buffer): Buffer {
  return frameMessage(
    Buffer.concat([
      encodeVarintField(1, 2), // protocol_version = 2
      encodeVarintField(2, PAIRING_STATUS_OK), // status = STATUS_OK
      encodeBytesField(fieldNumber, payload),
    ])
  );
}

function createPairingRequest(serviceName: string, clientName: string): Buffer {
  return createPairingMessage(
    10,
    Buffer.concat([
      encodeStringField(1, serviceName),
      encodeStringField(2, clientName),
    ])
  );
}

function createPairingOption(): Buffer {
  const encoding = Buffer.concat([
    encodeVarintField(1, ENCODING_TYPE_HEXADECIMAL),
    encodeVarintField(2, 6),
  ]);
  return createPairingMessage(
    20,
    Buffer.concat([
      encodeBytesField(1, encoding), // input_encodings
      encodeVarintField(3, ROLE_TYPE_INPUT), // preferred_role
    ])
  );
}

function createPairingConfiguration(): Buffer {
  const encoding = Buffer.concat([
    encodeVarintField(1, ENCODING_TYPE_HEXADECIMAL),
    encodeVarintField(2, 6),
  ]);
  return createPairingMessage(
    30,
    Buffer.concat([
      encodeBytesField(1, encoding), // encoding
      encodeVarintField(2, ROLE_TYPE_INPUT), // client_role
    ])
  );
}

function createPairingSecret(secret: Buffer): Buffer {
  return createPairingMessage(40, encodeBytesField(1, secret));
}

function normalizeHex(hex: string): string {
  const clean = hex.replace(/^0x/i, "");
  return clean.length % 2 === 1 ? `0${clean}` : clean;
}

export async function pairAndroidTV(
  host: string,
  promptForPin: () => Promise<string>,
  options: { serviceName?: string; clientName?: string } = {}
): Promise<AndroidTVCredentials> {
  const serviceName = options.serviceName ?? "raspberry-home-monitor";
  const clientName = options.clientName ?? "raspberry-home-monitor";
  const credentials = generateSelfSignedCert(serviceName);

  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let buffer: Buffer = Buffer.alloc(0);

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      socket.destroy();
      if (err) reject(err);
      else resolve();
    };

    const socket = tls.connect({
      host,
      port: PAIRING_PORT,
      cert: credentials.cert,
      key: credentials.key,
      rejectUnauthorized: false,
    });

    socket.on("secureConnect", () => {
      socket.write(createPairingRequest(serviceName, clientName));
    });

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const { messages, remaining } = extractFramedMessages(buffer);
      buffer = remaining;

      for (const msg of messages) {
        const fields = decodeFields(msg);
        const status = fields.find((f) => f.fieldNumber === 2 && f.wireType === 0)?.value;
        if (status !== PAIRING_STATUS_OK) {
          finish(new Error(`Android TV pairing failed with status ${String(status)}`));
          return;
        }

        if (fields.some((f) => f.fieldNumber === 11)) {
          // pairing_request_ack
          socket.write(createPairingOption());
        } else if (fields.some((f) => f.fieldNumber === 20)) {
          // pairing_option
          socket.write(createPairingConfiguration());
        } else if (fields.some((f) => f.fieldNumber === 31)) {
          // pairing_configuration_ack -> PIN is now shown on TV
          promptForPin()
            .then((rawPin) => {
              const pin = rawPin.trim().toUpperCase();
              if (!/^[0-9A-F]{6}$/.test(pin)) {
                finish(new Error("Invalid PIN format (expected 6 hex characters)"));
                return;
              }

              const clientCert = socket.getCertificate();
              const serverCert = socket.getPeerCertificate();
              if (
                !clientCert ||
                !("modulus" in clientCert) ||
                !clientCert.modulus ||
                !clientCert.exponent ||
                !serverCert.modulus ||
                !serverCert.exponent
              ) {
                finish(new Error("Missing RSA certificate parameters during pairing"));
                return;
              }

              const hash = createHash("sha256")
                .update(Buffer.from(normalizeHex(clientCert.modulus), "hex"))
                .update(Buffer.from(normalizeHex(clientCert.exponent), "hex"))
                .update(Buffer.from(normalizeHex(serverCert.modulus), "hex"))
                .update(Buffer.from(normalizeHex(serverCert.exponent), "hex"))
                .update(Buffer.from(pin.slice(2), "hex"))
                .digest();

              const expectedCheck = parseInt(pin.slice(0, 2), 16);
              if (hash[0] !== expectedCheck) {
                finish(new Error("Incorrect pairing PIN"));
                return;
              }

              socket.write(createPairingSecret(hash));
            })
            .catch((err: unknown) => {
              finish(err instanceof Error ? err : new Error(String(err)));
            });
        } else if (fields.some((f) => f.fieldNumber === 41)) {
          // pairing_secret_ack -> paired!
          finish();
          return;
        }
      }
    });

    socket.on("error", (err) => finish(err));
    socket.on("close", () => {
      if (!settled) {
        finish(new Error("Pairing connection closed unexpectedly"));
      }
    });
  });

  return credentials;
}

// ---------------------------------------------------------------------------
// Remote protocol (port 6466) - one-shot current_app query
// ---------------------------------------------------------------------------

function createRemoteConfigure(): Buffer {
  const deviceInfo = Buffer.concat([
    encodeStringField(1, "raspberry-home-monitor"),
    encodeStringField(2, "raspberry-home-monitor"),
    encodeVarintField(3, 1),
    encodeStringField(4, "1"),
    encodeStringField(5, "raspberry-home-monitor"),
    encodeStringField(6, "1.0.0"),
  ]);
  const remoteConfigure = Buffer.concat([
    encodeVarintField(1, REMOTE_ACTIVE_CODE),
    encodeBytesField(2, deviceInfo),
  ]);
  return frameMessage(encodeBytesField(1, remoteConfigure));
}

function createRemoteSetActive(): Buffer {
  return frameMessage(encodeBytesField(2, encodeVarintField(1, REMOTE_ACTIVE_CODE)));
}

function createRemotePingResponse(val1: number): Buffer {
  return frameMessage(encodeBytesField(9, encodeVarintField(1, val1)));
}

export function extractCurrentApp(remoteMessage: Buffer): string | undefined {
  const fields = decodeFields(remoteMessage);
  const imeKeyInject = fields.find((f) => f.fieldNumber === 20 && f.wireType === 2);
  if (!imeKeyInject || imeKeyInject.wireType !== 2) return undefined;

  const imeFields = decodeFields(imeKeyInject.value);
  const appInfo = imeFields.find((f) => f.fieldNumber === 1 && f.wireType === 2);
  if (!appInfo || appInfo.wireType !== 2) return undefined;

  const appInfoFields = decodeFields(appInfo.value);
  const appPackage = appInfoFields.find((f) => f.fieldNumber === 12 && f.wireType === 2);
  if (!appPackage || appPackage.wireType !== 2) return undefined;

  const pkg = appPackage.value.toString("utf8");
  return pkg || undefined;
}

export async function getAndroidTVCurrentApp(
  host: string,
  credentials: AndroidTVCredentials,
  timeoutMs = HTTP_TIMEOUT
): Promise<string | undefined> {
  return new Promise((resolve, reject) => {
    let settled = false;
    let buffer: Buffer = Buffer.alloc(0);

    const finish = (result?: string, err?: Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      socket.destroy();
      if (err) reject(err);
      else resolve(result);
    };

    const socket = tls.connect({
      host,
      port: REMOTE_PORT,
      cert: credentials.cert,
      key: credentials.key,
      rejectUnauthorized: false,
    });

    const timer = setTimeout(() => {
      finish(undefined);
    }, timeoutMs);

    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      const { messages, remaining } = extractFramedMessages(buffer);
      buffer = remaining;

      for (const msg of messages) {
        const fields = decodeFields(msg);

        if (fields.some((f) => f.fieldNumber === 1)) {
          // remote_configure
          socket.write(createRemoteConfigure());
        } else if (fields.some((f) => f.fieldNumber === 2)) {
          // remote_set_active
          socket.write(createRemoteSetActive());
        } else if (fields.some((f) => f.fieldNumber === 8)) {
          // remote_ping_request
          const pingField = fields.find((f) => f.fieldNumber === 8 && f.wireType === 2);
          if (pingField && pingField.wireType === 2) {
            const val1Field = decodeFields(pingField.value).find(
              (f) => f.fieldNumber === 1 && f.wireType === 0
            );
            const val1 = val1Field?.wireType === 0 ? val1Field.value : 0;
            socket.write(createRemotePingResponse(val1));
          }
        } else if (fields.some((f) => f.fieldNumber === 20)) {
          // remote_ime_key_inject -> carries current app package
          const app = extractCurrentApp(msg);
          if (app) {
            finish(app);
            return;
          }
        }
      }
    });

    socket.on("error", (err) => finish(undefined, err));
    socket.on("close", () => finish(undefined));
  });
}
