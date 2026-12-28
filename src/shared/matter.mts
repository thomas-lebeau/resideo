import { rmSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";
import type { Fabric, NodeDiscoveryType } from "@matter/main/protocol";
import type { NodeId } from "@matter/main/types";
import type { CommissioningController } from "@project-chip/matter.js";
import { STORE_DIRECTORY } from "../utils/store.mts";
import { lazyImport } from "./lazyImport.mts";
import { completeAnnouncements } from "./mdnsAddresses.mts";

/**
 * Minimal Matter controller, to read devices that are already on the network
 * (Wi-Fi, or Thread through a border router).
 *
 * The app joins the device as an additional admin ("multi-admin"), so it keeps
 * working with the ecosystem it was first added to (Apple Home, Google Home...).
 */

export type MatterAttribute = {
  endpointId: number;
  clusterId: number;
  name: string;
  value: unknown;
};

export interface MatterClient {
  /**
   * Starts listening for devices. Call it before pairing mode is turned on: some
   * border routers only announce the device at that moment.
   */
  listen(): Promise<void>;
  /** Pairs a device from its setup code and returns its node id. */
  pair(pairingCode: string): Promise<string>;
  /** Reads all the attributes of the given clusters, on every endpoint. */
  read(nodeId: string, clusterIds: number[]): Promise<MatterAttribute[]>;
  /** Closes the connections, for good: matter.js can't reopen them. */
  close(): Promise<void>;
  /** Forgets the paired devices and the identity of this controller. */
  reset(): void;
}

const CONTROLLER_ID = "matter";
// Shown by the other ecosystems in the list of services the device is linked to
const FABRIC_LABEL = "Raspberry Home Monitor";
const DISCOVERY_TIMEOUT_SECONDS = 60;
const REDISCOVERY_TIMEOUT_SECONDS = 5;
// A lost device is searched for much longer than this by matter.js
const READ_TIMEOUT = 30_000;

const loadMatter = lazyImport(async () => ({
  default: {
    ...(await import("@matter/main")),
    ...(await import("@matter/main/clusters")),
    ...(await import("@matter/main/protocol")),
    ...(await import("@matter/main/types")),
    ...(await import("@project-chip/matter.js")),
  },
}));

/** Parses a setup code, either the 11 digits or the `MT:` text of a QR code. */
export async function parsePairingCode(pairingCode: string) {
  const matter = await loadMatter();
  const code = pairingCode.trim();

  if (code.toUpperCase().startsWith("MT:")) {
    const [data] = matter.QrPairingCodeCodec.decode(code.toUpperCase());

    if (!data) {
      throw new Error("Invalid Matter QR code");
    }

    return {
      passcode: data.passcode,
      identifierData: { longDiscriminator: data.discriminator },
    };
  }

  const { passcode, shortDiscriminator } = matter.ManualPairingCodeCodec.decode(
    code.replace(/[\s-]/g, ""),
  );

  if (shortDiscriminator === undefined) {
    throw new Error("Invalid Matter pairing code");
  }

  return { passcode, identifierData: { shortDiscriminator } };
}

// Shared by all plugin instances: a new one is created on every tick, but the
// controller has to keep its sessions open between them.
let controllerPromise: Promise<CommissioningController> | undefined;

/**
 * Matter only works over IPv6. Without it matter.js fails with an obscure error
 * and can't be started again in the same process.
 */
function assertIPv6(): void {
  const hasIPv6 = Object.values(networkInterfaces()).some((addresses) =>
    addresses?.some(({ family, internal }) => family === "IPv6" && !internal),
  );

  if (!hasIPv6) {
    throw new Error("Matter needs IPv6, but no network interface has it");
  }
}

async function startController(): Promise<CommissioningController> {
  assertIPv6();

  const matter = await loadMatter();
  const { Environment, Logger, LogLevel } = matter;
  const environment = Environment.default;

  // The app handles its own signals and exit code
  environment.vars.set("runtime.signals", false);
  environment.vars.set("runtime.exitcode", false);
  environment.vars.set("storage.path", STORE_DIRECTORY);

  if (process.env.MATTER_LOGS === "1") {
    Logger.level = LogLevel.INFO;
    Logger.facilityLevels = { MdnsScanner: LogLevel.DEBUG };
  } else {
    Logger.level = LogLevel.FATAL;
  }

  completeAnnouncements(matter, environment.get(matter.Network));

  const controller = new matter.CommissioningController({
    environment: { environment, id: CONTROLLER_ID },
    autoConnect: false,
    autoSubscribe: false,
    adminFabricLabel: FABRIC_LABEL,
  });

  await controller.start();

  return controller;
}

function getController(): Promise<CommissioningController> {
  controllerPromise ??= startController().catch((error) => {
    controllerPromise = undefined;
    throw error;
  });

  return controllerPromise;
}

async function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout | undefined;

  try {
    return await Promise.race([
      promise,
      new Promise<never>((_, reject) => {
        timer = setTimeout(
          () =>
            reject(new Error(`Matter device did not answer within ${ms}ms`)),
          ms,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/** Whether the device is announced at another address than the last known one. */
async function hasMoved(
  controller: CommissioningController,
  nodeId: NodeId,
): Promise<boolean> {
  const { Environment, MdnsService } = await loadMatter();
  const { operationalId } = controller.paseCommissionerConfig.fabricData;
  const device = await Environment.default
    .get(MdnsService)
    // Only the operational id of the fabric is used
    .scanner.findOperationalDevice(
      { operationalId } as Fabric,
      nodeId,
      REDISCOVERY_TIMEOUT_SECONDS,
    );
  const lastAddress = controller
    .getCommissionedNodesDetails()
    .find((node) => node.nodeId === nodeId)?.operationalAddress;

  return (
    device !== undefined &&
    !device.addresses.some(
      ({ ip, port }) => `udp://[${ip}]:${port}` === lastAddress,
    )
  );
}

export const matterClient: MatterClient = {
  async listen() {
    await getController();
  },

  async pair(pairingCode) {
    const matter = await loadMatter();
    const { passcode, identifierData } = await parsePairingCode(pairingCode);
    const controller = await getController();
    const { IndoorOutdoor } =
      matter.GeneralCommissioning.RegulatoryLocationType;

    const nodeId = await controller.commissionNode(
      {
        passcode,
        commissioning: {
          regulatoryLocation: IndoorOutdoor,
          regulatoryCountryCode: "XX",
        },
        discovery: {
          identifierData,
          discoveryCapabilities: { onIpNetwork: true },
          timeoutSeconds: DISCOVERY_TIMEOUT_SECONDS,
        },
      },
      { connectNodeAfterCommissioning: false },
    );

    return nodeId.toString();
  },

  async read(nodeId, clusterIds) {
    const { NodeId, ClusterId, NodeDiscoveryType } = await loadMatter();
    const controller = await getController();
    const id = NodeId(BigInt(nodeId));

    const connect = (discoveryType: NodeDiscoveryType) =>
      // Without `forcedConnection`, a device that was offline for a while is
      // reported as unreachable forever, even once it's back.
      controller.createInteractionClient(id, discoveryType, {
        forcedConnection: true,
      });

    const readAttributes = async () => {
      // By default matter.js waits for the device to be discovered, and only
      // tries its last address after 10 minutes. Some border routers don't
      // answer the discovery queries, so the last address has to come first.
      const client = await connect(NodeDiscoveryType.None).catch(
        async (error) => {
          // That wait also blocks the next reads, so only start it for a device
          // that has moved: matter.js then uses the new address right away.
          if (await hasMoved(controller, id)) {
            return connect(NodeDiscoveryType.FullDiscovery);
          }

          throw error;
        },
      );

      return client.getMultipleAttributes({
        attributes: clusterIds.map((id) => ({ clusterId: ClusterId(id) })),
      });
    };

    const attributes = await withTimeout(readAttributes(), READ_TIMEOUT);

    return attributes.map(({ path, value }) => ({
      endpointId: path.endpointId,
      clusterId: path.clusterId,
      name: path.attributeName,
      value,
    }));
  },

  async close() {
    const controller = await controllerPromise?.catch(() => undefined);
    controllerPromise = undefined;

    if (controller) {
      const { Environment, MdnsService } = await loadMatter();

      await controller.close();
      // Not closed with the controller, and its sockets keep the process alive
      await Environment.default.get(MdnsService)[Symbol.asyncDispose]();
    }
  },

  reset() {
    rmSync(join(STORE_DIRECTORY, CONTROLLER_ID), {
      recursive: true,
      force: true,
    });
  },
};
