// Lists the Matter devices in pairing mode, first with a plain mDNS socket and
// then with matter.js, to tell apart a network problem from a matter.js one.
// Doesn't pair anything. Usage: node scripts/matter-scan.mjs
import dgram from "node:dgram";
import { mkdtempSync, rmSync } from "node:fs";
import { networkInterfaces, tmpdir } from "node:os";
import { join } from "node:path";
import {
  DnsCodec,
  DnsMessageType,
  DnsRecordClass,
  DnsRecordType,
  Environment,
  Logger,
  LogLevel,
} from "@matter/main";
import { CommissioningController } from "@project-chip/matter.js";

const SERVICE = "_matterc._udp.local";
const SCAN_SECONDS = 15;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

const local = Object.entries(networkInterfaces()).flatMap(([name, infos]) =>
  (infos ?? [])
    .filter(({ internal }) => !internal)
    .map((info) => ({ ...info, name }))
);
console.log(`Node ${process.version} on ${process.platform}`);
console.log(`Binary: ${process.execPath}`);
console.log(
  "Interfaces:",
  [...new Set(local.map(({ name, family }) => `${name}/${family}`))].join(" ")
);

async function rawScan(type, group) {
  const family = type === "udp4" ? "IPv4" : "IPv6";
  const own = new Set(local.map(({ address }) => address));
  const socket = dgram.createSocket({ type, reuseAddr: true });
  const senders = new Map();
  const found = new Set();
  let undecodable = 0;

  socket.on("error", (error) => console.log(`  ${error.message}`));
  socket.on("message", (data, { address }) => {
    const [ip, zone = ""] = address.split("%");
    if (own.has(ip)) return;
    senders.set(zone, (senders.get(zone) ?? 0) + 1);

    const message = DnsCodec.decode(data);
    if (!message) {
      undecodable++;
      return;
    }
    if (!DnsMessageType.isResponse(message.messageType)) return;

    for (const section of ["answers", "additionalRecords"]) {
      for (const { name, recordType, value } of message[section]) {
        if (name.includes("_matterc._udp")) {
          found.add(
            `  ${section} ${DnsRecordType[recordType]} ${name} ${JSON.stringify(value)}`
          );
        }
      }
    }
  });
  await new Promise((resolve) => 
    socket.bind(5353, type === "udp4" ? "0.0.0.0" : "::", resolve)
  );

  const names = new Set(
    local.filter((info) => info.family === family).map(({ name }) => name)
  );
  for (const name of names) {
    const address = local.find(
      (info) => info.name === name && info.family === family
    ).address;
    const multicastInterface = type === "udp4" ? address : `::%${name}`;
    try {
      socket.addMembership(group, multicastInterface);
    } catch (error) {
      console.log(`  join ${name}: ${error.message}`);
    }
  }

  const query = DnsCodec.encode({
    messageType: DnsMessageType.Query,
    transactionId: 0,
    queries: [
      {
        name: SERVICE,
        recordClass: DnsRecordClass.IN,
        recordType: DnsRecordType.PTR,
      },
    ],
    answers: [],
    authorities: [],
    additionalRecords: [],
  });
  for (let i = 0; i < 3; i++) {
    for (const name of names) {
      const { address } = local.find(
        (info) => info.name === name && info.family === family
      );
      try {
        socket.setMulticastInterface(type === "udp4" ? address : `::%${name}`);
        await new Promise((resolve) =>
          socket.send(query, 5353, group, (error) => {
            if (error) console.log(`  send ${name}: ${error.message}`);
            resolve();
          })
        );
      } catch (error) {
        console.log(`  send ${name}: ${error.message}`);
      }
    }
    await sleep((SCAN_SECONDS * 1000) / 3);
  }
  socket.close();

  const total = [...senders.values()].reduce((a, b) => a + b, 0);
  console.log(
    `${family}: ${total} packets from other devices (${undecodable} undecodable)`
  );
  found.forEach((line) => console.log(line));
}

console.log(`\n== Plain mDNS (${SCAN_SECONDS}s)`);
await Promise.all([rawScan("udp4", "224.0.0.251"), rawScan("udp6", "ff02::fb")]);

console.log(`\n== matter.js (${SCAN_SECONDS}s)`);
const storage = mkdtempSync(join(tmpdir(), "matter-scan-"));
const environment = Environment.default;
environment.vars.set("storage.path", storage);
Logger.level = LogLevel.WARN;
Logger.facilityLevels = { MdnsScanner: LogLevel.DEBUG };

const controller = new CommissioningController({
  environment: { environment, id: "scan" },
  autoConnect: false,
  adminFabricLabel: "scan",
});
await controller.start();
const devices = await controller.discoverCommissionableDevices(
  {},
  undefined,
  undefined,
  SCAN_SECONDS
);
console.log(`matter.js found ${devices.length} device(s)`);
for (const { D, CM, DN, addresses } of devices) {
  console.log(`  D=${D} CM=${CM} ${DN} ${addresses.map(({ ip }) => ip).join(" ")}`);
}
await controller.close();
rmSync(storage, { recursive: true, force: true });
process.exit(0);
