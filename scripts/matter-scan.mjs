// Temporary diagnostic: asks for the Matter devices in pairing mode in several
// ways, to find which ones get an answer, then checks that they are reachable.
// Doesn't pair anything. Usage: node scripts/matter-scan.mjs
import { execFile, spawn } from "node:child_process";
import dgram from "node:dgram";
import { lookup } from "node:dns/promises";
import { networkInterfaces } from "node:os";
import { promisify } from "node:util";
import {
  DnsCodec,
  DnsMessageType,
  DnsRecordClass,
  DnsRecordType,
} from "@matter/main";

const run = promisify(execFile);
const isMac = process.platform === "darwin";
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const SERVICES = [
  "_matterc._udp.local",
  "_matter._tcp.local",
  "_meshcop._udp.local",
];

const all = Object.entries(networkInterfaces()).flatMap(([name, infos]) =>
  (infos ?? []).map((info) => ({ ...info, name }))
);
const own = new Set(all.map(({ address }) => address));
// The interface with an IPv4 address on the LAN
const lan = all.find((info) => info.family === "IPv4" && !info.internal);
if (!lan) throw new Error("No LAN interface found");
console.log(`Node ${process.version}, ${lan.name} ${lan.address}`);

const PORT = 5353;
const MODES = [
  // What matter.js does: multicast question, multicast answer
  { label: "multicast answer", port: PORT, uniCastResponse: false },
  // What macOS does first: multicast question, answer sent to us only
  { label: "unicast answer", port: PORT, uniCastResponse: true },
  // Same from a port of our own, so that macOS can't get the answer instead
  { label: "own port", port: 0, uniCastResponse: true },
];

async function scan({ label, port, uniCastResponse }, family) {
  const v4 = family === "IPv4";
  const group = v4 ? "224.0.0.251" : "ff02::fb";
  const socket = dgram.createSocket({
    type: v4 ? "udp4" : "udp6",
    reuseAddr: port !== 0,
  });
  const senders = new Map();
  const names = new Map();

  socket.on("error", (error) => console.log(`  ${error.message}`));
  socket.on("message", (data, { address }) => {
    const ip = address.split("%")[0];
    if (own.has(ip)) return;
    const message = DnsCodec.decode(data);
    const kind = !message
      ? "undecodable"
      : DnsMessageType.isResponse(message.messageType)
      ? "answers"
      : "questions";
    const sender = senders.get(ip) ?? {};
    sender[kind] = (sender[kind] ?? 0) + 1;
    senders.set(ip, sender);
    if (kind !== "answers") return;
    for (const { name, recordType } of [
      ...message.answers,
      ...message.additionalRecords,
    ]) {
      if (SERVICES.some((service) => name.endsWith(service))) {
        names.set(`${DnsRecordType[recordType]} ${name}`, ip);
      }
    }
  });
  await new Promise((resolve) =>
    socket.bind(port, v4 ? "0.0.0.0" : "::", resolve)
  );
  const multicastInterface = v4 ? lan.address : `::%${lan.name}`;
  try {
    if (port !== 0) socket.addMembership(group, multicastInterface);
    socket.setMulticastInterface(multicastInterface);
  } catch (error) {
    console.log(`  ${error.message}`);
  }

  const query = DnsCodec.encode({
    messageType: DnsMessageType.Query,
    transactionId: 0,
    queries: SERVICES.map((name) => ({
      name,
      recordClass: DnsRecordClass.IN,
      recordType: DnsRecordType.PTR,
      uniCastResponse,
    })),
    answers: [],
    authorities: [],
    additionalRecords: [],
  });
  for (let i = 0; i < 2; i++) {
    await new Promise((resolve) =>
      socket.send(query, PORT, group, (error) => {
        if (error) console.log(`  ${error.message}`);
        resolve();
      })
    );
    await sleep(2_500);
  }
  socket.close();

  console.log(`\n== ${label}, ${family}`);
  for (const [ip, counts] of senders) {
    console.log(`  from ${ip} ${JSON.stringify(counts)}`);
  }
  for (const [name, ip] of names) console.log(`  ${name} (${ip})`);
}

for (const mode of MODES) {
  await Promise.all([scan(mode, "IPv4"), scan(mode, "IPv6")]);
}

if (isMac) {
  console.log("\n== macOS (dns-sd)");
  const child = spawn("dns-sd", ["-Z", "_matterc._udp", "local"]);
  let output = "";
  child.stdout.on("data", (data) => (output += data));
  await sleep(5_000);
  child.kill();
  const lines = output.split("\n").filter((line) => /\s(SRV|TXT)\s/.test(line));
  lines.forEach((line) => console.log(`  ${line}`));

  const hosts = new Set(
    lines.flatMap((line) => line.match(/\S+\.local(?=\.)/g) ?? [])
  );
  for (const host of hosts) {
    try {
      const addresses = await lookup(host, { family: 6, all: true });
      for (const { address } of addresses) {
        const reachable = await run("ping6", ["-c", "2", address], {
          timeout: 5_000,
        }).then(
          () => "answers ping",
          () => "no answer to ping"
        );
        console.log(`  ${host} ${address}: ${reachable}`);
      }
    } catch (error) {
      console.log(`  ${host}: ${error.message}`);
    }
  }

  console.log("\n== IPv6 routes");
  const { stdout } = await run("netstat", ["-rn", "-f", "inet6"]);
  stdout
    .split("\n")
    .filter((line) => line.startsWith("fd") && line.includes("/64"))
    .forEach((line) => console.log(`  ${line}`));
}
process.exit(0);
