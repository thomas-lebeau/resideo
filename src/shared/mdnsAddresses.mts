import { createSocket } from "node:dgram";
import { lookup } from "node:dns/promises";
import { isIPv4, isIPv6 } from "node:net";
import type * as Matter from "@matter/main";
import type { DnsRecord, Network, UdpChannel } from "@matter/main";

/**
 * Some Thread border routers announce a Matter device when it changes, but
 * don't answer the multicast queries of matter.js. If an announcement has no IP
 * address, matter.js asks for it, never gets it, and ignores the device.
 *
 * This looks up the missing addresses in other ways, and hands matter.js the
 * announcement again with the addresses in it.
 */

type General = Pick<
  typeof Matter,
  "AAAARecord" | "DnsCodec" | "DnsMessageType" | "DnsRecordClass" | "DnsRecordType"
>;

type Resolve = (host: string, announcer: string) => Promise<string[]>;

const MDNS_PORT = 5353;
const LOOKUP_TIMEOUT = 2_000;
const MATTER_SERVICES = ["_matterc._udp.local", "_matter._tcp.local"];

/**
 * Asks a single mDNS responder for the IPv6 addresses of a host. The question
 * comes from a port of our own, so the answer is sent to it directly.
 */
export async function queryAddresses(
  { DnsCodec, DnsMessageType, DnsRecordClass, DnsRecordType }: General,
  host: string,
  responder: string,
  port = MDNS_PORT
): Promise<string[]> {
  const socket = createSocket(isIPv4(responder) ? "udp4" : "udp6");
  const query = DnsCodec.encode({
    messageType: DnsMessageType.Query,
    transactionId: 0,
    queries: [
      {
        name: host,
        recordClass: DnsRecordClass.IN,
        recordType: DnsRecordType.AAAA,
        uniCastResponse: true,
      },
    ],
    authorities: [],
    answers: [],
    additionalRecords: [],
  });
  let timer: NodeJS.Timeout | undefined;

  try {
    return await new Promise<string[]>((resolve, reject) => {
      timer = setTimeout(() => resolve([]), LOOKUP_TIMEOUT);
      socket.on("error", reject);
      socket.on("message", (data) => {
        const message = DnsCodec.decode(data);
        const addresses = [
          ...(message?.answers ?? []),
          ...(message?.additionalRecords ?? []),
        ]
          .filter(
            ({ name, recordType }) =>
              name === host && recordType === DnsRecordType.AAAA
          )
          .map(({ value }) => value as string);

        if (addresses.length > 0) {
          resolve(addresses);
        }
      });
      socket.send(query, port, responder);
    });
  } finally {
    clearTimeout(timer);
    socket.close();
  }
}

/** Asks the announcer itself, and the operating system. */
async function resolveAddresses(
  general: General,
  host: string,
  announcer: string
): Promise<string[]> {
  const results = await Promise.allSettled([
    queryAddresses(general, host, announcer),
    lookup(host, { family: 6, all: true }).then((addresses) =>
      addresses.map(({ address }) => address)
    ),
  ]);

  return results.flatMap((result) =>
    result.status === "fulfilled" ? result.value : []
  );
}

/**
 * Returns the announcement of a Matter device with the addresses it lacks, or
 * `undefined` if there is nothing to add.
 */
export async function completeAnnouncement(
  general: General,
  data: Uint8Array,
  announcer: string,
  resolve: Resolve = (host, from) => resolveAddresses(general, host, from)
): Promise<Uint8Array | undefined> {
  const { AAAARecord, DnsCodec, DnsMessageType, DnsRecordType } = general;
  const message = DnsCodec.decode(data);

  if (!message || !DnsMessageType.isResponse(message.messageType)) {
    return undefined;
  }

  const records = [...message.answers, ...message.additionalRecords];
  const hosts = new Set(
    records
      .filter(
        ({ name, recordType, ttl }) =>
          recordType === DnsRecordType.SRV &&
          ttl > 0 &&
          MATTER_SERVICES.some((service) => name.endsWith(service))
      )
      .map(({ value }) => (value as { target: string }).target)
  );

  for (const { name, recordType } of records) {
    if (recordType === DnsRecordType.AAAA) {
      hosts.delete(name);
    }
  }

  const addressRecords = await Promise.all(
    Array.from(hosts, async (host) => {
      const addresses = await resolve(host, announcer);

      return Array.from(new Set(addresses))
        .map((address) => address.split("%")[0] ?? "")
        .filter((address) => isIPv6(address))
        .map((address) => AAAARecord(host, address));
    })
  );
  const missing = addressRecords.flat();

  if (missing.length === 0) {
    return undefined;
  }

  const isMatterRecord = ({ name, recordType }: DnsRecord<unknown>) =>
    (recordType === DnsRecordType.SRV || recordType === DnsRecordType.TXT) &&
    MATTER_SERVICES.some((service) => name.endsWith(service));

  return DnsCodec.encode({
    messageType: DnsMessageType.Response,
    transactionId: 0,
    queries: [],
    authorities: [],
    answers: records.filter(isMatterRecord),
    additionalRecords: missing,
  });
}

/** Makes matter.js receive the completed announcements. */
export function completeAnnouncements(general: General, network: Network) {
  const createUdpChannel = network.createUdpChannel.bind(network);

  network.createUdpChannel = async (options): Promise<UdpChannel> => {
    const channel = await createUdpChannel(options);

    if (options.listeningPort !== MDNS_PORT) {
      return channel;
    }

    const onData = channel.onData.bind(channel);

    channel.onData = (listener) =>
      onData((netInterface, address, port, data) => {
        listener(netInterface, address, port, data);
        completeAnnouncement(general, data, address).then(
          (completed) =>
            completed && listener(netInterface, address, port, completed),
          () => {
            // Best effort: matter.js already has the original
          }
        );
      });

    return channel;
  };
}
