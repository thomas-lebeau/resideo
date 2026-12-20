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
  getCurrentAppPackage(): Promise<string | undefined>;
  getApplications(): Promise<Map<string, string>>;
};

function createPlugin(
  powerState: string | undefined,
  currentAppPackage?: string,
  applications: Record<string, string> = {
    "com.google.android.youtube.tv": "YouTube",
  }
) {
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
  plugin.getCurrentAppPackage = async () => {
    calls.push("current_app");
    return currentAppPackage;
  };
  plugin.getApplications = async () => new Map(Object.entries(applications));

  return { plugin, calls };
}

describe("PhilipsTV", () => {
  test("reports volume, ambilight, and resolved current_app when on", async () => {
    const { plugin } = createPlugin("On", "com.google.android.youtube.tv");

    assert.deepEqual(await plugin.run(), {
      type: "philips_tv",
      name: "Philips TV",
      state: 1,
      power_state: "On",
      volume: 12,
      muted: false,
      ambilight_mode: "internal",
      current_app: "YouTube",
    });
  });

  test("resolves known system packages to friendly names", async () => {
    const { plugin } = createPlugin("On", "org.droidtv.playtv");

    assert.equal((await plugin.run()).current_app, "TV");
  });

  test("falls back to package name when app is not in applications list", async () => {
    const { plugin } = createPlugin("On", "com.example.unknown");

    assert.equal((await plugin.run()).current_app, "com.example.unknown");
  });

  test("omits current_app when remote is not paired or unavailable", async () => {
    const { plugin } = createPlugin("On", undefined);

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
