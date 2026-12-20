import type { Other } from "../shared/index.mts";
import { AbstractPlugin, agent, HTTP_TIMEOUT } from "../shared/index.mts";
import {
  getAndroidTVCurrentApp,
  pairAndroidTV,
} from "../shared/android-tv-remote.mts";
import { createHash } from "node:crypto";
import { createInterface } from "node:readline/promises";

type PhilipsTVDevice = Other & {
  type: "philips_tv";
  power_state?: "On" | "Standby" | "StandbyKeep";
  volume?: number;
  muted?: boolean;
  ambilight_mode?: string;
  current_app?: string;
};

type Endpoint =
  | "/powerstate"
  | "/audio/volume"
  | "/ambilight/mode"
  | "/applications";

type PhilipsTVResponse<T extends Endpoint> = T extends "/powerstate"
  ? PowerStateResponse
  : T extends "/audio/volume"
  ? VolumeResponse
  : T extends "/ambilight/mode"
  ? AmbilightModeResponse
  : T extends "/applications"
  ? ApplicationsResponse
  : never;

type PowerStateResponse = {
  powerstate: "On" | "Standby" | "StandbyKeep";
};

type VolumeResponse = {
  current: number;
  min: number;
  max: number;
  muted: boolean;
};

type AmbilightModeResponse = {
  current: string;
};

type ApplicationsResponse = {
  applications?: Array<{
    label?: string;
    intent?: {
      component?: {
        packageName?: string;
      };
    };
  }>;
};

const SYSTEM_APP_LABELS: Record<string, string> = {
  "org.droidtv.playtv": "TV",
  "org.droidtv.channels": "TV",
  "com.google.android.tvlauncher": "Home",
  "com.google.android.apps.tv.launcherx": "Home",
  "com.android.tv.settings": "Settings",
  "org.droidtv.settings": "Settings",
};

const appLabelsCache = new Map<string, string>();

const CONFIG = [
  "PHILIPS_TV_HOST",
  "PHILIPS_TV_DEVICE_ID",
  "PHILIPS_TV_AUTH_KEY",
] as const;

const STATE = {
  Off: 0,
  On: 1,
} as const;

export class PhilipsTV extends AbstractPlugin<PhilipsTVDevice, typeof CONFIG> {
  static readonly description = "Philips Android TV monitoring";
  private readonly baseUrl: string;

  constructor() {
    super(CONFIG);
    this.baseUrl = `https://${this.config.PHILIPS_TV_HOST}:1926/6`;
  }

  /**
   * Creates a digest authentication header
   */
  private createDigestAuth(
    method: string,
    path: string,
    response401: Response
  ): string {
    const wwwAuth = response401.headers.get("www-authenticate");
    if (!wwwAuth) {
      throw new Error("No WWW-Authenticate header found");
    }

    // Parse the WWW-Authenticate header
    const realm = wwwAuth.match(/realm="([^"]+)"/)?.[1] || "";
    const nonce = wwwAuth.match(/nonce="([^"]+)"/)?.[1] || "";
    const qop = wwwAuth.match(/qop="([^"]+)"/)?.[1] || "";

    const username = this.config.PHILIPS_TV_DEVICE_ID;
    const password = this.config.PHILIPS_TV_AUTH_KEY;

    // Calculate HA1
    const ha1 = createHash("md5")
      .update(`${username}:${realm}:${password}`)
      .digest("hex");

    // Calculate HA2
    const ha2 = createHash("md5").update(`${method}:${path}`).digest("hex");

    // Generate client nonce and nc
    const nc = "00000001";
    const cnonce = Math.random().toString(36).substring(2, 15);

    // Calculate response
    const responseHash = createHash("md5")
      .update(`${ha1}:${nonce}:${nc}:${cnonce}:${qop}:${ha2}`)
      .digest("hex");

    // Build the Authorization header
    return `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${path}", qop=${qop}, nc=${nc}, cnonce="${cnonce}", response="${responseHash}"`;
  }

  /**
   * Makes an authenticated request to the Philips TV API
   */
  private async fetch<T extends Endpoint>(
    endpoint: T
  ): Promise<PhilipsTVResponse<T>> {
    const url = `${this.baseUrl}${endpoint}`;
    const path = `/6${endpoint}`;

    // First attempt without auth to get the challenge
    const response = await fetch(url, {
      method: "GET",
      headers: {
        Accept: "application/json",
      },
      signal: AbortSignal.timeout(HTTP_TIMEOUT),
      // @ts-expect-error - dispatcher is not defined in the fetch API types
      dispatcher: agent,
    });

    if (response.status === 401) {
      // Create digest auth header from the challenge
      const authHeader = this.createDigestAuth("GET", path, response);

      // Retry with authentication
      const authResponse = await fetch(url, {
        method: "GET",
        headers: {
          Authorization: authHeader,
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(HTTP_TIMEOUT),
        // @ts-expect-error - dispatcher is not defined in the fetch API types
        dispatcher: agent,
      });

      if (!authResponse.ok) {
        throw new Error(`HTTP error! status: ${authResponse.status}`);
      }

      return (await authResponse.json()) as PhilipsTVResponse<T>;
    }

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    return (await response.json()) as PhilipsTVResponse<T>;
  }

  private async getPowerState(): Promise<
    PowerStateResponse["powerstate"] | undefined
  > {
    try {
      const response = await this.fetch("/powerstate");
      return response.powerstate;
    } catch (error) {
      this.logger.debug("Failed to get power state", { error });
      return undefined;
    }
  }

  private async getVolume(): Promise<
    Pick<VolumeResponse, "current" | "muted"> | undefined
  > {
    try {
      const response = await this.fetch("/audio/volume");
      return {
        current: response.current,
        muted: response.muted,
      };
    } catch (error) {
      this.logger.debug("Failed to get volume", { error });
      return undefined;
    }
  }

  private async getAmbilightMode(): Promise<string | undefined> {
    try {
      const response = await this.fetch("/ambilight/mode");
      return response.current;
    } catch (error) {
      this.logger.debug("Failed to get ambilight mode", { error });
      return undefined;
    }
  }

  private async getApplications(): Promise<Map<string, string>> {
    const labels = new Map<string, string>();
    try {
      const response = await this.fetch("/applications");
      for (const app of response.applications ?? []) {
        const pkg = app.intent?.component?.packageName;
        if (pkg && app.label) {
          labels.set(pkg, app.label);
        }
      }
    } catch (error) {
      this.logger.debug("Failed to get applications", { error });
    }
    return labels;
  }

  private async resolveAppName(packageName: string): Promise<string> {
    if (SYSTEM_APP_LABELS[packageName]) {
      return SYSTEM_APP_LABELS[packageName];
    }

    const cached = appLabelsCache.get(packageName);
    if (cached) {
      return cached;
    }

    const labels = await this.getApplications();
    labels.forEach((label, pkg) => {
      appLabelsCache.set(pkg, label);
    });

    return appLabelsCache.get(packageName) ?? packageName;
  }

  private async getCurrentAppPackage(): Promise<string | undefined> {
    const stored = this.store.get();
    const cert = stored?.remote_cert;
    const key = stored?.remote_key;
    if (typeof cert !== "string" || typeof key !== "string") {
      this.logger.debug(
        "Android TV Remote not paired; run with --setup to enable current_app"
      );
      return undefined;
    }

    try {
      return await getAndroidTVCurrentApp(this.config.PHILIPS_TV_HOST, {
        cert,
        key,
      });
    } catch (error) {
      this.logger.debug("Failed to get current app", { error });
      return undefined;
    }
  }

  private async getCurrentApp(): Promise<string | undefined> {
    const packageName = await this.getCurrentAppPackage();
    if (!packageName) {
      return undefined;
    }
    return this.resolveAppName(packageName);
  }

  override async setup(): Promise<void> {
    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    try {
      this.logger.prompt(
        `Starting Android TV Remote pairing with ${this.config.PHILIPS_TV_HOST}...`
      );
      const credentials = await pairAndroidTV(
        this.config.PHILIPS_TV_HOST,
        async () => {
          this.logger.prompt(
            "Enter the 6-character pairing code shown on your Philips TV:"
          );
          return rl.question("PIN: ");
        }
      );

      this.store.set({
        remote_cert: credentials.cert,
        remote_key: credentials.key,
      });
      this.logger.prompt("Philips TV paired successfully.");
    } finally {
      rl.close();
    }
  }

  async run(): Promise<PhilipsTVDevice> {
    const powerState = await this.getPowerState();
    const isOn = powerState === "On";

    // The TV can keep answering in standby, with the last volume it had
    const [volume, ambilightMode, currentApp] = isOn
      ? await Promise.all([
          this.getVolume(),
          this.getAmbilightMode(),
          this.getCurrentApp(),
        ])
      : [];

    return {
      type: "philips_tv",
      name: "Philips TV",
      state: isOn ? STATE.On : STATE.Off,
      ...(powerState && { power_state: powerState }),
      ...(volume && {
        volume: volume.current,
        muted: volume.muted,
      }),
      ...(ambilightMode && { ambilight_mode: ambilightMode }),
      ...(currentApp && { current_app: currentApp }),
    };
  }
}
