import { describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  Characteristic,
  HAPStatus,
  Service,
  type WithUUID,
} from "hap-nodejs";

import { HomeKit } from "./HomeKit.mts";

type Stored = { username: string; accessories: string };

function memoryStore(initial?: Stored) {
  let value = initial;

  return {
    get: () => value,
    set: (next: Stored) => {
      value = next;
    },
  };
}

function createHomeKit(store = memoryStore()) {
  let now = 0;
  const homekit = new HomeKit({ store, now: () => now });

  return {
    homekit,
    store,
    advance: (ms: number) => {
      now += ms;
    },
  };
}

function getAccessory(homekit: HomeKit, name: string) {
  return homekit.bridge.bridgedAccessories.find(
    (accessory) => accessory.displayName === name
  );
}

/**
 * The characteristic of an accessory, from whichever service has it
 */
function getCharacteristic(
  homekit: HomeKit,
  name: string,
  characteristic: WithUUID<new () => Characteristic>
) {
  return getAccessory(homekit, name)
    ?.services.find((service) =>
      service.characteristics.some(({ UUID }) => UUID === characteristic.UUID)
    )
    ?.getCharacteristic(characteristic);
}

function getValue(
  homekit: HomeKit,
  name: string,
  characteristic: WithUUID<new () => Characteristic>
) {
  return getCharacteristic(homekit, name, characteristic)?.value;
}

/**
 * A read handler's `HapStatusError` is rejected as its bare status code
 */
function isNoResponse(error: unknown) {
  return error === HAPStatus.SERVICE_COMMUNICATION_FAILURE;
}

describe("HomeKit", () => {
  test("exposes thermometers as temperature, humidity, battery", () => {
    const { homekit } = createHomeKit();

    homekit.update("thermobeacon", [
      {
        type: "thermometer",
        name: "Bedroom",
        temperature: 21.5,
        humidity: 40,
        battery_level: 15.4,
      },
      undefined,
    ]);

    const { CurrentTemperature, CurrentRelativeHumidity } = Characteristic;
    const { BatteryLevel, StatusLowBattery } = Characteristic;

    assert.equal(getValue(homekit, "Bedroom", CurrentTemperature), 21.5);
    assert.equal(getValue(homekit, "Bedroom", CurrentRelativeHumidity), 40);
    assert.equal(getValue(homekit, "Bedroom", BatteryLevel), 15);
    assert.equal(
      getValue(homekit, "Bedroom", StatusLowBattery),
      StatusLowBattery.BATTERY_LEVEL_LOW
    );
  });

  test("only adds the services of the fields a thermometer has", () => {
    const { homekit } = createHomeKit();

    homekit.update("dht22", {
      type: "thermometer",
      name: "Server Room",
      temperature: 30,
      humidity: 50,
    });

    const accessory = getAccessory(homekit, "Server Room");

    assert.ok(accessory?.getService(Service.TemperatureSensor));
    assert.equal(accessory?.getService(Service.Battery), undefined);
  });

  test("clamps battery levels above 100%", () => {
    const { homekit } = createHomeKit();

    homekit.update("thermobeacon", {
      type: "thermometer",
      name: "Bedroom",
      temperature: 20,
      battery_level: 104.2,
    });

    assert.equal(
      getValue(homekit, "Bedroom", Characteristic.BatteryLevel),
      100
    );
  });

  test("exposes the dishwasher as running and door sensors", () => {
    const { homekit } = createHomeKit();
    const { OccupancyDetected, ContactSensorState } = Characteristic;

    homekit.update("balay-dishwasher", {
      type: "dishwasher",
      name: "Dishwasher",
      state: 1,
      door_state: 0,
    });

    assert.equal(
      getValue(homekit, "Dishwasher", OccupancyDetected),
      OccupancyDetected.OCCUPANCY_DETECTED
    );
    assert.equal(
      getValue(homekit, "Dishwasher", ContactSensorState),
      ContactSensorState.CONTACT_DETECTED
    );

    homekit.update("balay-dishwasher", {
      type: "dishwasher",
      name: "Dishwasher",
      state: 0,
      door_state: 1,
    });

    assert.equal(
      getValue(homekit, "Dishwasher", OccupancyDetected),
      OccupancyDetected.OCCUPANCY_NOT_DETECTED
    );
    assert.equal(
      getValue(homekit, "Dishwasher", ContactSensorState),
      ContactSensorState.CONTACT_NOT_DETECTED
    );
  });

  test("ignores data types without a HomeKit mapping", () => {
    const { homekit, store } = createHomeKit();

    homekit.update("transmission", {
      type: "transmission",
      name: "Transmission",
      torrent_count: 3,
    });
    homekit.update("fast-speed-test", { speed: 100 });

    assert.equal(homekit.bridge.bridgedAccessories.length, 0);
    assert.equal(store.get(), undefined);
  });

  test("restores known accessories, with no response until updated", async () => {
    const { homekit: first, store } = createHomeKit();
    const reading = {
      type: "thermometer",
      name: "Bedroom",
      temperature: 20,
      humidity: 40,
    };

    first.update("thermobeacon", reading);

    const { homekit, advance } = createHomeKit(store);
    const accessory = getAccessory(homekit, "Bedroom");
    const temperature = getCharacteristic(
      homekit,
      "Bedroom",
      Characteristic.CurrentTemperature
    )!;

    assert.equal(accessory?.UUID, getAccessory(first, "Bedroom")?.UUID);
    assert.ok(accessory?.getService(Service.HumiditySensor));
    await assert.rejects(temperature.handleGetRequest(), isNoResponse);

    homekit.update("thermobeacon", { ...reading, temperature: 22 });

    assert.equal(await temperature.handleGetRequest(), 22);

    advance(10 * 60_000 + 1);

    await assert.rejects(temperature.handleGetRequest(), isNoResponse);
  });

  test("persists services added by later readings", () => {
    const { homekit: first, store } = createHomeKit();
    const reading = { type: "thermometer", name: "Bedroom", temperature: 20 };

    first.update("thermobeacon", reading);
    first.update("thermobeacon", { ...reading, battery_level: 80 });

    const { homekit } = createHomeKit(store);

    assert.ok(getAccessory(homekit, "Bedroom")?.getService(Service.Battery));
  });

  test("keeps the same bridge id across restarts", () => {
    const { store } = createHomeKit();

    createHomeKit(store).homekit.update("dht22", {
      type: "thermometer",
      name: "Server Room",
      temperature: 30,
    });
    const username = store.get()?.username;

    createHomeKit(store).homekit.update("dht22", {
      type: "thermometer",
      name: "Garage",
      temperature: 10,
    });

    assert.match(username!, /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/);
    assert.equal(store.get()?.username, username);
  });

  test("rejects malformed setup codes", async () => {
    const { homekit } = createHomeKit();

    await assert.rejects(homekit.start("12345678"), /HOMEKIT_PIN/);
  });

  test("does nothing without a setup code", async () => {
    const { homekit } = createHomeKit();

    await homekit.start("");
    await homekit.stop();
  });
});
