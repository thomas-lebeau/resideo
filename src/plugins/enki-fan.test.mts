import { afterEach, beforeEach, describe, mock, test } from "node:test";
import assert from "node:assert/strict";

process.env.ENKI_PASSWORD = "p&ss word";

const { EnkiFan } = await import("./enki-fan.mts");

const TOKEN = {
  access_token: "access-1",
  expires_in: 300,
  refresh_token: "refresh-1",
  refresh_expires_in: 1800,
};

const FAN = {
  title: { label: "Bedroom" },
  isEnabled: true,
  state: "AVAILABLE",
  metadata: { nodeId: "node-1", deviceId: "d1", deviceType: "ceiling_fans" },
};

type Reply = unknown | Response | ((body: URLSearchParams) => Response);

/** Routes by the end of the path. A plain value is sent as JSON. */
function mockEnki(overrides: Record<string, Reply> = {}) {
  const routes: Record<string, Reply> = {
    "/token": TOKEN,
    "/homes": { items: [{ id: "home-1" }] },
    "/homes/home-1": { sections: [{ items: [FAN] }] },
    "/node-1/check-fan-speed": { lastReportedValue: 3 },
    "/node-1/check-airflow-mode": { lastReportedValue: "BREEZE" },
    "/node-1/check-fan-rotation-direction": {
      lastReportedValue: "COUNTERCLOCKWISE",
    },
    "/node-1/check-light-state": {
      lastReportedValue: {
        power: "ON",
        brightness: 0.6,
        colorTemperature: "T4000K",
      },
    },
    ...overrides,
  };

  const fetchMock = mock.method(
    globalThis,
    "fetch",
    async (url: string, init: RequestInit) => {
      const { pathname } = new URL(url);
      const route = Object.keys(routes)
        .filter((path) => pathname.endsWith(path))
        .sort((a, b) => b.length - a.length)[0];
      const reply = route ? routes[route] : status(500);

      if (typeof reply === "function") return reply(init.body);
      return reply instanceof Response ? reply.clone() : Response.json(reply);
    }
  );

  const calls = () =>
    fetchMock.mock.calls.map(
      ({ arguments: [url, init] }) =>
        ({ url: String(url), init }) as {
          url: string;
          init: RequestInit & { headers: Record<string, string> };
        }
    );

  return {
    calls,
    grants: () =>
      calls()
        .filter(({ url }) => url.endsWith("/token"))
        .map(({ init }) => (init.body as URLSearchParams).get("grant_type")),
  };
}

function status(code: number) {
  return new Response(null, { status: code });
}

describe("EnkiFan", () => {
  let account = 0;

  beforeEach(() => {
    // Tokens are kept between instances: start each test logged out
    process.env.ENKI_EMAIL = `user${account++}@example.com`;
  });

  afterEach(() => {
    mock.timers.reset();
    mock.restoreAll();
  });

  test("run reports the fan and its light", async () => {
    const { calls } = mockEnki();

    assert.deepEqual(await new EnkiFan().run(), [
      {
        type: "fan",
        name: "Bedroom",
        state: 1,
        speed: 3,
        airflow_mode: "breeze",
        direction: "summer",
      },
      {
        type: "light",
        name: "Bedroom light",
        state: 1,
        brightness: 60,
        color_temperature: 250,
      },
    ]);

    const [login, ...requests] = calls();
    const body = login?.init.body as URLSearchParams;
    assert.equal(body.get("password"), "p&ss word");

    const speed = requests.find(({ url }) => url.endsWith("fan-speed"));
    assert.equal(speed?.init.headers.Authorization, "Bearer access-1");
    assert.equal(speed?.init.headers.homeId, "home-1");
    assert.ok(speed?.init.headers["X-Gateway-APIKey"]);
  });

  test("run reports a fan at speed 0 as off", async () => {
    mockEnki({ "/node-1/check-fan-speed": { lastReportedValue: 0 } });

    const [fan] = await new EnkiFan().run();

    assert.equal(fan?.state, 0);
  });

  test("run reports an unreachable fan as off, ignoring its last state", async () => {
    mockEnki({
      "/homes/home-1": { sections: [{ items: [{ ...FAN, isEnabled: false }] }] },
    });

    assert.deepEqual(await new EnkiFan().run(), [
      { type: "fan", name: "Bedroom", state: 0, speed: 0 },
      { type: "light", name: "Bedroom light", state: 0, brightness: 0 },
    ]);
  });

  test("run leaves out what the fan doesn't support or hasn't reported", async () => {
    mockEnki({
      "/node-1/check-airflow-mode": { lastReportedValue: null },
      "/node-1/check-fan-rotation-direction": status(404),
      "/node-1/check-light-state": status(404),
    });

    assert.deepEqual(await new EnkiFan().run(), [
      { type: "fan", name: "Bedroom", state: 1, speed: 3 },
    ]);
  });

  test("run ignores groups, other devices and duplicates", async () => {
    mockEnki({
      "/homes/home-1": {
        sections: [
          {
            items: [
              { title: { label: "Group" } },
              { ...FAN, metadata: { nodeId: "node-2", deviceType: "lights" } },
              FAN,
            ],
          },
          { items: [FAN] },
          {},
        ],
      },
    });

    assert.equal((await new EnkiFan().run()).length, 2);
  });

  test("run throws when the account has no fan", async () => {
    mockEnki({ "/homes": { items: [] } });

    await assert.rejects(new EnkiFan().run(), /No ceiling fan found/);
  });

  test("run throws when the state can't be read", async () => {
    mockEnki({ "/node-1/check-fan-speed": status(500) });

    await assert.rejects(new EnkiFan().run(), /airflow service: status 500/);
  });

  test("tokens are reused across instances, then refreshed", async () => {
    mock.timers.enable({ apis: ["Date"] });
    const { grants } = mockEnki();

    await new EnkiFan().run();
    await new EnkiFan().run();
    assert.deepEqual(grants(), ["password"]);

    mock.timers.tick(280_000);
    await new EnkiFan().run();
    assert.deepEqual(grants(), ["password", "refresh_token"]);

    mock.timers.tick(1_790_000);
    await new EnkiFan().run();
    assert.deepEqual(grants(), ["password", "refresh_token", "password"]);
  });

  test("a rejected refresh token falls back to the password", async () => {
    mock.timers.enable({ apis: ["Date"] });
    const { grants } = mockEnki({
      "/token": (body: URLSearchParams) =>
        body.get("grant_type") === "refresh_token"
          ? status(400)
          : Response.json(TOKEN),
    });

    await new EnkiFan().run();
    mock.timers.tick(280_000);
    await new EnkiFan().run();

    assert.deepEqual(grants(), ["password", "refresh_token", "password"]);
  });

  test("a rejected access token is renewed once", async () => {
    const { grants } = mockEnki({ "/homes": status(401) });

    await assert.rejects(new EnkiFan().run(), /home service: status 401/);
    assert.deepEqual(grants(), ["password", "refresh_token"]);
  });

  test("a wrong password is only sent once", async () => {
    const { grants } = mockEnki({ "/token": status(401) });

    await assert.rejects(new EnkiFan().run(), /Enki rejected the login/);
    await assert.rejects(new EnkiFan().run(), /Enki rejected the login/);
    assert.deepEqual(grants(), ["password"]);
  });

  test("an outage of the login service is retried on the next run", async () => {
    const { grants } = mockEnki({ "/token": status(503) });

    await assert.rejects(new EnkiFan().run(), /status 503/);
    await assert.rejects(new EnkiFan().run(), /status 503/);
    assert.deepEqual(grants(), ["password", "password"]);
  });
});
