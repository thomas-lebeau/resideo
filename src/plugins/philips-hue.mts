import type { Light } from "../shared/index.mts";
import { AbstractPlugin, agent, HTTP_TIMEOUT } from "../shared/index.mts";

type AbstractButton = {
  type: "button";
  name: string;
};

type ButtonWithEvent = AbstractButton & {
  event: ButtonEvent;
  battery_state: BatteryState | "n/a";
  battery_level?: number;
  timestamp: number;
};

type ButtonWithoutEvent = AbstractButton & {
  battery_state: BatteryState;
  battery_level: number;
};

type Button = ButtonWithEvent | ButtonWithoutEvent;

type GroupType = "room" | "zone";

type LightGroup = {
  type: "light_group";
  group_type: GroupType;
  name: string;
  state: 0 | 1;
  brightness?: number;
};

type LightResponse = Array<{
  id_v1: string;
  metadata: {
    name: string;
  };
  on: {
    on: boolean;
  };
  // Absent on lights without dimming (e.g. smart plugs)
  dimming?: {
    brightness: number;
  };
  // Absent on lights without colour temperature (e.g. colour-only bulbs)
  color_temperature?: {
    // minimum: 50, maximum: 1000
    mirek: number;
  };
}>;

type ZigbeeConnectivityResponse = Array<{
  id_v1: string;
  status: "connected" | "disconnected" | "connectivity_issue";
}>;

type BatteryState = "normal" | "low" | "critical";
type DevicePowerResponse = Array<{
  id_v1: string;
  power_state: {
    battery_state: BatteryState;
    battery_level: number;
  };
}>;

type ButtonEvent =
  | "initial_press"
  | "repeat"
  | "short_release"
  | "long_release"
  | "double_short_release"
  | "long_press";

type ButtonResponse = Array<{
  id_v1: string;
  button: {
    last_event: ButtonEvent;
    button_report: {
      updated: string;
      event: ButtonEvent;
    };
  };
}>;

type DeviceResponse = Array<{
  id_v1: string;
  metadata: {
    name: string;
  };
}>;

// Rooms and zones share the same shape; their state lives in a grouped_light
type GroupResponse = Array<{
  id: string;
  metadata: {
    name: string;
  };
}>;

type GroupedLightResponse = Array<{
  owner: {
    rid: string;
    rtype: GroupType | "bridge_home";
  };
  // true if any light in the group is on
  on: {
    on: boolean;
  };
  // Average brightness of the lights that are on. Absent when no light in the group is dimmable
  dimming?: {
    brightness: number;
  };
}>;

type Endpoint =
  | "/resource/light"
  | "/resource/room"
  | "/resource/zone"
  | "/resource/grouped_light"
  | "/resource/button"
  | "/resource/device_power"
  | "/resource/device"
  | "/resource/zigbee_connectivity";

type Response<T extends Endpoint> = T extends "/resource/light"
  ? LightResponse
  : T extends "/resource/room" | "/resource/zone"
  ? GroupResponse
  : T extends "/resource/grouped_light"
  ? GroupedLightResponse
  : T extends "/resource/device_power"
  ? DevicePowerResponse
  : T extends "/resource/button"
  ? ButtonResponse
  : T extends "/resource/device"
  ? DeviceResponse
  : T extends "/resource/zigbee_connectivity"
  ? ZigbeeConnectivityResponse
  : unknown;

const STATE = {
  Off: 0,
  On: 1,
} as const;

const CONFIG = ["HUE_USERNAME", "HUE_HOST"] as const;
const ONE_MINUTE = 60_000 as const;

export class PhilipsHue extends AbstractPlugin<
  Light | LightGroup | Button,
  typeof CONFIG
> {
  static readonly description = "Philips Hue lights, rooms, zones and buttons";
  private readonly baseUrl: string;

  constructor() {
    super(CONFIG);

    this.baseUrl = `https://${this.config.HUE_HOST}/clip/v2`;
  }

  private async fetch<T extends Endpoint>(endpoint: T): Promise<Response<T>> {
    const response = await fetch(`${this.baseUrl}${endpoint}`, {
      headers: {
        "Hue-Application-Key": this.config.HUE_USERNAME,
      },
      signal: AbortSignal.timeout(HTTP_TIMEOUT),
      // @ts-expect-error - dispatcher is not defined in the fetch API types
      dispatcher: agent,
    });

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    const { data } = (await response.json()) as { data: Response<T> };
    return data;
  }

  private processLightResponse(
    lightResponse: Response<"/resource/light">,
    connectivityResponse: Response<"/resource/zigbee_connectivity">
  ): Array<Light | undefined> {
    return lightResponse.map((light) => {
      const connectivity = connectivityResponse.find(
        (conn) => conn.id_v1 === light.id_v1
      );

      const reachable = connectivity?.status === "connected";

      if (!reachable) {
        return {
          type: "light",
          name: light.metadata.name,
          state: STATE.Off,
          brightness: 0,
        } as const;
      }

      return {
        type: "light",
        name: light.metadata.name,
        state: light.on.on ? STATE.On : STATE.Off,
        ...(light.dimming && { brightness: light.dimming.brightness }),
        ...(light.color_temperature && {
          color_temperature: light.color_temperature.mirek,
        }),
      } as const;
    });
  }

  private processGroupResponse(
    groupedLightResponse: Response<"/resource/grouped_light">,
    roomResponse: Response<"/resource/room">,
    zoneResponse: Response<"/resource/zone">
  ): Array<LightGroup | undefined> {
    const groups = [
      ...roomResponse.map((room) => ({ ...room, group_type: "room" as const })),
      ...zoneResponse.map((zone) => ({ ...zone, group_type: "zone" as const })),
    ];

    return groups.map((group) => {
      const groupedLight = groupedLightResponse.find(
        (groupedLight) => groupedLight.owner.rid === group.id
      );

      if (!groupedLight) {
        return;
      }

      return {
        type: "light_group",
        group_type: group.group_type,
        name: group.metadata.name,
        state: groupedLight.on.on ? STATE.On : STATE.Off,
        ...(groupedLight.dimming && {
          brightness: groupedLight.dimming.brightness,
        }),
      } satisfies LightGroup;
    });
  }

  private processButtonResponse(
    buttonResponse: Response<"/resource/button">,
    deviceResponse: Response<"/resource/device">,
    devicePowerResponse: Response<"/resource/device_power">
  ): Array<Button | undefined> {
    return buttonResponse.map((button) => {
      const device = deviceResponse.find(
        (device) => device.id_v1 === button.id_v1
      );
      const devicePower = devicePowerResponse.find(
        (devicePower) => devicePower.id_v1 === button.id_v1
      );

      const { battery_level, battery_state } = devicePower?.power_state ?? {};
      const { event, updated } = button.button.button_report ?? {};
      const name = device?.metadata.name;

      if (!name) {
        return;
      }

      if (elapsed(updated) < ONE_MINUTE) {
        // Report last event if it has been updated in the last minute
        return {
          type: "button",
          name,
          event,
          battery_state: battery_state ?? "n/a",
          ...(battery_level ? { battery_level } : {}),
          // Use the last event timestamp
          timestamp: new Date(updated).getTime(),
        } satisfies ButtonWithEvent;
      } else if (battery_level && battery_state) {
        // Report only battery level if last event has not been updated in the last minute
        return {
          type: "button",
          name,
          battery_state,
          battery_level,
        } satisfies ButtonWithoutEvent;
      }

      return;
    });
  }

  async run() {
    const [
      lightResponse,
      connectivityResponse,
      groupedLightResponse,
      roomResponse,
      zoneResponse,
      buttonResponse,
      deviceResponse,
      devicePowerResponse,
    ] = await Promise.all([
      this.fetch("/resource/light"),
      this.fetch("/resource/zigbee_connectivity"),
      this.fetch("/resource/grouped_light"),
      this.fetch("/resource/room"),
      this.fetch("/resource/zone"),
      this.fetch("/resource/button"),
      this.fetch("/resource/device"),
      this.fetch("/resource/device_power"),
    ]);

    return [
      ...this.processLightResponse(lightResponse, connectivityResponse),
      ...this.processGroupResponse(
        groupedLightResponse,
        roomResponse,
        zoneResponse
      ),
      ...this.processButtonResponse(
        buttonResponse,
        deviceResponse,
        devicePowerResponse
      ),
    ].filter((log) => log !== undefined);
  }
}

function elapsed(updated: string): number {
  return Date.now() - new Date(updated).getTime();
}
