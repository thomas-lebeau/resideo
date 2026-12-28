import { createInterface } from "node:readline/promises";
import type { Other } from "../shared/AbstractPlugin.mts";
import { AbstractPlugin } from "../shared/AbstractPlugin.mts";
import {
  matterClient,
  type MatterAttribute,
  type MatterClient,
} from "../shared/matter.mts";

type SmartPlug = Other & {
  type: "smart-plug";
  power?: number; // W
  voltage?: number; // V
  current?: number; // A
  energy?: number; // kWh, total since the plug was installed or reset
};

const CONFIG = ["ONVIS_PLUGS"] as const;

const CLUSTER = {
  OnOff: 0x0006,
  ElectricalPowerMeasurement: 0x0090,
  ElectricalEnergyMeasurement: 0x0091,
} as const;

// Matter reports mW, mV, mA and mWh
const MILLI = 1_000;
const MILLI_TO_KILO = 1_000_000;

/**
 * The store holds the Matter node id of each paired plug, by name.
 */
export class OnvisPlug extends AbstractPlugin<SmartPlug, typeof CONFIG> {
  static readonly description =
    "Onvis smart plugs with energy meter (Matter over Thread)";

  private readonly names: string[];
  private readonly matter: MatterClient;

  /**
   * @param matter - Matter controller, overridable in tests
   */
  constructor(matter: MatterClient = matterClient) {
    super(CONFIG);

    this.names = parseNames(this.config.ONVIS_PLUGS);
    this.matter = matter;
  }

  override async setup(): Promise<void> {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    try {
      for (const name of this.names) {
        if (this.store.get()?.[name]) {
          this.logger.prompt(`"${name}" is already paired, skipping.`);
          continue;
        }

        await this.matter.listen();
        this.logger.prompt(
          `Pairing "${name}". Now turn on pairing mode for the plug in the app it was added to (e.g. Apple Home) to get a new setup code. If it was already on, turn it off and on again.`
        );
        const code = await rl.question("Setup code: ");
        this.logger.prompt("Pairing, this can take a minute...");
        const nodeId = await this.matter.pair(code);

        this.store.set({ ...this.store.get(), [name]: nodeId });
        this.logger.prompt(`"${name}" paired successfully.`);
      }
    } finally {
      rl.close();
      // Open connections would keep the process alive
      await this.matter.close();
    }
  }

  override async stop(): Promise<void> {
    await this.matter.close();
  }

  override clearStore(): void {
    super.clearStore();
    this.matter.reset();
  }

  async run(): Promise<SmartPlug[]> {
    const nodeIds = this.store.get() ?? {};

    const plugs = await Promise.all(
      this.names.map(async (name) => {
        const nodeId = nodeIds[name];

        if (!nodeId) {
          this.logger.warn(`"${name}" is not paired, run with --setup first`);
          return undefined;
        }

        try {
          const attributes = await this.matter.read(
            String(nodeId),
            Object.values(CLUSTER)
          );

          return toSmartPlug(name, attributes);
        } catch (error) {
          // One unreachable plug shouldn't drop the readings of the others
          this.logger.error(
            new Error(`Failed to read "${name}"`, { cause: error })
          );
          return undefined;
        }
      })
    );

    return plugs.filter((plug) => plug !== undefined);
  }
}

function parseNames(json: string): string[] {
  const names: unknown = JSON.parse(json);

  if (
    !Array.isArray(names) ||
    !names.every((name) => typeof name === "string" && name !== "")
  ) {
    throw new Error('ONVIS_PLUGS must be a JSON list of names, e.g. ["TV"]');
  }

  return Array.from(new Set(names));
}

/** Attributes are null while the plug has no measurement yet. */
function toUnit(value: unknown, divisor: number): number | undefined {
  return typeof value === "number" || typeof value === "bigint"
    ? Number(value) / divisor
    : undefined;
}

function toSmartPlug(name: string, attributes: MatterAttribute[]): SmartPlug {
  // The clusters can be on any endpoint, and often not on the same one
  const get = (clusterId: number, ...attributeNames: string[]) => {
    for (const attributeName of attributeNames) {
      const value = attributes.find(
        (attribute) =>
          attribute.clusterId === clusterId &&
          attribute.name === attributeName &&
          attribute.value !== null
      )?.value;

      if (value !== undefined) {
        return value;
      }
    }

    return undefined;
  };

  const { OnOff, ElectricalPowerMeasurement, ElectricalEnergyMeasurement } =
    CLUSTER;

  const onOff = get(OnOff, "onOff");
  const power = toUnit(get(ElectricalPowerMeasurement, "activePower"), MILLI);
  // AC devices can report either the RMS or the plain attributes
  const voltage = toUnit(
    get(ElectricalPowerMeasurement, "rmsVoltage", "voltage"),
    MILLI
  );
  const current = toUnit(
    get(ElectricalPowerMeasurement, "rmsCurrent", "activeCurrent"),
    MILLI
  );
  const cumulativeEnergy = get(
    ElectricalEnergyMeasurement,
    "cumulativeEnergyImported"
  ) as { energy?: number | bigint } | undefined;
  const energy = toUnit(cumulativeEnergy?.energy, MILLI_TO_KILO);

  return {
    type: "smart-plug",
    name,
    ...(typeof onOff === "boolean" && { state: onOff ? 1 : 0 }),
    ...(power !== undefined && { power }),
    ...(voltage !== undefined && { voltage }),
    ...(current !== undefined && { current }),
    ...(energy !== undefined && { energy }),
  };
}
