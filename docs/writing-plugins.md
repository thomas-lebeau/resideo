# Writing plugins

This guide tells you how to write a plugin for the home monitor. It is for developers. You must know TypeScript and Node.js.

The guide uses the rules of the existing code. When the code does not obey a rule, the guide tells you. Do not copy these exceptions into new code.

## Contents

- [Terms](#terms)
- [How the application runs a plugin](#how-the-application-runs-a-plugin)
- [Create a plugin: step by step](#create-a-plugin-step-by-step)
- [Plugin class reference](#plugin-class-reference)
- [Configuration](#configuration)
- [Setup](#setup)
- [Store](#store)
- [State between cycles](#state-between-cycles)
- [Cursors and the commit() hook](#cursors-and-the-commit-hook)
- [Records and properties](#records-and-properties)
- [Errors and logs](#errors-and-logs)
- [Network requests](#network-requests)
- [Native modules](#native-modules)
- [Tests](#tests)
- [Checklist](#checklist)

## Terms

| Term | Meaning |
| --- | --- |
| Plugin | A class that extends `AbstractPlugin`. It collects data from one source, for example a device or an API. |
| Slug | The identifier of a plugin, in kebab-case. The application makes it from the class name: `PhilipsTV` gives `philips-tv`. |
| Cycle | One iteration of the main loop. A cycle starts every minute. |
| Record | One object that `run()` returns. The application sends each record to Datadog as one log. |
| Property | One key of a record, for example `temperature`. |
| Store | A small object that the application keeps on disk for each plugin. |
| Setup | A step that a person does one time at the terminal, for example a login or a pairing. |

## How the application runs a plugin

The entry point is `src/main.mts`. When the application starts, it does these steps:

1. It reads the command line and the environment files.
2. If you give a command such as `--help`, `--setup` or `--clear-store`, it does that command and stops.
3. It does a cycle immediately.
4. It does a cycle every minute after that.
5. On `SIGTERM` or `SIGINT`, it calls `stop()` on each plugin, sends the remaining data and stops.

In each cycle, the application does these steps for each selected plugin, in parallel:

1. It creates a **new instance** of the plugin class. The constructor reads the configuration.
2. It checks the interval. If the plugin must not run in this cycle, it stops here.
3. It calls `run()`.
4. If `run()` returns data, it gives the data to the Datadog integration and to the Aftershow integration.
5. It calls `commit()` on the same instance.

When all plugins are done, the application sends the queued data to Datadog and to Aftershow.

```mermaid
sequenceDiagram
    participant Main as main.mts
    participant Plugin
    participant DD as Datadog queue
    participant AS as Aftershow queue
    loop every minute
        Main->>Plugin: new Plugin()
        Main->>Plugin: run() (if count % interval == 0)
        Plugin-->>Main: record, array of records or undefined
        Main->>DD: send(slug, data)
        Main->>AS: send(slug, data)
        Main->>Plugin: commit()
        Main->>DD: flush()
        Main->>AS: flush()
    end
```

### Rules that come from the main loop

- **The instance does not live long.** The application creates a new instance in each cycle. Instance fields are lost at the end of the cycle. See [State between cycles](#state-between-cycles).
- **The constructor runs every minute.** It runs also when the interval skips the plugin. Keep the constructor fast. Do not send network requests in it.
- **The first run of a plugin with an interval is late.** The first cycle runs at the start, with the counter at 1. A plugin runs when `count % interval === 0`. Thus, a plugin with `interval = 10` runs first in the 10th cycle, 9 minutes after the start.
- **Runs do not overlap.** `AbstractPlugin` wraps `run()`. If the previous run of the same class did not end, the new call writes a warning and returns `undefined`. You do not have to protect `run()` yourself.
- **One plugin cannot stop the others.** The application catches each error. A failure in one plugin does not stop the other plugins.
- **`stop()` runs on a new instance.** On shutdown, the application creates new instances to call `stop()`. The instance that ran `run()` is not available. So `stop()` must release resources that you keep at module level or in a singleton.

## Create a plugin: step by step

This example adds a plugin for an air purifier. The device has an HTTP API at `http://<host>/api/status`. The API returns this JSON:

```json
{ "name": "Bedroom", "fan": "on", "fan_speed": 40, "temperature": 21.5, "humidity": 45, "filter_life": 80 }
```

### 1. Create the file

Create `src/plugins/acme-air-purifier.mts`. The file name is the slug of the class.

```ts
import { AbstractPlugin, HTTP_TIMEOUT } from "../shared/index.mts";

// Required environment variables. The plugin is skipped when one is missing.
const CONFIG = ["ACME_AIR_HOST", "ACME_AIR_TOKEN"] as const;

type AirPurifier = {
  type: "air-purifier";
  name: string;
  state: 0 | 1; // 1 = fan on
  fan_speed: number; // %
  temperature: number; // °C
  humidity: number; // %
  filter_life?: number; // %, only when the device reports it
};

type StatusResponse = {
  name: string;
  fan: "on" | "off";
  fan_speed: number;
  temperature: number;
  humidity: number;
  filter_life?: number;
};

export class AcmeAirPurifier extends AbstractPlugin<
  AirPurifier,
  typeof CONFIG
> {
  static readonly description = "Acme air purifier";

  constructor() {
    super(CONFIG);
  }

  async run(): Promise<AirPurifier> {
    const status = await this.getStatus();

    return {
      type: "air-purifier",
      name: status.name,
      state: status.fan === "on" ? 1 : 0,
      fan_speed: status.fan_speed,
      temperature: status.temperature,
      humidity: status.humidity,
      ...(status.filter_life !== undefined && {
        filter_life: status.filter_life,
      }),
    } satisfies AirPurifier;
  }

  private async getStatus(): Promise<StatusResponse> {
    const response = await fetch(
      `http://${this.config.ACME_AIR_HOST}/api/status`,
      {
        headers: { Authorization: `Bearer ${this.config.ACME_AIR_TOKEN}` },
        signal: AbortSignal.timeout(HTTP_TIMEOUT),
      }
    );

    if (!response.ok) {
      throw new Error(`HTTP error! status: ${response.status}`);
    }

    return (await response.json()) as StatusResponse;
  }
}
```

### 2. Register the plugin

Add the class to the `plugins` array in `src/plugins/index.mts`. Keep the array in alphabetical order.

```ts
import { AcmeAirPurifier } from "./acme-air-purifier.mts";

export const plugins: PluginConstructor[] = [
  AcmeAirPurifier,
  BalayDishwasher as unknown as PluginConstructor, // yeah, I know!
  // ...
];
```

### 3. Add the configuration

Add the variables to your `.env` file. Add them also to `.env.example`, with placeholder values:

```sh
# Acme air purifier
ACME_AIR_HOST=xxx.xxx.xxx.xxx
ACME_AIR_TOKEN=xxx
```

### 4. Run the plugin

Run only your plugin, and do not send data to Datadog:

```sh
npm run dev -- --plugin acme-air-purifier --dry-run
```

To see the records, set `LOG_LEVEL=7` in `.env`. In dry-run mode, the Datadog integration writes the batch at the debug level.

### 5. Write a test

Create `src/plugins/acme-air-purifier.test.mts`. See [Tests](#tests).

### 6. Write the documentation

- Add the plugin to [plugins.md](plugins.md): its variables, its setup and its properties.
- If you want metrics or dashboards, see [integrations.md](integrations.md#add-metrics-for-a-new-plugin).

## Plugin class reference

### Generic parameters

```ts
abstract class AbstractPlugin<T, U, V>
```

| Parameter | Meaning | Default |
| --- | --- | --- |
| `T` | The type of the records that `run()` returns. It must be assignable to `Thermometer`, `Thermostat`, `Light` or `Other`. | `Other` |
| `U` | The list of required environment variables. Use `typeof CONFIG`. | `string[]` |
| `V` | The shape of the store. Values must be `string`, `number` or `boolean`. | `Record<string, string \| number \| boolean>` |

### Static members

| Member | Required | Meaning |
| --- | --- | --- |
| `description` | Yes | A short text. `--list-plugins` shows it. |
| `interval` | No | The number of minutes between two runs. The default is `1`. `FastSpeedTest` uses `10`. |
| `slug` | Inherited | The kebab-case name of the class. Do not override it. |
| `logger` | Inherited | A logger named after the slug. |

### Instance members

| Member | Meaning |
| --- | --- |
| `this.config` | The required environment variables, as strings. See [Configuration](#configuration). |
| `this.store` | The persistent store of the plugin. See [Store](#store). |
| `this.logger` | The logger of the plugin. See [Errors and logs](#errors-and-logs). |
| `this.isDryRun` | `true` when the application runs with `--dry-run`. |

### Methods

| Method | Required | When the application calls it |
| --- | --- | --- |
| `run()` | Yes | In each cycle, if the interval allows it. It returns a record, an array of records or `undefined`. |
| `setup()` | No | Only with `--setup`. See [Setup](#setup). |
| `stop()` | No | On `SIGTERM` or `SIGINT`, on a new instance. |
| `commit()` | No | After `run()` returned data, and after the Aftershow integration put the data in its queue. See [Cursors and the commit() hook](#cursors-and-the-commit-hook). |
| `clearStore()` | Inherited | With `--clear-store`. It removes the store of the plugin. |

Use the `override` keyword when you override `setup()`, `stop()` or `commit()`. The newer plugins do this.

### Names

| Item | Rule | Example |
| --- | --- | --- |
| Class | PascalCase. The name must be unique in the project. | `AcmeAirPurifier` |
| Slug | Made from the class name by `toKebabCase()`. | `acme-air-purifier` |
| File | The slug, with the `.mts` extension. | `acme-air-purifier.mts` |
| Test file | The slug, with the `.test.mts` extension. | `acme-air-purifier.test.mts` |

`toKebabCase()` puts a hyphen before an uppercase letter that follows a lowercase letter or a digit. It also splits a group of uppercase letters before a word. Some results:

| Class | Slug |
| --- | --- |
| `FastSpeedTest` | `fast-speed-test` |
| `PhilipsTV` | `philips-tv` |
| `DHT22` | `dht22` |
| `Thermobeacon` | `thermobeacon` |

> **Warning:** Do not rename a plugin class after a release. The slug changes, so the `plugin` tag and the Datadog metrics change. The store key also changes, so the plugin loses its tokens and cursors.

The class name must be unique because the bundler (esbuild) can rename a class when two modules declare the same top-level name. A renamed class gets a different slug and store key.

### Imports

A plugin can import only from `src/shared/` and from packages. The lint rule `no-restricted-imports` blocks imports from other project folders, for example `src/utils/`.

- `src/shared/index.mts` exports `AbstractPlugin`, the record types, `agent` and `HTTP_TIMEOUT`.
- Import other shared modules by path, for example `../shared/lazyImport.mts` or `../shared/android-tv-remote.mts`.
- Use `import type` for types. The lint rule `consistent-type-imports` requires it.

## Configuration

A plugin gets its configuration from environment variables.

### Required variables

Declare the required variables in a constant array. Give the array to `super()`:

```ts
const CONFIG = ["ACME_AIR_HOST", "ACME_AIR_TOKEN"] as const;

export class AcmeAirPurifier extends AbstractPlugin<AirPurifier, typeof CONFIG> {
  constructor() {
    super(CONFIG);
  }
}
```

The constructor of `AbstractPlugin` does these steps:

1. It reads each variable from `process.env`.
2. If a variable is not set or is empty, it throws `MissingConfigError`.
3. It copies each value into `this.config`. The type of `this.config` is `Record<"ACME_AIR_HOST" | "ACME_AIR_TOKEN", string>`.

When the constructor throws `MissingConfigError`, the application writes the error one time. Then it skips the plugin until the process stops. The other plugins continue to run.

### Name the variables

- Use UPPER_SNAKE_CASE.
- Start each name with a prefix that identifies the plugin, for example `PLEX_` or `HUAWEI_ROUTER_`. For a new plugin, use the slug in upper case: `ACME_AIR_PURIFIER_HOST`, or a short and clear form of it.
- Use the same suffixes as the other plugins: `_HOST`, `_USERNAME`, `_PASSWORD`, `_TOKEN`, `_CLIENT_ID`.
- Do not use the prefixes of other plugins or the global variables (`DD_`, `AFTERSHOW_`, `ENV`, `LOG_LEVEL`).

### Parse and validate the values

All values are strings. Parse them in the constructor, after `super()`. Throw an error with a clear message when a value is not valid.

```ts
constructor() {
  super(CONFIG);

  try {
    this.devices = JSON.parse(this.config.ACME_DEVICES);
  } catch (error) {
    throw new Error("ACME_DEVICES must be a JSON object", { cause: error });
  }
}
```

An error that is not a `MissingConfigError` does not disable the plugin. The application writes it in each cycle, until the user corrects the value.

Some plugins use a JSON object to map an address to a name:

| Variable | Format |
| --- | --- |
| `THERMOBEACON_DEVICES` | `{"8e:bb:00:00:05:77":"Living Room"}` (MAC address to name) |
| `DHT22_SENSORS` | `{"4":"Server Room"}` (GPIO pin to name) |
| `HUAWEI_ROUTER_DEVICE_NAMES` | `{"AA:BB:CC:DD:EE:FF":"homepod-kitchen"}` (MAC address to name) |

If keys are MAC addresses, normalize them before you compare them. `HuaweiRouter` removes the separators and changes the letters to upper case. `Thermobeacon` compares them as they are, so the user must write them in lower case.

### Host values

Tell the user if a host value includes the protocol and the port. The existing plugins add the protocol themselves:

| Variable | The user writes | The plugin uses |
| --- | --- | --- |
| `HUE_HOST` | `192.168.1.100` | `https://<host>/clip/v2` |
| `PLEX_HOST` | `plex.local:32400` | `https://<host>` |
| `TRANSMISSION_HOST` | `192.168.1.100:9091` | `http://<host>/transmission/rpc` |
| `PHILIPS_TV_HOST` | `192.168.1.101` | `https://<host>:1926/6` |

### Optional variables

`CONFIG` contains only required variables. For an optional variable, read `process.env` directly in the constructor. The plugin must work when the variable is not set.

```ts
const configuredNames = process.env.HUAWEI_ROUTER_DEVICE_NAMES;
```

### Where the values come from

- The application loads the files that you give with `--env`. The default is `.env` in the current directory.
- Values from the files override the values of the shell.
- The systemd service gives the variables with `EnvironmentFile=`.

See [usage.md](usage.md#configuration) for more information.

### Secrets

- Do not write a secret to the logs.
- Do not put a secret in a URL. Send it in a header or in the request body.
- Do not put a secret in a record.

## Setup

`setup()` is an optional method. It does a step that needs a person, for example a login or a pairing.

### When the application calls setup()

The application calls `setup()` only when you start it with `--setup`:

```sh
raspberry-home-monitor --setup --plugin acme-cloud
```

- The service never calls `setup()`.
- The application calls `setup()` on a new instance. The required variables must be set, or the plugin is skipped.
- The application does not need `DD_API_KEY` for `--setup`.
- After `setup()`, the application stops. It does not start the cycles.

> **Note:** Always use `--setup` with `--plugin`. Without `--plugin`, the application calls `setup()` on all plugins **in parallel**. Two interactive setups can then ask questions at the same time.

### When to use setup()

Use `setup()` only when a person must do an action. Use this table:

| The plugin needs... | Use | Example |
| --- | --- | --- |
| A static secret: API key, token, password | A required environment variable | `PLEX_TOKEN`, `HUE_USERNAME`, `TRANSMISSION_PASSWORD` |
| A token that the plugin can get without a person (OAuth client credentials) | Get the token in `run()`. Keep it in the store until it expires. | `resideo` |
| A session that is valid for one run (cookie, session ID) | An instance field. Log in again in each run. | `huawei-router`, `transmission` |
| The approval of a person (OAuth device flow, browser login) | `setup()`. Keep the tokens in the store. | `balay-dishwasher` |
| A pairing with a code that the device shows | `setup()`. Keep the credentials in the store. | `philips-tv` (for `current_app`) |
| A value that you get one time and that does not change | A script that prints the value. The user puts it in `.env`. | `scripts/pair-philips-tv.mjs` |

### Write setup()

Obey these rules:

1. Use `this.logger.prompt()` to show instructions. It always prints, and it never sends to Datadog. Do not use `console`: the lint rule `no-console` blocks it in `src/`.
2. To read an answer, use `node:readline/promises`. Close the interface in a `finally` block.
3. Write the result to the store with `this.store.set()`.
4. Show a message when the setup is complete.
5. Close all connections and timers before you return. An open handle keeps the process alive.
6. Throw an error when the setup fails. The application writes the error to the terminal.

This example shows a pairing that asks for a code (simplified from `philips-tv`):

```ts
import { createInterface } from "node:readline/promises";

override async setup(): Promise<void> {
  const rl = createInterface({ input: process.stdin, output: process.stdout });

  try {
    this.logger.prompt(`Starting pairing with ${this.config.ACME_HOST}...`);

    const credentials = await pair(this.config.ACME_HOST, async () => {
      this.logger.prompt("Enter the code shown on the device:");
      return rl.question("Code: ");
    });

    this.store.set({ cert: credentials.cert, key: credentials.key });
    this.logger.prompt("Pairing complete.");
  } finally {
    rl.close();
  }
}
```

This example shows an OAuth 2.0 device flow (simplified from `balay-dishwasher`):

```ts
override async setup(): Promise<void> {
  const device = await this.requestDeviceCode();

  this.logger.prompt(`1. Open: ${device.verification_uri}`);
  this.logger.prompt(`2. Enter the code: ${device.user_code}`);
  this.logger.prompt("Waiting for authorization...");

  // Poll the token endpoint every `device.interval` seconds,
  // until the person approves or `device.expires_in` seconds pass.
  const token = await this.pollForToken(device);

  this.store.set({
    access_token: token.access_token,
    refresh_token: token.refresh_token,
    expires_at: Date.now() + token.expires_in * 1000,
  });

  this.logger.prompt("Authentication successful");
}
```

### Use the result in run()

`run()` reads the store. Decide what to do when the store is empty:

- **The setup is required.** Throw an error that tells the user the command to run. The application sends this error to Datadog.

  ```ts
  const token = this.store.get();

  if (!token) {
    throw new Error(
      "Not authenticated: run `raspberry-home-monitor --setup --plugin acme-cloud`"
    );
  }
  ```

- **The setup is optional.** Do not report the data that needs it, and continue. Write a debug message, so that the logs do not get a warning every minute. `philips-tv` does this for `current_app`.

When a refresh of the token fails, clear the store and throw the same error. The user must then do the setup again. `balay-dishwasher` does this.

## Store

The store keeps data between two runs and between two starts of the process.

### Where the store is

The store is one JSON file, managed by the [`conf`](https://github.com/sindresorhus/conf) package. On Linux, the file is `~/.config/raspberry-home-monitor-nodejs/config.json`. The path depends on the user that runs the process.

All plugins and the Aftershow integration use the same file. Each one uses a different key:

| Key | Owner |
| --- | --- |
| The class name of the plugin, for example `BalayDishwasher` | The plugin |
| `Aftershow` | The Aftershow integration |

### API

`this.store` has three synchronous methods:

| Method | What it does |
| --- | --- |
| `get()` | Returns the object of the plugin, or `undefined`. |
| `set(value)` | Replaces the object of the plugin and writes the file. |
| `clear()` | Removes the object of the plugin. |

`set()` replaces the full object. To change one value, merge it with the current object:

```ts
this.store.set({ ...this.store.get(), last_seen_id: id });
```

`set()` writes the file each time. Do not call it in a loop.

### Types

Declare the shape of the store with the third generic parameter:

```ts
type Token = {
  access_token: string;
  refresh_token: string;
  expires_at: number; // epoch ms
};

export class AcmeCloud extends AbstractPlugin<AcmeData, typeof CONFIG, Token> {}
```

Obey these rules:

- Values must be `string`, `number` or `boolean`. The object must be flat.
- To keep a list or an object, convert it to a JSON string. The Aftershow integration keeps its queue in `pendingEvents` like this.
- Check the values that you read. The file can come from an old version, or a person can edit it. `resideo` checks the type of each value before it uses the token.

> **Note:** When you give the third parameter, TypeScript can refuse the class in the `plugins` array. `BalayDishwasher` uses `as unknown as PluginConstructor` in `src/plugins/index.mts` for this reason. `resideo`, `philips-tv` and `plex-media-server` do not give the parameter, and they check the values at run time.

### What to keep in the store

| Keep | Do not keep |
| --- | --- |
| Access tokens and refresh tokens | Values that the user gives in `.env` |
| The expiry time of a token, in epoch milliseconds | Measurements. Send them in a record. |
| Pairing credentials, for example a client certificate | Large data |
| Cursors, for example the time of the last event that you sent | Data that is valid for one run only |

### Token expiry

Keep the expiry time with the token. Get a new token a short time before it expires. `resideo` uses a margin of 60 seconds:

```ts
const token = this.store.get();

if (
  typeof token?.access_token === "string" &&
  typeof token?.expires_at === "number" &&
  token.expires_at - 60_000 > Date.now()
) {
  return token.access_token;
}
```

When the API refuses a token (HTTP 401), clear the store. The next run then gets a new token.

### Clear the store

The user can remove the store of a plugin:

```sh
raspberry-home-monitor --clear-store --plugin balay-dishwasher
```

Without `--plugin`, the command clears the store of all plugins. It does not clear the queue of the Aftershow integration.

## State between cycles

The application creates a new instance in each cycle. Use one of these methods to keep data between cycles:

| Method | Lifetime | Use it for | Example |
| --- | --- | --- | --- |
| Instance field | One cycle | Data for one run: a session cookie, a cache for one run | `huawei-router` (`sessionCookie`) |
| Module-level variable | Until the process stops | A cache that does not depend on the instance | `philips-tv` (`appLabelsCache`) |
| Singleton | Until the process stops | A connection that stays open, a state that events change | `balay-dishwasher`, `home-monitor` |
| Store | Across restarts | Tokens, credentials, cursors | `resideo`, `plex-media-server` |

### Singleton

A singleton plugin returns the same instance from its constructor. `home-monitor` uses this pattern to keep its start time:

```ts
// A singleton: the constructor returns the first instance
let instance: HomeMonitor | undefined;

export class HomeMonitor extends AbstractPlugin<HomeMonitorData> {
  private start = Date.now();

  constructor() {
    if (instance) {
      return instance;
    }

    super([]);

    // eslint-disable-next-line @typescript-eslint/no-this-alias
    instance = this;
  }
}
```

Know these effects before you use a singleton:

- The constructor of `AbstractPlugin` runs one time. The plugin reads its configuration one time only.
- `stop()` runs on the singleton, so it can close the connection.
- Tests share the same instance. Each test must reset the fields that it changes.

`balay-dishwasher` keeps a server-sent events stream open with this pattern. The stream changes the state of the instance between cycles. `run()` only converts the state into a record. A timer reconnects the stream when no event comes for 2 minutes.

## Cursors and the commit() hook

Some sources give a list of events, for example a playback history. Use a cursor to send each event one time only. Keep the cursor in the store.

Do not write the cursor to the store in `run()`. If the application cannot queue the records, the events are lost. Use the `commit()` hook:

1. In `run()`, calculate the new cursor. Keep it in an instance field.
2. In `commit()`, write the cursor to the store.

The application calls `commit()` on the same instance, after these steps:

- `run()` returned data that is not `undefined`. An empty array counts as data.
- The Datadog integration put the data in its queue (in memory).
- The Aftershow integration put the data in its queue, and wrote this queue to the store.

If the Aftershow integration throws an error, the application does not call `commit()`. The cursor does not move, and the next run reads the same events again.

> **Note:** The Datadog queue is in memory only. If the process stops before the data goes to Datadog, the data is lost, but the cursor moved.

This example comes from `plex-media-server`:

```ts
private pendingHistoryCursor: Cursor | null = null;

async run() {
  // Reset the cursor of a previous run
  this.pendingHistoryCursor = null;

  // ...read the events after the stored cursor...

  if (!this.isDryRun) {
    this.pendingHistoryCursor = { lastHistoryViewedAt, lastHistoryKeys };
  }

  return records;
}

override commit(): void {
  const cursor = this.pendingHistoryCursor;
  this.pendingHistoryCursor = null;

  if (!cursor || this.isDryRun) {
    return;
  }

  try {
    this.store.set(cursor);
  } catch (error) {
    this.logger.warn(`Could not persist the cursor: ${String(error)}`);
  }
}
```

Obey these rules:

- `commit()` is synchronous. It must not throw.
- `commit()` must accept an empty cursor.
- In dry-run mode, do not move the cursor. The next real run must send the events.
- Give each event a stable identifier. Then a receiver can remove duplicates when the same event comes again.

## Records and properties

### What run() returns

| `run()` returns | The application sends |
| --- | --- |
| An object | One log |
| An array | One log for each item. It ignores `undefined` items. |
| `undefined` | Nothing. It does not call `commit()`. |

Return `undefined` when there is nothing to report. Throw an error when the plugin cannot collect the data. See [Errors and logs](#errors-and-logs).

### Shared record types

`src/shared/AbstractPlugin.mts` defines four record types. Use a shared type when your device is of the same kind. Then the existing metrics and dashboards show your data.

| Type | `type` value | Properties |
| --- | --- | --- |
| `Thermometer` | `thermometer` | `name`, `temperature?` (°C), `humidity?` (%), `battery_level?` (%) |
| `Thermostat` | `thermostat` | `name`, `state` (0/1), `operation_mode` (0/1), `target` (°C) |
| `Light` | `light` | `name`, `state` (0/1), `brightness?` (%), `color_temperature?` (mirek) |
| `Other` | Any string | `name`, `state?` (0/1), `mode?` (0/1), and other properties |

`resideo`, `dht22` and `thermobeacon` all return `thermometer` records. A record can have more properties than its type: `thermobeacon` adds `mac_address` and `rssi`.

For a new kind of device, define a local type. It must be assignable to `Other`. Use a `type` alias, not an `interface`: an interface is not assignable to the index signature of `Other`. Use `satisfies` on the returned object, so that TypeScript checks each property.

### The type property

`type` tells what kind of record it is. Datadog metrics use it in their filters.

- Use a lowercase string in kebab-case: `air-purifier`, `movie-library`.
- Use a different `type` for each kind of record in a plugin. `plex-media-server` returns `movie-library`, `show-library`, `plex-session` and `plex-history` records.
- Do not change a `type` after a release. The Terraform filters use it.

Some existing types use snake_case: `wan_connection`, `lan_device`, `philips_tv` and `light_group`. Do not rename them, because the metrics use them. Do not copy this style.

### The name property

`name` identifies the device or the item. Each Datadog metric gets a `name` tag from it.

- Use a human-readable name: `Living Room`, `Bedroom (indoor)`.
- Get the name from the device or from the configuration of the user. `thermobeacon` gets it from `THERMOBEACON_DEVICES`. `balay-dishwasher` gets it from the Home Connect API.
- When there is only one item, use a fixed name: `Internet`, `Transmission`, `Philips TV`.
- Make the name unique in a plugin for each `type`.
- Keep the name stable. When the name changes, Datadog starts a new series.

### Name the properties

- Use snake_case: `battery_level`, `door_state`, `bytes_received`.
- Use the names of the shared types when the meaning is the same: `temperature`, `humidity`, `battery_level`, `brightness`, `state`.
- Use a noun. Put the qualifier first: `target_temperature`, `optical_rx_power_dbm`.
- Use base units, with no unit in the name. Add a unit suffix only when you must use a different unit. See the next table.
- Do not use a reserved name. See [Reserved names](#reserved-names).

`plex-media-server` uses camelCase (`plexVersion`, `episodeCount`, `viewOffsetMs`). The Terraform metrics and the Aftershow integration use these names, so do not rename them. Do not copy this style.

### Values and units

Use these conventions for common kinds of values:

| Kind of value | Name | JS type | Unit or values | Examples |
| --- | --- | --- | --- | --- |
| Main on/off state | `state` | `0 \| 1` | 0 = off, 1 = on | `light`, `thermostat`, `dishwasher`, `wan_connection` |
| Other on/off flag | `<thing>_state` or `<thing>_mode` | `0 \| 1` | Write the meaning of 1 in a comment and in the docs | `door_state` (1 = open), `operation_mode` (1 = heating) |
| Temperature | `temperature`, `<qualifier>_temperature` | `number` | °C | `thermometer` |
| Relative humidity | `humidity` | `number` | % (0 to 100) | `thermometer` |
| Battery level | `battery_level` | `number` | % (0 to 100) | `thermometer`, `button` |
| Other percentage | `<thing>` or `<thing>_level` | `number` | % (0 to 100), not 0 to 1 | `brightness`, `fan_speed` |
| Signal strength | `rssi` | `number` | dBm | `thermobeacon` |
| Other power level | `<thing>_dbm` | `number` | dBm | `optical_rx_power_dbm` |
| Duration | `<thing>` | `number` | Seconds | `uptime`, `total_seconds_active` |
| Duration in another unit | `<thing>_ms` | `number` | Milliseconds | Use seconds when you can |
| Data size | `<thing>` or `bytes_<direction>` | `number` | Bytes | `bytes_received`, `total_downloaded` |
| Data rate | `<thing>_speed` | `number` | Bytes per second | `download_speed`, `upload_speed` |
| Count | `<thing>_count` | `number` (integer) | Items | `torrent_count`, `active_torrent_count` |
| Counter since a reset | `total_<thing>` | `number` | The unit of the thing | `total_uploaded`, `total_files_added` |
| Enumeration | `<thing>` or `<thing>_type` | `string` | Lowercase values, in snake_case or kebab-case | `pon_status` (`operational`), `active_program` (`eco50`) |
| Date and time | `<event>_at` | `string` | ISO 8601, UTC | Use `timestamp` only to set the date of the log |
| Identifier | `<thing>_id` | `string` | | |
| List | Plural noun | Array | | `dns_servers` |

Known exceptions in the code:

- `speedtest.speed` is in **bits** per second, with no suffix.
- `philips_tv.muted` and `dishwasher.half_load` are booleans, not 0/1.
- `huawei-router` sends `ipv4_enabled` and `ipv6_enabled` as the strings `"1"` and `"0"`.
- The Plex `playback.progress` property is a ratio from 0 to 1.

### Why flags are numbers

Datadog makes metrics from the logs with log-based metrics. A distribution metric can measure only a numeric attribute. `true` and `false` are not numbers. So send `1` and `0`.

### Optional properties

When a value is not available, do not send the property. Do not send `null`, `undefined` or an empty string.

The TypeScript option `exactOptionalPropertyTypes` is on, so you cannot assign `undefined` to an optional property. Use a conditional spread:

```ts
return {
  type: "thermometer",
  name,
  temperature,
  ...(humidity !== undefined && { humidity }),
};
```

Some metrics use the filter `@<property>:*`. The filter selects only the logs that have the property. If you send `0` instead of nothing, you send a false measurement.

### Generic metrics

The metrics `temperature`, `humidity`, `battery_level` and `rssi` select logs by property name only, for any `type`. So:

- Use these names for these measurements, in these units. Then the existing metrics show your data, with no change in Terraform.
- Do not use these names for other values.

### Nested objects and lists

Datadog shows a nested object as dotted attributes, for example `@stream.bandwidthKbps`. A list cannot become a metric.

- Prefer flat records.
- Use nested objects only when a receiver needs that structure. The `plex-history` records are nested because the Aftershow integration forwards them.

### Cardinality

Each value of a tag makes a new series in Datadog. Strings that become tags must have few values.

- Good tag values: a state, a mode, a room name.
- Bad tag values: a random identifier, a full URL, a time.

`plex.sessions.*` and `plex.watches` do not use the `name` tag, because each episode has a different name.

### Reserved names

The Datadog integration adds attributes to each log. It adds them **after** the record, so they replace properties with the same name:

| Attribute | Value |
| --- | --- |
| `ddsource` | `NodeJS` |
| `ddtags` | `version:<version>,env:<ENV>,plugin:<slug>` |
| `host` | The host name of the machine |
| `service` | `raspberry-home-monitor` |
| `node_version` | The Node.js version |
| `git` | The commit and the repository URL |
| `logger` | `{ name: <slug> }` |

Do not use these names.

Datadog also gives a special meaning to some attributes. Use them only for that meaning:

| Name | Effect in Datadog |
| --- | --- |
| `timestamp` | The date of the log. The integration uses your value, or the current time. Give it in epoch milliseconds. |
| `message`, `msg` | The message of the log. |
| `status`, `level`, `severity` | The status of the log. A log with `status: "error"` counts in the `error.rate` metric. |
| `date` | Datadog can use it as the date of the log. |
| `error` | Datadog shows it as an error, with its stack trace. |

`philips-hue` sets `timestamp` on a `button` record. The log then has the time of the button press. `huawei-router` sends `status` on `lan_device` records. Do not copy this: use `device_status` or a similar name.

## Errors and logs

### Throw or return

| Situation | Do |
| --- | --- |
| The plugin cannot collect the data: network error, HTTP error, refused login | Throw an `Error`. The application writes it and sends it to Datadog with the `plugin` tag. |
| There is nothing to report | Return `undefined`. |
| One part of the data fails, and the other parts are valid | Catch the error. Write it at the debug or warn level. Return the valid parts. |
| A device is off or out of range | Return a record with `state: 0`, or do not return its record. |

Give the cause when you throw a new error:

```ts
throw new Error("Failed to read the status", { cause: error });
```

The Datadog integration sends up to 10 causes with their stack traces.

### Logger

Use `this.logger`. Its name is the slug, so its logs have the same `plugin` tag as the records.

| Method | Use it for | Console | Datadog |
| --- | --- | --- | --- |
| `debug(message, payload?)` | Details for a developer: a response, a skipped item | Only with `LOG_LEVEL=7` | No |
| `info(message)` | Normal operation | Yes (default level) | No |
| `warn(message, payload?)` | A problem that the plugin can recover from | Yes | Yes |
| `error(error)` | An `Error` object. Usually the application does this for you. | Yes | Yes, with the stack trace |
| `prompt(message)` | Text for a person at the terminal, for example in `setup()` | Always, with no prefix | No |

Obey these rules:

- Do not use `console`. The lint rule `no-console` blocks it.
- Do not write a warning in each cycle for a normal condition. It fills the logs.
- Remove the debug messages that you added to find a problem, before you commit.

## Network requests

### Timeout

Give a timeout to each request. Without a timeout, a device that does not answer blocks the run for up to 5 minutes, and the next runs are skipped.

```ts
import { HTTP_TIMEOUT } from "../shared/index.mts";

const response = await fetch(url, {
  signal: AbortSignal.timeout(HTTP_TIMEOUT), // 10 seconds
});
```

### Self-signed certificates

Devices on the local network often use a self-signed certificate. Use the shared `agent`. It does not verify the certificate:

```ts
import { agent, HTTP_TIMEOUT } from "../shared/index.mts";

const response = await fetch(url, {
  // @ts-expect-error: the fetch types do not include `dispatcher`
  dispatcher: agent,
  signal: AbortSignal.timeout(HTTP_TIMEOUT),
});
```

Use the `agent` only for devices on the local network. Do not use it for public APIs. `philips-hue`, `philips-tv` and `plex-media-server` use it. `resideo` and `balay-dishwasher` do not.

### Retries

- Retry a login one time only. `huawei-router` logs in again one time when the session expires. `transmission` sends the request again one time after an HTTP 409.
- Do not retry other failures in a loop. The next cycle tries again in one minute.

### Parallel requests

`Promise.all` makes the run faster. But when one request fails, the full run fails. Use `Promise.allSettled` for optional data. `huawei-router` uses it for the LAN devices, so a failure there does not stop the WAN record.

### Long connections

For a stream that stays open, for example server-sent events:

- Use a singleton, so that the connection lives between cycles.
- Do not give a timeout to the stream. Use a timer that reconnects when no event comes.
- Close the connection in `stop()`.

See `balay-dishwasher` for an example.

## Native modules

A native module contains compiled code, for example `@abandonware/noble` (Bluetooth) or `node-dht-sensor` (GPIO). The bundler cannot include it. The release archive contains `node_modules` next to the binary.

To add a native module, do these steps:

1. Add the package to `dependencies` in `package.json`.
2. Add the package to `external` in `scripts/build.mjs`. Add also its native dependencies and the packages that it loads at run time.
3. Import only the types at the top of the plugin. Load the module with `lazyImport()`:

   ```ts
   import type * as Sensor from "node-dht-sensor";
   import { lazyImport } from "../shared/lazyImport.mts";

   const loadSensor = lazyImport(() => import("node-dht-sensor"));

   // In run():
   const sensor = await loadSensor();
   ```

   If the module is missing or is built for another platform, only this plugin fails. With a static import, the full process fails at start.

4. Let tests give a fake module. `thermobeacon` takes the loader as a constructor parameter. `dht22` takes the sensor as a method parameter.
5. Add a `require()` of the module to `scripts/smoke-test.sh`. CI then checks that the module loads on x64, armv7 and arm64.
6. If the module needs system libraries to compile, add them to the `apt-get install` list of the ARM job in `.github/workflows/build.yml`.

`lazyImport()` keeps the promise, also when it fails. The plugin does not try to load the module again until the process restarts.

## Tests

The tests use the Node.js test runner (`node:test`) and `node:assert/strict`. Put the test file next to the plugin.

Run all tests:

```sh
npm test
```

This command sets `DD_API_KEY=test` and loads `src/utils/Datadog.mts` first. See [AGENTS.md](../AGENTS.md#logger--datadog-circular-import) for the reason.

### Example

This test is for the example plugin of this guide:

```ts
import { afterEach, mock, test } from "node:test";
import assert from "node:assert/strict";

// The constructor reads the environment: set it before the import
process.env.ACME_AIR_HOST = "192.168.1.50";
process.env.ACME_AIR_TOKEN = "token";

const { AcmeAirPurifier } = await import("./acme-air-purifier.mts");

afterEach(() => mock.restoreAll());

test("reports the status of the purifier", async () => {
  const fetchMock = mock.method(globalThis, "fetch", async () =>
    Response.json({
      name: "Bedroom",
      fan: "on",
      fan_speed: 40,
      temperature: 21.5,
      humidity: 45,
    })
  );

  assert.deepEqual(await new AcmeAirPurifier().run(), {
    type: "air-purifier",
    name: "Bedroom",
    state: 1,
    fan_speed: 40,
    temperature: 21.5,
    humidity: 45,
  });
  assert.equal(fetchMock.mock.callCount(), 1);
});

test("throws on an HTTP error", async () => {
  mock.method(
    globalThis,
    "fetch",
    async () => new Response(null, { status: 401 })
  );

  await assert.rejects(new AcmeAirPurifier().run(), /status: 401/);
});
```

### Techniques

| Problem | Technique | Example |
| --- | --- | --- |
| The constructor reads the environment | Set `process.env` before a dynamic `import()` | All plugin tests |
| HTTP requests | `mock.method(globalThis, "fetch", ...)`. Route on `new URL(input).pathname`. | `huawei-router.test.mts`, `philips-hue.test.mts` |
| A sequence of responses | Keep the responses in an array and use `shift()` | `transmission.test.mts`, `resideo.test.mts` |
| The store | Replace `get`, `set` and `clear` of the instance store with `mock.method` | `resideo.test.mts`, `plex-media-server.test.mts` |
| Time | `mock.timers.enable({ apis: ["Date"], now })` or `mock.method(Date, "now", ...)` | `philips-hue.test.mts`, `resideo.test.mts` |
| Timers | `t.mock.timers.enable({ apis: ["setTimeout"] })`, then `t.mock.timers.tick(ms)` | `thermobeacon.test.mts`, `balay-dishwasher.test.mts` |
| Private methods | Cast the instance to a local `Internals` type | `huawei-router.test.mts`, `philips-tv.test.mts` |
| Native modules | Give a fake module to the constructor or to a method | `thermobeacon.test.mts`, `dht22.test.mts` |
| Dry-run mode | Change `args.values["dry-run"]` and restore it in `finally` | `plex-media-server.test.mts` |
| Warnings | `mock.method(plugin.logger, "warn", () => {})`, then read `mock.calls` | `resideo.test.mts` |

Always restore the mocks with `afterEach(() => mock.restoreAll())`.

## Checklist

Before you open a pull request, check these items:

- [ ] The plugin file is `src/plugins/<slug>.mts`. The class name is unique.
- [ ] The class has a static `description`.
- [ ] The class is in the `plugins` array of `src/plugins/index.mts`.
- [ ] The required variables are in `CONFIG`. The optional variables are read from `process.env`.
- [ ] The variables are in `.env.example`.
- [ ] Each HTTP request has a timeout.
- [ ] The records have a `type` in kebab-case and a stable `name`.
- [ ] The properties are in snake_case, use base units, and use `0`/`1` for flags.
- [ ] The records do not use reserved names.
- [ ] No secret goes to the logs, to a URL or to a record.
- [ ] The plugin has tests.
- [ ] `npm run lint`, `npm run typecheck` and `npm test` pass.
- [ ] The plugin is in [plugins.md](plugins.md), with its variables and its properties.
- [ ] If you want metrics, they are in `terraform/metrics.tf`. See [integrations.md](integrations.md#add-metrics-for-a-new-plugin).
