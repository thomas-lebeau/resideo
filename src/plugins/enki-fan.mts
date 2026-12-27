import type { Light } from "../shared/index.mts";
import { AbstractPlugin, HTTP_TIMEOUT } from "../shared/index.mts";

type Fan = {
  type: "fan";
  name: string;
  state: 0 | 1;
  speed: number; // 0 (off) to 6
  airflow_mode?: string; // "manual" or "breeze"
  direction?: "summer" | "winter";
};

type TokenResponse = {
  access_token: string;
  expires_in: number; // seconds, about 5 minutes
  refresh_token?: string;
  refresh_expires_in?: number; // seconds, about 30 minutes
};

type HomesResponse = {
  items: Array<{ id: string }>;
};

type DashboardResponse = {
  sections: Array<{
    items?: Array<{
      title?: { label?: string };
      isEnabled?: boolean;
      state?: string;
      // Groups have no nodeId
      metadata?: { nodeId?: string; deviceType?: string };
    }>;
  }>;
};

/** `lastReportedValue` is null until the fan has reported it once */
type Reported<T> = { lastReportedValue?: T | null };

type LightState = {
  power?: "ON" | "OFF";
  brightness?: number; // 0 to 1
  colorTemperature?: string; // e.g. "T4000K"
};

type FanNode = {
  homeId: string;
  nodeId: string;
  name: string;
  reachable: boolean;
};

type Session = {
  email: string;
  accessToken?: string | undefined;
  accessExpiresAt: number;
  refreshToken?: string | undefined;
  refreshExpiresAt: number;
  /** Renewal in progress, shared by the requests sent in parallel */
  renewal?: Promise<string> | undefined;
  rejected?: boolean;
};

const CONFIG = ["ENKI_EMAIL", "ENKI_PASSWORD"] as const;

const TOKEN_URL =
  "https://keycloak-prod.iot.leroymerlin.fr/realms/enki/protocol/openid-connect/token";
const CLIENT_ID = "enki-front";
const BASE_URL = "https://enki.api.devportal.adeo.cloud";

/**
 * Enki has no official public API: this is the one its mobile app uses. The
 * keys identify the app, not the user, and each service has its own.
 * @see https://github.com/ghislainfrs/enki-siroco-ha
 */
const SERVICES = {
  home: {
    path: "/api-enki-home-prod/v1",
    key: "FULsxyI3x1f7MtLVOsP6V1DeAPmBQJCB",
  },
  dashboard: {
    path: "/api-enki-mobile-bff-prod/v1/dashboard",
    key: "hTFx7uzWpn2JRpeylsZRRK00hd7lxH3V",
  },
  airflow: {
    path: "/api-enki-airflow-prod/v1/airflow",
    key: "6ex5WlshxPnnNsqHGoyN5u6dCIIdbFYG",
  },
  lighting: {
    path: "/api-enki-lighting-prod/v1/lighting",
    key: "9UO9gla4t7rJqkYgJNS0PzGFIWh9t9B5",
  },
} as const;

type Service = keyof typeof SERVICES;

const DIRECTIONS: Record<string, Fan["direction"]> = {
  COUNTERCLOCKWISE: "summer", // pushes the air down
  CLOCKWISE: "winter",
};

/** Renew tokens this long before they expire */
const EXPIRY_MARGIN = 30_000;

/**
 * Kept outside of the plugin, because a new instance is created on every tick.
 * In memory only: after a restart, the plugin just logs in again.
 */
let session: Session | undefined;

export class EnkiFan extends AbstractPlugin<Fan | Light, typeof CONFIG> {
  static readonly description = "Inspire ceiling fans via Enki (Leroy Merlin)";

  private readonly session: Session;

  constructor() {
    super(CONFIG);

    if (session?.email !== this.config.ENKI_EMAIL) {
      session = {
        email: this.config.ENKI_EMAIL,
        accessExpiresAt: 0,
        refreshExpiresAt: 0,
      };
    }

    this.session = session;
  }

  /**
   * Requests new tokens. Returns undefined if the credentials are rejected.
   */
  private async requestToken(
    grant: Record<string, string>
  ): Promise<string | undefined> {
    const response = await fetch(TOKEN_URL, {
      method: "POST",
      body: new URLSearchParams({ client_id: CLIENT_ID, ...grant }),
      signal: AbortSignal.timeout(HTTP_TIMEOUT),
    });

    if ([400, 401, 403].includes(response.status)) {
      return undefined;
    }

    if (!response.ok) {
      throw new Error(`Failed to log in to Enki: status ${response.status}`);
    }

    const token = (await response.json()) as TokenResponse;
    const now = Date.now();

    this.session.accessToken = token.access_token;
    this.session.accessExpiresAt = now + token.expires_in * 1000;
    this.session.refreshToken = token.refresh_token;
    this.session.refreshExpiresAt =
      now + (token.refresh_expires_in ?? 0) * 1000;

    return token.access_token;
  }

  private async renewAccessToken(): Promise<string> {
    const { refreshToken, refreshExpiresAt } = this.session;

    if (refreshToken && Date.now() < refreshExpiresAt - EXPIRY_MARGIN) {
      const accessToken = await this.requestToken({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
      });

      if (accessToken) return accessToken;
    }

    // Retrying a wrong password every minute could get the account locked
    if (!this.session.rejected) {
      const accessToken = await this.requestToken({
        grant_type: "password",
        username: this.config.ENKI_EMAIL,
        password: this.config.ENKI_PASSWORD,
      });

      if (accessToken) return accessToken;

      this.session.rejected = true;
    }

    throw new Error(
      "Enki rejected the login: check ENKI_EMAIL and ENKI_PASSWORD, then restart"
    );
  }

  private async getAccessToken(): Promise<string> {
    const { accessToken, accessExpiresAt } = this.session;

    if (accessToken && Date.now() < accessExpiresAt - EXPIRY_MARGIN) {
      return accessToken;
    }

    this.session.renewal ??= this.renewAccessToken().finally(() => {
      this.session.renewal = undefined;
    });

    return this.session.renewal;
  }

  /**
   * Returns undefined on a 404, i.e. when the fan doesn't have that feature.
   */
  private async get<T>(
    service: Service,
    endpoint: string,
    homeId?: string,
    retried = false
  ): Promise<T | undefined> {
    const { path, key } = SERVICES[service];
    const accessToken = await this.getAccessToken();
    const response = await fetch(`${BASE_URL}${path}${endpoint}`, {
      headers: {
        Authorization: `Bearer ${accessToken}`,
        "X-Gateway-APIKey": key,
        ...(homeId && { homeId }),
      },
      signal: AbortSignal.timeout(HTTP_TIMEOUT),
    });

    // The token can be revoked before it expires: retry once with a new one
    if ([401, 403].includes(response.status) && !retried) {
      // Unless a parallel request already renewed it
      if (this.session.accessToken === accessToken) {
        this.session.accessToken = undefined;
      }
      return this.get<T>(service, endpoint, homeId, true);
    }

    if (response.status === 404) {
      return undefined;
    }

    if (!response.ok) {
      throw new Error(
        `Failed to read from the Enki ${service} service: status ${response.status}`
      );
    }

    return (await response.json()) as T;
  }

  private async getFans(): Promise<FanNode[]> {
    const homes = await this.get<HomesResponse>("home", "/homes");

    const fans = await Promise.all(
      (homes?.items ?? []).map(async ({ id: homeId }) => {
        const dashboard = await this.get<DashboardResponse>(
          "dashboard",
          `/homes/${homeId}?hasGroups=true`
        );

        return (dashboard?.sections ?? [])
          .flatMap((section) => section.items ?? [])
          .flatMap(({ metadata, title, isEnabled, state }) =>
            metadata?.nodeId && metadata.deviceType === "ceiling_fans"
              ? {
                  homeId,
                  nodeId: metadata.nodeId,
                  name: title?.label ?? "Ceiling fan",
                  reachable: isEnabled === true && state !== "DEACTIVATED",
                }
              : []
          );
      })
    );

    // A fan can be listed in several sections of the dashboard
    return Array.from(
      new Map(fans.flat().map((fan) => [fan.nodeId, fan])).values()
    );
  }

  private async readFan({
    homeId,
    nodeId,
    name,
    reachable,
  }: FanNode): Promise<Array<Fan | Light>> {
    const lightName = `${name} light`;

    // Enki keeps returning the last known state of a fan without power
    if (!reachable) {
      return [
        { type: "fan", name, state: 0, speed: 0 },
        { type: "light", name: lightName, state: 0, brightness: 0 },
      ];
    }

    const read = async <T,>(service: Service, check: string) =>
      (await this.get<Reported<T>>(service, `/${nodeId}/${check}`, homeId))
        ?.lastReportedValue ?? undefined;

    const [speed, mode, rotation, light] = await Promise.all([
      read<number>("airflow", "check-fan-speed"),
      read<string>("airflow", "check-airflow-mode"),
      read<string>("airflow", "check-fan-rotation-direction"),
      read<LightState>("lighting", "check-light-state"),
    ]);

    const data: Array<Fan | Light> = [];

    if (speed !== undefined) {
      const direction = rotation && DIRECTIONS[rotation];

      data.push({
        type: "fan",
        name,
        state: speed > 0 ? 1 : 0,
        speed,
        ...(mode && { airflow_mode: mode.toLowerCase() }),
        ...(direction && { direction }),
      });
    }

    if (light?.power) {
      const kelvin = Number(light.colorTemperature?.match(/^T(\d+)K$/)?.[1]);

      data.push({
        type: "light",
        name: lightName,
        state: light.power === "ON" ? 1 : 0,
        ...(light.brightness !== undefined && {
          brightness: Math.round(light.brightness * 100),
        }),
        // In mirek, like the Philips Hue lights
        ...(kelvin && { color_temperature: Math.round(1_000_000 / kelvin) }),
      });
    }

    return data;
  }

  async run() {
    const fans = await this.getFans();

    if (fans.length === 0) {
      throw new Error("No ceiling fan found in this Enki account");
    }

    return (await Promise.all(fans.map((fan) => this.readFan(fan)))).flat();
  }
}
