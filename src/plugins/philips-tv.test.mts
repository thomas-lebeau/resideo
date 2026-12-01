import { describe, test } from "node:test";
import assert from "node:assert/strict";

process.env.PHILIPS_TV_HOST = "tv.local";
process.env.PHILIPS_TV_DEVICE_ID = "device-id";
process.env.PHILIPS_TV_AUTH_KEY = "auth-key";

const { PhilipsTV } = await import("./philips-tv.mts");

type Internals = {
  run(): Promise<Record<string, unknown>>;
  getPowerState(): Promise<string | undefined>;
  getVolume(): Promise<{ current: number; muted: boolean } | undefined>;
  getAmbilightMode(): Promise<string | undefined>;
};

function createPlugin(powerState: string | undefined) {
  const plugin = new PhilipsTV() as unknown as Internals;
  const calls: string[] = [];

  plugin.getPowerState = async () => powerState;
  plugin.getVolume = async () => {
    calls.push("volume");
    return { current: 12, muted: false };
  };
  plugin.getAmbilightMode = async () => {
    calls.push("ambilight");
    return "internal";
  };

  return { plugin, calls };
}

describe("PhilipsTV", () => {
  test("reports volume and ambilight when on", async () => {
    const { plugin } = createPlugin("On");

    assert.deepEqual(await plugin.run(), {
      type: "philips_tv",
      name: "Philips TV",
      state: 1,
      power_state: "On",
      volume: 12,
      muted: false,
      ambilight_mode: "internal",
    });
  });

  test("only reports the power state in standby", async () => {
    const { plugin, calls } = createPlugin("Standby");

    assert.deepEqual(await plugin.run(), {
      type: "philips_tv",
      name: "Philips TV",
      state: 0,
      power_state: "Standby",
    });
    assert.deepEqual(calls, []);
  });

  test("reports off when the TV is unreachable", async () => {
    const { plugin, calls } = createPlugin(undefined);

    assert.deepEqual(await plugin.run(), {
      type: "philips_tv",
      name: "Philips TV",
      state: 0,
    });
    assert.deepEqual(calls, []);
  });
});
