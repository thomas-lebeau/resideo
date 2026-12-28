import { afterEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";
import type { MetricsClient } from "../shared/metrics.mts";

process.env.DATADIS_USERNAME = "user";
process.env.DATADIS_PASSWORD = "p&ss";

const { Datadis, METRIC, toTimestamp } = await import("./datadis.mts");

type State = Record<string, string | number | boolean>;

const CUPS = "ES0021000000123456AB";
const NOW = Date.parse("2026-12-28T12:00:00Z");
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

const SUPPLY = {
  cups: CUPS,
  distributorCode: "2",
  pointType: 5,
  validDateFrom: "2026/11/10",
  validDateTo: "",
};

function reading(date: string, time: string, consumptionKWh: number) {
  return { cups: CUPS, date, time, consumptionKWh, obtainMethod: "Real" };
}

function curve(...timeCurve: unknown[]) {
  return () => Response.json({ timeCurve, distributorError: [] });
}

function status(code: number) {
  return () => new Response(null, { status: code });
}

/**
 * Creates a plugin with an in-memory store, a fake Datadis (one response per
 * month) and a fake Datadog
 */
function createPlugin({
  state = { ready: true },
  months = {},
  supplies = [SUPPLY],
  login = () => new Response("token"),
}: {
  state?: State;
  months?: Record<string, () => Response>;
  supplies?: unknown[];
  login?: () => Response;
} = {}) {
  mock.method(Date, "now", () => NOW);

  const submitMetric = mock.fn<MetricsClient["submitMetric"]>(async () => {});
  const plugin = new Datadis({ submitMetric });
  const { store } = plugin as unknown as {
    store: { get(): State; set(value: State): void };
  };
  let value = state;

  mock.method(store, "get", () => value);
  mock.method(store, "set", (next: State) => {
    value = next;
  });

  const requests: Array<{ url: URL; init: RequestInit }> = [];

  mock.method(globalThis, "fetch", async (input: string, init: RequestInit) => {
    const url = new URL(input);
    requests.push({ url, init });

    if (url.pathname.endsWith("/login")) {
      return login();
    }

    if (url.pathname.endsWith("/get-supplies-v2")) {
      return Response.json({ supplies, distributorError: [] });
    }

    return (months[url.searchParams.get("startDate") ?? ""] ?? curve())();
  });

  return {
    plugin,
    submitMetric,
    requests,
    getState: () => value,
    getMonths: () =>
      requests.flatMap(({ url }) => url.searchParams.get("startDate") ?? []),
    errors: mock.method(plugin.logger, "error", () => {}),
    warnings: mock.method(plugin.logger, "warn", () => {}),
  };
}

describe("Datadis", () => {
  afterEach(() => {
    mock.restoreAll();
  });

  test("submits readings at the hour they were measured", async () => {
    const { plugin, submitMetric, requests, getState } = createPlugin({
      months: {
        "2026/12": curve(
          reading("2026/12/26", "00:00", 9),
          reading("2026/12/26", "01:00", 0.1),
          reading("2026/12/26", "24:00", 0.2)
        ),
      },
    });

    assert.equal(await plugin.run(), undefined);

    assert.deepEqual(
      submitMetric.mock.calls.map((call) => call.arguments),
      [
        [
          METRIC,
          [
            { timestamp: Date.parse("2026-12-25T23:00:00Z"), value: 0.1 },
            { timestamp: Date.parse("2026-12-26T22:00:00Z"), value: 0.2 },
          ],
          ["supply:3456ab"],
        ],
      ]
    );
    assert.equal(String(requests[0].init.body), "username=user&password=p%26ss");
    assert.deepEqual(requests[1].init.headers, {
      Authorization: "Bearer token",
    });
    assert.deepEqual(Object.fromEntries(requests[2].url.searchParams), {
      cups: CUPS,
      distributorCode: "2",
      startDate: "2026/11",
      endDate: "2026/11",
      measurementType: "0",
      pointType: "5",
    });
    assert.equal(
      getState()[`last_reading_at:${CUPS}`],
      Date.parse("2026-12-26T22:00:00Z")
    );
  });

  test("fetches 12 months of history, then only what is recent", async () => {
    const first = createPlugin({
      supplies: [{ ...SUPPLY, validDateFrom: "2015/01/01" }],
    });
    await first.plugin.run();

    assert.equal(first.getMonths().length, 13);
    assert.equal(first.getMonths()[0], "2025/12");
    assert.equal(first.getMonths().at(-1), "2026/12");

    mock.restoreAll();

    const next = createPlugin({
      state: {
        ready: true,
        [`last_reading_at:${CUPS}`]: Date.parse("2026-12-26T22:00:00Z"),
      },
      months: {
        "2026/12": curve(
          reading("2026/12/10", "01:00", 1),
          reading("2026/12/25", "01:00", 2)
        ),
      },
    });
    await next.plugin.run();

    assert.deepEqual(next.getMonths(), ["2026/12"]);
    assert.deepEqual(
      next.submitMetric.mock.calls[0].arguments[1].map(({ value }) => value),
      [2]
    );
    assert.equal(
      next.getState()[`last_reading_at:${CUPS}`],
      Date.parse("2026-12-26T22:00:00Z")
    );
  });

  test("queries Datadis once a day", async () => {
    const { plugin, requests } = createPlugin();

    await plugin.run();
    const count = requests.length;

    mock.method(Date, "now", () => NOW + DAY);
    await plugin.run();
    assert.equal(requests.length, count);

    mock.method(Date, "now", () => NOW + DAY + HOUR);
    await plugin.run();
    assert.ok(requests.length > count);
  });

  test("does nothing before the setup", async () => {
    const { plugin, requests, warnings } = createPlugin({ state: {} });

    await plugin.run();

    assert.equal(requests.length, 0);
    assert.equal(warnings.mock.callCount(), 1);
  });

  test("skips a past month that fails", async () => {
    const { plugin, submitMetric, warnings, errors } = createPlugin({
      months: {
        "2026/11": status(500),
        "2026/12": curve(reading("2026/12/26", "01:00", 1)),
      },
    });

    await plugin.run();

    assert.equal(submitMetric.mock.callCount(), 1);
    assert.equal(warnings.mock.callCount(), 1);
    assert.equal(errors.mock.callCount(), 0);
  });

  test("stops when rate limited and waits a day", async () => {
    const { plugin, submitMetric, getState, errors } = createPlugin({
      months: {
        "2026/11": status(429),
        "2026/12": curve(reading("2026/12/26", "01:00", 1)),
      },
    });

    await plugin.run();

    assert.equal(submitMetric.mock.callCount(), 0);
    assert.equal(errors.mock.callCount(), 1);
    assert.ok(Number(getState().next_run_at) > NOW + DAY);
  });

  test("keeps the cursor and retries later when Datadog fails", async () => {
    const { plugin, submitMetric, getState, errors } = createPlugin({
      months: { "2026/12": curve(reading("2026/12/26", "01:00", 1)) },
    });
    submitMetric.mock.mockImplementation(async () => {
      throw new Error("Datadog is down");
    });

    await plugin.run();

    assert.equal(errors.mock.callCount(), 1);
    assert.equal(getState()[`last_reading_at:${CUPS}`], undefined);
    assert.equal(getState().next_run_at, NOW + 3 * HOUR);
  });

  for (const message of ["Bad credentials", "Data not found exception"]) {
    test(`reports wrong credentials (${message}) without retrying every minute`, async () => {
      const { plugin, getState } = createPlugin({
        login: () => Response.json({ message }, { status: 500 }),
      });

      await assert.rejects(plugin.run(), /rejected DATADIS_USERNAME/);
      assert.equal(getState().next_run_at, NOW + 3 * HOUR);
    });
  }

  test("ignores supplies that have ended", async () => {
    const { plugin, getMonths } = createPlugin({
      supplies: [{ ...SUPPLY, validDateTo: "2026/12/01" }],
    });

    await assert.rejects(plugin.run(), /No active supply/);
    assert.deepEqual(getMonths(), []);
  });

  test("toTimestamp follows Spanish time and clock changes", () => {
    const iso = (date: string, hour: number) =>
      new Date(toTimestamp(date, hour)).toISOString();

    assert.equal(iso("2026/07/01", 1), "2026-06-30T22:00:00.000Z");
    // 25 hours, then 23 hours: the next day follows the last hour
    assert.equal(iso("2026/10/25", 25), "2026-10-25T22:00:00.000Z");
    assert.equal(iso("2026/10/26", 1), "2026-10-25T23:00:00.000Z");
    assert.equal(iso("2026/03/29", 23), "2026-03-29T21:00:00.000Z");
    assert.equal(iso("2026/03/30", 1), "2026-03-29T22:00:00.000Z");
  });
});
