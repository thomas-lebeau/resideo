import { describe, test } from "node:test";
import assert from "node:assert/strict";
import type { MatterAttribute, MatterClient } from "../shared/matter.mts";

process.env.ONVIS_PLUGS = JSON.stringify(["Washing Machine", "TV"]);

const { OnvisPlug } = await import("./onvis-plug.mts");

type Internals = {
  store: { get(): Record<string, string> | undefined };
  logger: { warn(message: string): void; error(error: Error): void };
};

const ON_OFF = 0x0006;
const POWER = 0x0090;
const ENERGY = 0x0091;

function attribute(
  clusterId: number,
  name: string,
  value: unknown,
  endpointId = 1
): MatterAttribute {
  return { endpointId, clusterId, name, value };
}

/**
 * @param devices - attributes of each paired plug, or the error reading it
 */
function createPlugin(devices: Record<string, MatterAttribute[] | Error>) {
  const logs: string[] = [];
  const matter: MatterClient = {
    listen: async () => {},
    pair: async () => "1",
    read: async (nodeId) => {
      const device = devices[nodeId];

      if (!device || device instanceof Error) {
        throw device ?? new Error("Unknown node");
      }

      return device;
    },
    close: async () => {},
    reset: () => {},
  };
  const plugin = new OnvisPlug(matter);
  const internals = plugin as unknown as Internals;

  // The node id of each fake device is the name of the plug
  internals.store = {
    get: () =>
      Object.fromEntries(Object.keys(devices).map((name) => [name, name])),
  };
  internals.logger.warn = (message) => logs.push(message);
  internals.logger.error = (error) => logs.push(error.message);

  return { plugin, logs };
}

describe("OnvisPlug.run", () => {
  test("converts the readings, wherever the clusters are", async () => {
    const { plugin } = createPlugin({
      "Washing Machine": [
        attribute(ON_OFF, "onOff", true, 1),
        attribute(POWER, "activePower", 42_500, 2),
        attribute(POWER, "rmsVoltage", 230_100, 2),
        attribute(POWER, "rmsCurrent", 185, 2),
        attribute(ENERGY, "cumulativeEnergyImported", { energy: 1_234_567n }, 2),
      ],
      TV: [
        attribute(ON_OFF, "onOff", false),
        attribute(POWER, "activePower", 0),
        attribute(POWER, "voltage", 229_000),
        attribute(POWER, "activeCurrent", 0),
      ],
    });

    assert.deepEqual(await plugin.run(), [
      {
        type: "smart-plug",
        name: "Washing Machine",
        state: 1,
        power: 42.5,
        voltage: 230.1,
        current: 0.185,
        energy: 1.234567,
      },
      {
        type: "smart-plug",
        name: "TV",
        state: 0,
        power: 0,
        voltage: 229,
        current: 0,
      },
    ]);
  });

  test("leaves out missing and null measurements", async () => {
    const { plugin } = createPlugin({
      "Washing Machine": [
        attribute(ON_OFF, "onOff", true),
        attribute(POWER, "activePower", null),
        attribute(POWER, "rmsVoltage", null),
        attribute(POWER, "voltage", 230_000),
        attribute(ENERGY, "cumulativeEnergyImported", null),
      ],
      TV: [],
    });

    assert.deepEqual(await plugin.run(), [
      { type: "smart-plug", name: "Washing Machine", state: 1, voltage: 230 },
      { type: "smart-plug", name: "TV" },
    ]);
  });

  test("still reports the other plugs when one is unreachable", async () => {
    const { plugin, logs } = createPlugin({
      "Washing Machine": new Error("timeout"),
      TV: [attribute(ON_OFF, "onOff", true)],
    });

    assert.deepEqual(await plugin.run(), [
      { type: "smart-plug", name: "TV", state: 1 },
    ]);
    assert.deepEqual(logs, ['Failed to read "Washing Machine"']);
  });

  test("warns about plugs that aren't paired", async () => {
    const { plugin, logs } = createPlugin({
      TV: [attribute(ON_OFF, "onOff", true)],
    });

    assert.equal((await plugin.run()).length, 1);
    assert.deepEqual(logs, [
      '"Washing Machine" is not paired, run with --setup first',
    ]);
  });
});

describe("OnvisPlug configuration", () => {
  for (const value of ['{"TV":1}', '["TV",1]', '[""]']) {
    test(`rejects ONVIS_PLUGS=${value}`, (t) => {
      const previous = process.env.ONVIS_PLUGS;
      process.env.ONVIS_PLUGS = value;
      t.after(() => (process.env.ONVIS_PLUGS = previous));

      assert.throws(() => new OnvisPlug(), /must be a JSON list of names/);
    });
  }
});
