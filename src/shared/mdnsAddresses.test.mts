import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { createSocket } from "node:dgram";
import * as matter from "@matter/main";
import type { DnsRecord } from "@matter/main";
import { completeAnnouncement, queryAddresses } from "./mdnsAddresses.mts";

const INSTANCE = "88748AD0E6F0B4C1._matterc._udp.local";
const HOST = "7E5E185AB3D9F798.local";
const ADDRESS = "fd50:4881:7e61::1";
const {
  AAAARecord,
  DnsCodec,
  DnsMessageType,
  DnsRecordType,
  SrvRecord,
  TxtRecord,
} = matter;

function response(...answers: DnsRecord<unknown>[]) {
  return DnsCodec.encode({
    messageType: DnsMessageType.Response,
    transactionId: 0,
    queries: [],
    authorities: [],
    answers,
    additionalRecords: [],
  });
}

const srv = (name = INSTANCE, ttl = 120) => ({
  ...SrvRecord(name, { priority: 0, weight: 0, port: 5540, target: HOST }),
  ttl,
});
const txt = TxtRecord(INSTANCE, ["D=3435", "CM=2"]);

function complete(data: Uint8Array, addresses = [ADDRESS]) {
  const asked: string[][] = [];

  return completeAnnouncement(matter, data, "fe80::1%en0", async (...args) => {
    asked.push(args);
    return addresses;
  }).then((completed) => ({
    asked,
    records:
      completed &&
      [
        ...(DnsCodec.decode(completed)?.answers ?? []),
        ...(DnsCodec.decode(completed)?.additionalRecords ?? []),
      ].map(({ name, recordType, value }) => ({
        name,
        type: DnsRecordType[recordType],
        value,
      })),
  }));
}

describe("completeAnnouncement", () => {
  test("adds the missing addresses of a Matter device", async () => {
    const { asked, records } = await complete(response(srv(), txt), [
      ADDRESS,
      ADDRESS,
      "fe80::2%en0",
    ]);

    assert.deepEqual(asked, [[HOST, "fe80::1%en0"]]);
    assert.deepEqual(
      records?.map(({ name, type }) => [type, name]),
      [
        ["SRV", INSTANCE],
        ["TXT", INSTANCE],
        ["AAAA", HOST],
        ["AAAA", HOST],
      ]
    );
  });

  test("leaves complete, unrelated and goodbye messages alone", async () => {
    for (const data of [
      response(srv(), txt, AAAARecord(HOST, ADDRESS)),
      response(srv("tv._airplay._tcp.local")),
      response(srv(INSTANCE, 0)),
      new Uint8Array([1, 2, 3]),
    ]) {
      const { asked, records } = await complete(data);

      assert.deepEqual(asked, []);
      assert.equal(records, undefined);
    }
  });

  test("gives up when no address is found", async () => {
    const { records } = await complete(response(srv(), txt), []);

    assert.equal(records, undefined);
  });
});

describe("queryAddresses", () => {
  test("asks the responder directly", async () => {
    const responder = createSocket("udp4");
    responder.on("message", (data, { port, address }) => {
      const [query] = DnsCodec.decode(data)?.queries ?? [];
      assert.equal(query?.name, HOST);
      responder.send(response(AAAARecord(HOST, ADDRESS)), port, address);
    });
    await new Promise<void>((resolve) =>
      responder.bind(0, "127.0.0.1", resolve)
    );

    try {
      const [address] = await queryAddresses(
        matter,
        HOST,
        "127.0.0.1",
        responder.address().port
      );
      assert.equal(address, ADDRESS);
    } finally {
      responder.close();
    }
  });
});
