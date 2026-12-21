import { join } from "node:path";
import { randomBytes } from "node:crypto";
import {
  Accessory,
  Bridge,
  Categories,
  Characteristic,
  HAPStatus,
  HAPStorage,
  HapStatusError,
  Service,
  uuid,
  type CharacteristicValue,
  type WithUUID,
} from "hap-nodejs";

import { Logger } from "./Loggers.mts";
import { Store, storeDirectory } from "./store.mts";
import { config } from "./config.mts";

const logger = new Logger("HomeKit");

const BRIDGE_NAME = "Home Monitor";
const DEFAULT_PORT = 51826;
const PIN_PATTERN = /^\d{3}-\d{2}-\d{3}$/;
/** Without an update for this long, the accessory shows "No Response" */
const STALE_AFTER = 10 * 60_000;
const LOW_BATTERY_LEVEL = 20;

type Item = { type: string; name: string; [key: string]: unknown };

/**
 * A HomeKit service exposed for a data field, when the item has that field
 */
type ServiceDefinition = {
  field: string;
  create: (name: string) => Service;
  /** The characteristic read by the Home app, guarded against stale data */
  characteristic: WithUUID<new () => Characteristic>;
  update: (service: Service, value: number) => void;
};

const clamp = (value: number, min: number, max: number) =>
  Math.min(max, Math.max(min, value));

/**
 * HomeKit services per data `type`. Data of any other type isn't exposed.
 */
const SERVICES: Record<string, ServiceDefinition[]> = {
  thermometer: [
    {
      field: "temperature",
      create: (name) => new Service.TemperatureSensor(name, "temperature"),
      characteristic: Characteristic.CurrentTemperature,
      update: (service, value) =>
        service.updateCharacteristic(
          Characteristic.CurrentTemperature,
          clamp(value, -270, 100)
        ),
    },
    {
      field: "humidity",
      create: (name) => new Service.HumiditySensor(name, "humidity"),
      characteristic: Characteristic.CurrentRelativeHumidity,
      update: (service, value) =>
        service.updateCharacteristic(
          Characteristic.CurrentRelativeHumidity,
          clamp(value, 0, 100)
        ),
    },
    {
      field: "battery_level",
      create: (name) => new Service.Battery(name, "battery"),
      characteristic: Characteristic.BatteryLevel,
      update: (service, value) => {
        const level = Math.round(clamp(value, 0, 100));

        service.updateCharacteristic(Characteristic.BatteryLevel, level);
        service.updateCharacteristic(
          Characteristic.StatusLowBattery,
          level < LOW_BATTERY_LEVEL
            ? Characteristic.StatusLowBattery.BATTERY_LEVEL_LOW
            : Characteristic.StatusLowBattery.BATTERY_LEVEL_NORMAL
        );
      },
    },
  ],
  dishwasher: [
    {
      field: "state",
      create: (name) =>
        new Service.OccupancySensor(`${name} Running`, "running"),
      characteristic: Characteristic.OccupancyDetected,
      update: (service, value) =>
        service.updateCharacteristic(
          Characteristic.OccupancyDetected,
          value
            ? Characteristic.OccupancyDetected.OCCUPANCY_DETECTED
            : Characteristic.OccupancyDetected.OCCUPANCY_NOT_DETECTED
        ),
    },
    {
      field: "door_state",
      create: (name) => new Service.ContactSensor(`${name} Door`, "door"),
      characteristic: Characteristic.ContactSensorState,
      update: (service, value) =>
        service.updateCharacteristic(
          Characteristic.ContactSensorState,
          value
            ? Characteristic.ContactSensorState.CONTACT_NOT_DETECTED
            : Characteristic.ContactSensorState.CONTACT_DETECTED
        ),
    },
  ],
};

/**
 * An accessory exposed by the bridge, persisted so it is recreated at startup
 */
type KnownAccessory = {
  slug: string;
  name: string;
  type: string;
  fields: string[];
};

type HomeKitStore = Pick<
  Store<{ username: string; accessories: string }>,
  "get" | "set"
>;

type ExposedAccessory = {
  accessory: Accessory;
  known: KnownAccessory;
  /** Services by data field */
  services: Map<string, Service>;
  updatedAt?: number;
};

/**
 * Exposes plugin data to Apple Home through a HAP bridge.
 * It is enabled by setting `HOMEKIT_PIN`.
 */
export class HomeKit {
  readonly bridge = new Bridge(
    BRIDGE_NAME,
    uuid.generate(config.PACKAGE_NAME)
  );

  private readonly accessories = new Map<string, ExposedAccessory>();
  private readonly store: HomeKitStore;
  private readonly now: () => number;
  private published = false;

  constructor({
    store = new Store("HomeKit"),
    now = Date.now,
  }: { store?: HomeKitStore; now?: () => number } = {}) {
    this.store = store;
    this.now = now;

    for (const known of this.loadKnownAccessories()) {
      this.addAccessory(known);
    }
  }

  /**
   * Publishes the bridge on the network, when `HOMEKIT_PIN` is set
   */
  async start(
    pin = process.env.HOMEKIT_PIN,
    port = Number(process.env.HOMEKIT_PORT) || DEFAULT_PORT
  ): Promise<void> {
    if (!pin) {
      return;
    }

    if (!PIN_PATTERN.test(pin)) {
      throw new Error(
        `HOMEKIT_PIN must look like 123-45-678, got ${JSON.stringify(pin)}`
      );
    }

    HAPStorage.setCustomStoragePath(join(storeDirectory, "homekit"));

    await this.bridge.publish({
      username: this.getUsername(),
      pincode: pin,
      port,
      category: Categories.BRIDGE,
    });

    this.published = true;

    if (!this.bridge._accessoryInfo?.paired()) {
      logger.info(
        `🏠 HomeKit bridge isn't paired yet: add it in the Home app with setup code ${pin}`
      );
    }
  }

  async stop(): Promise<void> {
    if (this.published) {
      this.published = false;
      await this.bridge.unpublish();
    }
  }

  /**
   * Updates the accessories from a plugin's data, creating new ones as needed
   */
  update(slug: string, data: unknown): void {
    const items = (Array.isArray(data) ? data : [data]).filter(isItem);

    for (const item of items) {
      const definitions = SERVICES[item.type];

      if (!definitions) {
        continue;
      }

      const fields = definitions
        .filter(({ field }) => isNumber(item[field]))
        .map(({ field }) => field);

      if (fields.length === 0) {
        continue;
      }

      const exposed = this.getOrAddAccessory(slug, item, fields);

      for (const definition of definitions) {
        const value = item[definition.field];
        const service = exposed.services.get(definition.field);

        if (isNumber(value) && service) {
          definition.update(service, value);
        }
      }

      exposed.updatedAt = this.now();
    }
  }

  private getOrAddAccessory(
    slug: string,
    item: Item,
    fields: string[]
  ): ExposedAccessory {
    const id = accessoryId(slug, item.name);
    const exposed = this.accessories.get(id);

    if (!exposed) {
      const added = this.addAccessory({
        slug,
        name: item.name,
        type: item.type,
        fields,
      });
      this.saveKnownAccessories();

      return added;
    }

    const newFields = fields.filter(
      (field) => !exposed.known.fields.includes(field)
    );

    if (newFields.length > 0) {
      exposed.known.fields.push(...newFields);
      this.addServices(exposed, newFields);
      this.saveKnownAccessories();
    }

    return exposed;
  }

  private addAccessory(known: KnownAccessory): ExposedAccessory {
    const id = accessoryId(known.slug, known.name);
    const accessory = new Accessory(known.name, uuid.generate(id));

    accessory
      .getService(Service.AccessoryInformation)!
      .setCharacteristic(Characteristic.Manufacturer, config.PACKAGE_NAME)
      .setCharacteristic(Characteristic.Model, known.slug)
      .setCharacteristic(Characteristic.SerialNumber, id)
      .setCharacteristic(Characteristic.FirmwareRevision, firmwareRevision());

    const exposed: ExposedAccessory = {
      accessory,
      known,
      services: new Map(),
    };

    this.addServices(exposed, known.fields);
    this.accessories.set(id, exposed);
    this.bridge.addBridgedAccessory(accessory);

    return exposed;
  }

  private addServices(exposed: ExposedAccessory, fields: string[]) {
    for (const definition of SERVICES[exposed.known.type] ?? []) {
      if (!fields.includes(definition.field)) {
        continue;
      }

      const service = exposed.accessory.addService(
        definition.create(exposed.known.name)
      );

      const characteristic = service.getCharacteristic(
        definition.characteristic
      );

      characteristic.onGet(() => {
        this.assertFresh(exposed);

        return characteristic.value as CharacteristicValue;
      });

      exposed.services.set(definition.field, service);
    }
  }

  /**
   * Shows "No Response" in the Home app rather than outdated values, e.g.
   * for a sensor out of BLE range or a restored accessory not read yet
   */
  private assertFresh(exposed: ExposedAccessory) {
    if (
      exposed.updatedAt === undefined ||
      this.now() - exposed.updatedAt > STALE_AFTER
    ) {
      throw new HapStatusError(HAPStatus.SERVICE_COMMUNICATION_FAILURE);
    }
  }

  private loadKnownAccessories(): KnownAccessory[] {
    try {
      return JSON.parse(this.store.get()?.accessories ?? "[]");
    } catch (error) {
      logger.warn("Failed to read the known HomeKit accessories", { error });
      return [];
    }
  }

  private saveKnownAccessories() {
    this.store.set({
      username: this.getUsername(),
      accessories: JSON.stringify(
        Array.from(this.accessories.values(), ({ known }) => known)
      ),
    });
  }

  /**
   * The bridge's MAC-like id. Pairings are tied to it, so it is persisted.
   */
  private getUsername(): string {
    const stored = this.store.get()?.username;

    if (stored) {
      return stored;
    }

    const username = Array.from(randomBytes(6), (byte) =>
      byte.toString(16).padStart(2, "0").toUpperCase()
    ).join(":");

    this.store.set({
      accessories: this.store.get()?.accessories ?? "[]",
      username,
    });

    return username;
  }
}

function accessoryId(slug: string, name: string) {
  return `${slug}:${name}`;
}

/**
 * HAP wants a x.y.z version: drop the `-dev` suffix
 */
function firmwareRevision() {
  return config.PACKAGE_VERSION.replace(/-.*$/, "");
}

function isItem(value: unknown): value is Item {
  return (
    typeof value === "object" &&
    value !== null &&
    typeof (value as Item).type === "string" &&
    typeof (value as Item).name === "string"
  );
}

function isNumber(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

export default new HomeKit();
