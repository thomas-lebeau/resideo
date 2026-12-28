import { createInterface } from "node:readline/promises";
import type { Other } from "../shared/AbstractPlugin.mts";
import { AbstractPlugin } from "../shared/AbstractPlugin.mts";
import {
  metricsClient,
  type MetricPoint,
  type MetricsClient,
} from "../shared/metrics.mts";

type Supply = {
  cups: string;
  distributorCode: string;
  pointType: number;
  // YYYY/MM/DD, or empty when unknown (from) or still active (to)
  validDateFrom?: string;
  validDateTo?: string;
};

type DistributorErrors = {
  distributorError?: Array<{ errorCode?: string; errorDescription?: string }>;
};

type Contract = {
  // Access tariff, e.g. 2.0TD. The first version of the API had the typo
  accessFare?: string;
  accesFare?: string;
  startDate?: string;
};

type ContractResponse = DistributorErrors & { contract?: Contract[] };

type SuppliesResponse = DistributorErrors & { supplies?: Supply[] };

type ConsumptionResponse = DistributorErrors & {
  timeCurve?: Array<{
    date: string; // YYYY/MM/DD
    time: string; // End of the hour, from 01:00 to 24:00
    consumptionKWh: number | null;
  }>;
};

const CONFIG = ["DATADIS_USERNAME", "DATADIS_PASSWORD"] as const;

const BASE_URL = "https://datadis.es";
const TIME_ZONE = "Europe/Madrid";
export const METRIC = "raspberry_home_monitor.electricity.consumption";

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

// Datadis is slow, and a month of readings can take more than a minute
const DATADIS_TIMEOUT = 120_000;
// Datadis refuses (429) the same query twice within 24 hours
const QUERY_INTERVAL = DAY + 5 * 60_000;
const RETRY_INTERVAL = 3 * HOUR;
const HISTORY_MONTHS = 12;
// Readings can be published out of order, or corrected afterwards
const OVERLAP = 7 * DAY;

// Up to 15 kW, i.e. homes: always on the 2.0TD tariff
const HOME_POINT_TYPE = 5;

// National holidays with a fixed date (MM/DD) are off-peak all day, the movable
// ones (Good Friday) and those that regions can replace are not
const HOLIDAYS = new Set([
  "01/01",
  "01/06",
  "05/01",
  "08/15",
  "10/12",
  "11/01",
  "12/06",
  "12/08",
  "12/25",
]);

class DatadisError extends Error {
  override name = "DatadisError";
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

/**
 * Hourly electricity consumption, published by Datadis a day or more late.
 * Datadog drops logs older than 18 hours, so readings are submitted as metric
 * points at the hour they were measured, instead of being returned as logs.
 *
 * The store holds `ready` (setup completed), `next_run_at`, and by CUPS
 * `last_reading_at:*` and `next_query_at:*`, all timestamps in ms.
 */
export class Datadis extends AbstractPlugin<Other, typeof CONFIG> {
  static readonly description = "Electricity consumption in Spain (Datadis)";

  private readonly metrics: MetricsClient;

  /**
   * @param metrics - Datadog client, overridable in tests
   */
  constructor(metrics: MetricsClient = metricsClient) {
    super(CONFIG);
    this.metrics = metrics;
  }

  override async setup(): Promise<void> {
    const token = await this.login();
    const supplies = await this.getSupplies(token);

    // The metric has to exist before historical values can be enabled for it.
    // The reading of the current hour will replace this point.
    const timestamp = Math.floor(Date.now() / HOUR) * HOUR;

    for (const supply of supplies) {
      this.logger.prompt(`Found supply ${getLabel(supply)}`);
      await this.submit(supply, await this.getContracts(token, supply), [
        { timestamp, value: 0 },
      ]);
    }

    this.logger.prompt(
      `Datadis publishes readings late, and Datadog drops late values by default. In Datadog, open Metrics > Catalog, select ${METRIC} (it can take a few minutes to appear), then Advanced > Configure > Enable historical metrics.`
    );

    const rl = createInterface({
      input: process.stdin,
      output: process.stdout,
    });

    try {
      await rl.question("Press Enter once it is enabled: ");
    } finally {
      rl.close();
    }

    this.patchStore({ ready: true });
    this.logger.prompt("Datadis is set up.");
  }

  async run(): Promise<undefined> {
    const now = Date.now();
    const { ready, next_run_at } = this.store.get() ?? {};

    if (!ready) {
      this.logger.warn("Datadis is not set up, run with --setup first");
      return;
    }

    if (Number(next_run_at ?? 0) > now) {
      return;
    }

    // Set first, so that a failure isn't retried every minute
    this.patchStore({ next_run_at: now + RETRY_INTERVAL });

    const token = await this.login();
    const supplies = await this.getSupplies(token);
    const nextQueries: number[] = [];

    for (const supply of supplies) {
      const key = `next_query_at:${supply.cups}`;
      let nextQueryAt = Number(this.store.get()?.[key] ?? 0);

      if (nextQueryAt <= now) {
        nextQueryAt = now + (await this.sync(token, supply, now));
        this.patchStore({ [key]: nextQueryAt });
      }

      nextQueries.push(nextQueryAt);
    }

    this.patchStore({ next_run_at: Math.min(...nextQueries) });
  }

  /**
   * Submits the new readings of a supply, oldest month first.
   *
   * @returns how long to wait before querying it again
   */
  private async sync(
    token: string,
    supply: Supply,
    now: number
  ): Promise<number> {
    const label = getLabel(supply);
    const key = `last_reading_at:${supply.cups}`;
    const lastReadingAt = Number(this.store.get()?.[key] ?? 0);
    const from = lastReadingAt > 0 ? lastReadingAt - OVERLAP : 0;
    const months = getMonths(getFirstDay(supply, from, now), now);
    let contracts: Contract[];

    try {
      contracts = await this.getContracts(token, supply);
    } catch (error) {
      // Readings sent without their tariff would be counted twice once it's known
      this.logger.error(
        new Error(`Failed to get the contract of ${label}`, { cause: error })
      );
      return isRateLimited(error) ? QUERY_INTERVAL : RETRY_INTERVAL;
    }

    for (const month of months) {
      try {
        const points = (
          await this.getConsumption(token, supply, month)
        ).filter(({ timestamp }) => timestamp >= from);

        if (points.length === 0) {
          continue;
        }

        await this.submit(supply, contracts, points);
        this.logger.info(
          `Submitted ${points.length} hourly readings of ${label} for ${month}`
        );

        if (!this.isDryRun) {
          const latest = Math.max(...points.map((point) => point.timestamp));
          const previous = Number(this.store.get()?.[key] ?? 0);
          this.patchStore({ [key]: Math.max(latest, previous) });
        }
      } catch (error) {
        // Some distributors always fail for the first month of a contract:
        // don't let a past month block the following ones
        if (
          error instanceof DatadisError &&
          !isRateLimited(error) &&
          month !== months.at(-1)
        ) {
          this.logger.warn(
            `Skipping readings of ${label} for ${month}: ${error.message}`
          );
          continue;
        }

        this.logger.error(
          new Error(`Failed to sync ${label} for ${month}`, { cause: error })
        );
        return isRateLimited(error) ? QUERY_INTERVAL : RETRY_INTERVAL;
      }
    }

    return QUERY_INTERVAL;
  }

  private async submit(
    supply: Supply,
    contracts: Contract[],
    points: MetricPoint[]
  ): Promise<void> {
    // Tags apply to all the points of a submission
    const groups = new Map<string, MetricPoint[]>();

    for (const point of points) {
      const tags = [
        `supply:${getLabel(supply)}`,
        ...getTariffTags(supply, contracts, point.timestamp),
      ].join(",");
      groups.set(tags, [...(groups.get(tags) ?? []), point]);
    }

    for (const [tags, group] of Array.from(groups)) {
      await this.metrics.submitMetric(METRIC, group, tags.split(","));
    }
  }

  private patchStore(values: Record<string, string | number | boolean>): void {
    this.store.set({ ...this.store.get(), ...values });
  }

  /**
   * @returns a bearer token, sent by Datadis as plain text
   */
  private async login(): Promise<string> {
    const response = await fetch(`${BASE_URL}/nikola-auth/tokens/login`, {
      method: "POST",
      body: new URLSearchParams({
        username: this.config.DATADIS_USERNAME,
        password: this.config.DATADIS_PASSWORD,
      }),
      signal: AbortSignal.timeout(DATADIS_TIMEOUT),
    });
    const body = await response.text();

    // Both are answered with a 500, the second one when the username is unknown
    if (/bad credentials|data not found/i.test(body)) {
      throw new DatadisError(
        "Datadis rejected DATADIS_USERNAME or DATADIS_PASSWORD",
        response.status
      );
    }

    if (!response.ok) {
      throw new DatadisError(
        `Datadis login failed, HTTP status: ${response.status}`,
        response.status
      );
    }

    return body.trim();
  }

  private async get<T extends DistributorErrors>(
    token: string,
    path: string,
    params: Record<string, string> = {}
  ): Promise<T> {
    const response = await fetch(
      `${BASE_URL}/api-private/api/${path}?${new URLSearchParams(params)}`,
      {
        headers: { Authorization: `Bearer ${token}` },
        signal: AbortSignal.timeout(DATADIS_TIMEOUT),
      }
    );

    if (!response.ok) {
      throw new DatadisError(
        `HTTP error! status: ${response.status}`,
        response.status
      );
    }

    return (await response.json()) as T;
  }

  private async getSupplies(token: string): Promise<Supply[]> {
    const response = await this.get<SuppliesResponse>(token, "get-supplies-v2");
    const today = formatDay(Date.now());
    const supplies = (response.supplies ?? []).filter(
      ({ validDateTo }) => !validDateTo || validDateTo >= today
    );

    if (supplies.length === 0) {
      throw new DatadisError(
        `No active supply found${describeErrors(response)}`,
        200
      );
    }

    return supplies;
  }

  private async getContracts(
    token: string,
    supply: Supply
  ): Promise<Contract[]> {
    const response = await this.get<ContractResponse>(
      token,
      "get-contract-detail-v2",
      { cups: supply.cups, distributorCode: supply.distributorCode }
    );
    const contracts = response.contract ?? [];

    if (contracts.length === 0) {
      throw new DatadisError(`No contract${describeErrors(response)}`, 200);
    }

    return contracts;
  }

  /**
   * @param month - YYYY/MM
   */
  private async getConsumption(
    token: string,
    supply: Supply,
    month: string
  ): Promise<MetricPoint[]> {
    const response = await this.get<ConsumptionResponse>(
      token,
      "get-consumption-data-v2",
      {
        cups: supply.cups,
        distributorCode: supply.distributorCode,
        startDate: month,
        endDate: month,
        measurementType: "0", // hourly
        pointType: String(supply.pointType),
      }
    );
    const readings = response.timeCurve ?? [];

    if (readings.length === 0 && response.distributorError?.length) {
      throw new DatadisError(`No readings${describeErrors(response)}`, 200);
    }

    return readings.flatMap(({ date, time, consumptionKWh }) => {
      const hour = Number.parseInt(time, 10);

      // Some distributors send an extra 00:00 on top of the 24 hours
      return hour >= 1 && typeof consumptionKWh === "number"
        ? [{ timestamp: toTimestamp(date, hour), value: consumptionKWh }]
        : [];
    });
  }
}

function isRateLimited(error: unknown): boolean {
  return error instanceof DatadisError && error.status === 429;
}

/** The CUPS identifies a home, so only its end leaves the machine. */
function getLabel({ cups }: Supply): string {
  return cups.trim().slice(-6).toLowerCase();
}

function describeErrors({ distributorError = [] }: DistributorErrors): string {
  const descriptions = distributorError.map(
    ({ errorCode, errorDescription }) => errorDescription ?? errorCode
  );

  return descriptions.length > 0 ? `: ${descriptions.join(", ")}` : "";
}

const dayFormat = new Intl.DateTimeFormat("en-CA", {
  timeZone: TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

const hourFormat = new Intl.DateTimeFormat("en-GB", {
  timeZone: TIME_ZONE,
  hour: "2-digit",
  hourCycle: "h23",
});

/** YYYY/MM/DD in Spain */
function formatDay(timestamp: number): string {
  return dayFormat.format(timestamp).replaceAll("-", "/");
}

/**
 * Price period of the 2.0TD tariff: punta (high), llano (medium) or valle (low).
 * Ceuta and Melilla have other hours, which are not supported.
 * @see https://www.boe.es/buscar/act.php?id=BOE-A-2020-1066
 */
export function getPeriod(timestamp: number): "punta" | "llano" | "valle" {
  const day = formatDay(timestamp);
  const hour = Number(hourFormat.format(timestamp));
  const weekday = new Date(`${day.replaceAll("/", "-")}T00:00:00Z`).getUTCDay();

  if (
    hour < 8 ||
    weekday === 0 ||
    weekday === 6 ||
    HOLIDAYS.has(day.slice(5))
  ) {
    return "valle";
  }

  return (hour >= 10 && hour < 14) || (hour >= 18 && hour < 22)
    ? "punta"
    : "llano";
}

function getTariffTags(
  supply: Supply,
  contracts: Contract[],
  timestamp: number
): string[] {
  const day = formatDay(timestamp);
  const byStartDate = [...contracts].sort((a, b) =>
    (a.startDate ?? "").localeCompare(b.startDate ?? "")
  );
  const contract =
    byStartDate.findLast(({ startDate = "" }) => startDate <= day) ??
    byStartDate[0];
  const fare = contract?.accessFare ?? contract?.accesFare;

  return [
    // Can come with a prefix, or as a longer description
    ...(fare
      ? [`fare:${(/\d\.\d\s?TD/i.exec(fare)?.[0] ?? fare).replaceAll(/[\s,]+/g, "").toLowerCase()}`]
      : []),
    ...(Number(supply.pointType) === HOME_POINT_TYPE
      ? [`period:${getPeriod(timestamp)}`]
      : []),
  ];
}

function getFirstDay(supply: Supply, from: number, now: number): string {
  if (from > 0) {
    return formatDay(from);
  }

  const [year, month] = formatDay(now).split("/").map(Number);
  const oldest = formatDay(Date.UTC(year, month - 1 - HISTORY_MONTHS, 1, 12));
  const { validDateFrom } = supply;

  return validDateFrom && validDateFrom > oldest ? validDateFrom : oldest;
}

/** Every month (YYYY/MM) from a day until now */
function getMonths(firstDay: string, now: number): string[] {
  const last = formatDay(now).slice(0, 7);
  const months: string[] = [];
  let [year, month] = firstDay.split("/").map(Number);

  for (;;) {
    const current = `${year}/${String(month).padStart(2, "0")}`;

    if (current > last) {
      return months;
    }

    months.push(current);
    [year, month] = month === 12 ? [year + 1, 1] : [year, month + 1];
  }
}

/**
 * Start of the nth hour of a day in Spain. Counting from midnight keeps the
 * hours distinct on the days the clocks change.
 */
export function toTimestamp(date: string, hour: number): number {
  const [year, month, day] = date.split("/").map(Number);
  const midnightUtc = Date.UTC(year, month - 1, day);
  // Clocks change at 01:00 UTC, so the offset is still the one of local midnight
  const offset = Number(hourFormat.format(midnightUtc));

  return midnightUtc + (hour - 1 - offset) * HOUR;
}
