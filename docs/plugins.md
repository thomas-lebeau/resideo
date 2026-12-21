# Plugins

This page describes each plugin: what it collects, its configuration, its setup and the properties of its records. At the end, the [property index](#property-index) lists all properties in alphabetical order.

To write a new plugin, see [writing-plugins.md](writing-plugins.md). For the Datadog metrics that use these properties, see [integrations.md](integrations.md#metrics).

## Contents

- [Summary](#summary)
- [How to read this page](#how-to-read-this-page)
- [balay-dishwasher](#balay-dishwasher)
- [dht22](#dht22)
- [fast-speed-test](#fast-speed-test)
- [home-monitor](#home-monitor)
- [huawei-router](#huawei-router)
- [philips-hue](#philips-hue)
- [philips-tv](#philips-tv)
- [plex-media-server](#plex-media-server)
- [resideo](#resideo)
- [thermobeacon](#thermobeacon)
- [transmission](#transmission)
- [Record type index](#record-type-index)
- [Property index](#property-index)

## Summary

| Slug | Source | Interval | Setup | Record types |
| --- | --- | --- | --- | --- |
| [`balay-dishwasher`](#balay-dishwasher) | Home Connect cloud API | 1 min | Required | `dishwasher` |
| [`dht22`](#dht22) | DHT22 sensor on a GPIO pin | 1 min | No | `thermometer` |
| [`fast-speed-test`](#fast-speed-test) | fast.com API | 10 min | No | `speedtest` |
| [`home-monitor`](#home-monitor) | The application itself | 1 min | No | `home-monitor` |
| [`huawei-router`](#huawei-router) | Huawei router web interface | 1 min | No | `wan_connection`, `lan_device` |
| [`philips-hue`](#philips-hue) | Hue bridge, CLIP API v2 | 1 min | No | `light`, `light_group`, `button` |
| [`philips-tv`](#philips-tv) | Philips Android TV: JointSpace API and Android TV Remote v2 | 1 min | Optional | `philips_tv` |
| [`plex-media-server`](#plex-media-server) | Plex Media Server API | 1 min | No | `movie-library`, `show-library`, `music-library`, `photo-library`, `plex-session`, `plex-history` |
| [`resideo`](#resideo) | Honeywell Home (Resideo) cloud API | 1 min | No | `thermostat`, `thermometer` |
| [`thermobeacon`](#thermobeacon) | ThermoBeacon WS08 sensors, Bluetooth Low Energy | 1 min | No | `thermometer` |
| [`transmission`](#transmission) | Transmission RPC API | 1 min | No | `transmission` |

Run `raspberry-home-monitor --list-plugins` to see the slugs and the descriptions.

## How to read this page

- **Environment variables.** A plugin runs only when all its required variables are set. See [usage.md](usage.md#configuration).
- **Setup.** Some plugins need a step at the terminal. Run it with `raspberry-home-monitor --setup --plugin <slug>`.
- **Store.** Some plugins keep data on disk. See [writing-plugins.md](writing-plugins.md#store).
- **Records.** Each record becomes one Datadog log. The tables list the properties of each record type.
- **Metrics.** The metric names in this page do not show the `raspberry_home_monitor.` prefix. See [integrations.md](integrations.md#metrics).

In the property tables:

- **Presence** tells when the property is in the record. "Always" means that the property is in each record of this type. A property that is not available is not sent. It is never `null`.
- **0/1** is a number: `0` means off or no, `1` means on or yes.
- The Datadog integration adds more attributes to each log, for example `host` and `service`. See [integrations.md](integrations.md#log-format).

---

## balay-dishwasher

Reports the state of a Balay dishwasher (or other Bosch-Siemens Home Connect dishwasher): the program, the door and the half-load option.

| | |
| --- | --- |
| Class | `BalayDishwasher` (`src/plugins/balay-dishwasher.mts`) |
| Description | Balay dishwasher via Home Connect API |
| Interval | 1 minute |

### Environment variables

| Variable | Required | Format | Description |
| --- | --- | --- | --- |
| `BALAY_CLIENT_ID` | Yes | String | The client ID of your application on the [Home Connect Developer Portal](https://developer.home-connect.com/). |

To get the client ID:

1. Register as a developer on the [Home Connect Developer Portal](https://developer.home-connect.com/).
2. Create an application. The device flow does not need a redirect URI.
3. Connect the dishwasher to the Home Connect app on your phone.
4. Put the client ID in `.env` as `BALAY_CLIENT_ID`.

### Setup

The setup is **required**. It does an OAuth 2.0 device flow.

```sh
raspberry-home-monitor --setup --plugin balay-dishwasher
```

1. The plugin shows a URL and a code.
2. Open the URL in a browser, enter the code and approve the access.
3. The plugin waits for the approval, then keeps the tokens in the store.

The plugin refreshes the access token when it expires. If the refresh fails, the plugin clears the store. Then you must do the setup again.

### Store

| Key | Type | Description |
| --- | --- | --- |
| `access_token` | string | The OAuth access token. |
| `refresh_token` | string | The OAuth refresh token. |
| `expires_at` | number | The expiry time of the access token, in epoch milliseconds. |
| `token_type` | string | The token type from the API, for example `Bearer`. |

### How it works

- The plugin is a singleton. Its state stays in memory between cycles.
- On the first run, it finds the first appliance of type `Dishwasher`, reads its status and opens the event stream of the appliance.
- The event stream updates the state between cycles. The next runs do not send HTTP requests: they convert the state into a record.
- When the stream reconnects, the plugin reads the status again, to correct events that it did not receive.
- When no event comes for 2 minutes, the plugin opens a new stream.
- When the appliance goes offline, the plugin reports it as not running.

### Record: `dishwasher`

One record in each run.

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `dishwasher` | Always | |
| `name` | string | | Always | The name of the appliance in Home Connect. |
| `state` | number | 0/1 | Always | `1` when a program runs (operation state `Run`). `0` for all other states, also `Pause` and `DelayedStart`. |
| `door_state` | number | 0/1 | Always | `1` when the door is open. `0` when it is closed or locked. |
| `half_load` | boolean | `true`, `false` | When `state` is `1` | The half-load option. `false` when the plugin did not receive this option. |
| `active_program` | string | See below | When `state` is `1` | The running program, in kebab-case. `n/a` when the program is not known. |

Values of `active_program`: `pre-rinse`, `auto1`, `auto2`, `auto3`, `eco50`, `quick45`, `intensiv70`, `normal65`, `glas40`, `glass-care`, `night-wash`, `quick65`, `normal45`, `intensiv45`, `auto-half-load`, `intensiv-power`, `magic-daily`, `super60`, `kurz60`, `express-sparkle65`, `machine-care`, `steam-fresh`, `maximum-cleaning`, `mixed-load`. Other programs from the API are converted in the same way: the plugin removes the `Dishcare.Dishwasher.Program.` prefix and converts the name to kebab-case.

Metrics: `dishwasher.state` (tags `active_program`, `half_load`), `dishwasher.door_state`.

---

## dht22

Reads the temperature and the humidity from DHT22 sensors connected to the GPIO pins of the Raspberry Pi.

| | |
| --- | --- |
| Class | `DHT22` (`src/plugins/dht22.mts`) |
| Description | DHT22 temperature and humidity sensor |
| Interval | 1 minute |

### Environment variables

| Variable | Required | Format | Description |
| --- | --- | --- | --- |
| `DHT22_SENSORS` | Yes | JSON object | Maps a GPIO pin number to a sensor name. Example: `{"4":"Server Room","17":"Living Room"}`. |

### Requirements

- The plugin uses the native module `node-dht-sensor`. The release archive contains it.
- The user that runs the process must have access to the GPIO pins.

### Record: `thermometer`

One record for each sensor that gives a valid reading. The plugin reads the sensors one after the other.

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `thermometer` | Always | |
| `name` | string | | Always | The name of the sensor in `DHT22_SENSORS`. |
| `temperature` | number | °C | Always | |
| `humidity` | number | % | Always | Relative humidity. |

When a sensor cannot be read, or gives a value that is not a number, the plugin writes a warning and does not return a record for this sensor. A reading of 0 °C is valid.

Metrics: `temperature`, `humidity`.

---

## fast-speed-test

Measures the download speed of the internet connection with the fast.com API.

| | |
| --- | --- |
| Class | `FastSpeedTest` (`src/plugins/fast-speed-test.mts`) |
| Description | Internet speed using Fast Speedtest API |
| Interval | 10 minutes. The first run is in the 10th cycle, 9 minutes after the start. |

### Environment variables

| Variable | Required | Format | Description |
| --- | --- | --- | --- |
| `FAST_SPEEDTEST_TOKEN` | Yes | String | A fast.com API token. |

### Record: `speedtest`

One record in each run.

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `speedtest` | Always | |
| `name` | string | `Internet` | Always | A fixed name. |
| `speed` | number | **Bits** per second | Always | The download speed. The plugin does not measure the upload speed or the latency. |

A failed test makes the run fail.

Metrics: `internet.speed`.

---

## home-monitor

Reports that the application runs. Use it to make a heartbeat monitor.

| | |
| --- | --- |
| Class | `HomeMonitor` (`src/plugins/home-monitor.mts`) |
| Description | Self-monitoring of the home monitor |
| Interval | 1 minute |

### Environment variables

None. This plugin always runs.

### Record: `home-monitor`

One record in each run.

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `home-monitor` | Always | |
| `name` | string | `Home Monitor` | Always | A fixed name. |
| `uptime` | number | Seconds (integer) | Always | The time since the plugin was created, at the first cycle. It goes back to 0 when the process restarts. |

Metrics: `home_monitor.uptime`.

---

## huawei-router

Reports the WAN connection of a Huawei router (for example a fibre ONT), the optical signal, and the devices on the local network.

| | |
| --- | --- |
| Class | `HuaweiRouter` (`src/plugins/huawei-router.mts`) |
| Description | Huawei router WAN, optical, and LAN monitor |
| Interval | 1 minute |

### Environment variables

| Variable | Required | Format | Description |
| --- | --- | --- | --- |
| `HUAWEI_ROUTER_HOST` | Yes | Host or IP address, with an optional port, without protocol | The address of the router, for example `192.168.1.1`. The plugin uses HTTP. |
| `HUAWEI_ROUTER_USERNAME` | Yes | String | The admin user name. |
| `HUAWEI_ROUTER_PASSWORD` | Yes | String | The admin password. |
| `HUAWEI_ROUTER_DEVICE_NAMES` | No | JSON object | Maps a MAC address to a name for the `lan_device` records. Example: `{"AA:BB:CC:DD:EE:FF":"homepod-kitchen"}`. The keys are not case-sensitive. They can use `:`, `-` or no separator. |

An invalid `HUAWEI_ROUTER_DEVICE_NAMES` value makes the plugin fail in each cycle, with a message that tells the problem.

### How it works

- The plugin logs in to the web interface in each run. It does not keep the session.
- If the session expires during the run, the plugin logs in again one time.
- A run sends 6 requests: the login token, the login, the WAN list, the optical diagnostics, the LAN devices and the DHCP leases.
- If the optical or LAN requests fail, the plugin writes a debug message and returns the other data.
- If the router has no WAN connection with the `INTERNET` service, the plugin returns nothing.

For the router API, see [ROUTER_API_ANALYSIS.md](ROUTER_API_ANALYSIS.md).

### Record: `wan_connection`

One record in each run: the WAN connection with the `INTERNET` service. If there are more than one, the plugin uses the first connected one.

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `wan_connection` | Always | |
| `name` | string | | Always | The name of the WAN connection in the router, for example `2_INTERNET_R_VID_10`. |
| `state` | number | 0/1 | Always | `1` when the connection is connected, has no error and has an IP address. |
| `ip_address` | string | IPv4 address | Always | `0.0.0.0` or empty when the connection is down. |
| `gateway` | string | IPv4 address | Always | Can be empty. |
| `dns_servers` | string[] | IP addresses | Always | Empty when there is no DNS server. |
| `uptime` | number | Seconds | Always | The time since the connection started. `0` when the router does not give it. |
| `bytes_received` | number | Bytes | Always | Received bytes since the interface started. `0` when the router does not give it. |
| `bytes_sent` | number | Bytes | Always | Sent bytes since the interface started. `0` when the router does not give it. |
| `optical_rx_power_dbm` | number | dBm | When the router gives it | The power of the received optical signal, for example `-20.09`. |
| `pon_mode` | string | `gpon`, `epon` | When the router gives it | The type of passive optical network. |
| `pon_status` | string | `initializing`, `standby`, `discovering`, `ranging`, `operational`, `recovering`, `emergency_stop`, `unknown` | GPON only, when the router gives it | The ONU state. The router codes O1 to O7 give these values in this order. |

Metrics: `wan.state`, `wan.uptime`, `wan.bytes_received` and `wan.bytes_sent`, all with the tag `ip_address`. `wan.optical_rx_power`, with the tags `pon_mode` and `pon_status`.

### Record: `lan_device`

One record for each online device in the router list. Then one record for each DHCP lease that matches no device in this list (online or offline) and that has a remaining time that is not 0.

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `lan_device` | Always | |
| `name` | string | | Always | The first value that is available: the name in `HUAWEI_ROUTER_DEVICE_NAMES`, the host name, the IP address, the MAC address, the domain. |
| `ip_address` | string | | When known | |
| `mac_address` | string | | When known | The MAC address as the router gives it. |
| `hostname` | string | | When known | From the device list or the DHCP lease. |
| `manufacturer` | string | | When found | The organization that owns the MAC prefix (IEEE OUI registry, `oui-data` package). Not available for random (locally administered) MAC addresses. |
| `status` | string | `Online` | Devices in the router list | The status from the router. Only online devices are reported. |
| `port` | string | For example `LAN1` | Devices in the router list | |
| `ip_type` | string | For example `IPv4` | Devices in the router list | |
| `dev_type` | string | For example `PC` | Devices in the router list | |
| `port_type` | string | For example `Ethernet` | Devices in the router list | |
| `device_type` | string | For example `Computer` | Devices in the router list | Not sent when the router gives `0`. |
| `user_device_alias` | string | | Devices in the router list | The alias that a user set in the router. |
| `user_specified_device_type` | string | | Devices in the router list | |
| `ipv4_enabled` | string | `"1"`, `"0"` | Devices in the router list | A string, not a number. |
| `ipv6_enabled` | string | `"1"`, `"0"` | Devices in the router list | A string, not a number. |
| `lease_time_remaining` | number or string | Seconds | When the DHCP lease or the device gives a remaining time that is not 0 | A number when the router gives digits. Otherwise the raw string. |
| `dhcp_address_source` | string | For example `DHCP` | When a DHCP lease matches | |
| `dhcp_interface_type` | string | For example `LAN` | When a DHCP lease matches | |
| `dhcp_device_type` | string | For example `PC` | When a DHCP lease matches | |

Metrics: none. The records are logs only.

---

## philips-hue

Reports the lights, the rooms, the zones and the buttons of a Philips Hue bridge.

| | |
| --- | --- |
| Class | `PhilipsHue` (`src/plugins/philips-hue.mts`) |
| Description | Philips Hue lights, rooms, zones and buttons |
| Interval | 1 minute |

### Environment variables

| Variable | Required | Format | Description |
| --- | --- | --- | --- |
| `HUE_HOST` | Yes | IP address or host, without protocol or port | The address of the bridge, for example `192.168.1.100`. The plugin uses HTTPS and accepts the self-signed certificate of the bridge. |
| `HUE_USERNAME` | Yes | String | The application key ("username") of the Hue API. Create it on the bridge. See the [Philips Hue developer documentation](https://developers.meethue.com/develop/hue-api-v2/getting-started/). |

### How it works

The plugin sends 8 requests to the bridge in parallel. If one request fails, the full run fails.

### Record: `light`

One record for each light.

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `light` | Always | |
| `name` | string | | Always | The name of the light in the Hue app. |
| `state` | number | 0/1 | Always | `1` when the light is on. `0` when it is off or when the bridge cannot reach it. |
| `brightness` | number | % (0 to 100) | Lights that can dim, and lights that the bridge cannot reach | `0` when the bridge cannot reach the light. Not sent for lights that cannot dim, for example smart plugs. |
| `color_temperature` | number | Mirek | Lights that support it and that the bridge can reach | Color temperature. Kelvin = 1,000,000 / mirek. |

Metrics: `light.state`, `light.brightness`, `light.color_temperature`.

### Record: `light_group`

One record for each room and each zone that has a group of lights.

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `light_group` | Always | |
| `group_type` | string | `room`, `zone` | Always | |
| `name` | string | | Always | The name of the room or zone. It can be the same as the name of a light. |
| `state` | number | 0/1 | Always | `1` when one or more lights of the group are on. |
| `brightness` | number | % (0 to 100) | When a light of the group can dim | The average brightness of the lights that are on. |

Metrics: none. The `light.*` metrics select only `light` records.

### Record: `button`

A button (for example a Hue dimmer switch) gives a record in one of two forms. A button with no name gives no record.

**When the last button event is less than 60 seconds old:**

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `button` | Always | |
| `name` | string | | Always | The name of the device in the Hue app. |
| `event` | string | `initial_press`, `repeat`, `short_release`, `long_release`, `double_short_release`, `long_press` | Always | The last event. |
| `battery_state` | string | `normal`, `low`, `critical`, `n/a` | Always | `n/a` when the bridge gives no battery data. |
| `battery_level` | number | % | When it is not 0 | |
| `timestamp` | number | Epoch milliseconds | Always | The time of the event. Datadog uses it as the date of the log. |

**When the last event is older, and the battery data is available:**

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `button` | Always | |
| `name` | string | | Always | |
| `battery_state` | string | `normal`, `low`, `critical` | Always | |
| `battery_level` | number | % | Always | |

When the last event is older and the battery data is not available (or the level is 0), the button gives no record.

Metrics: `button.events` (tag `event_type`), `battery_level`.

---

## philips-tv

Reports the state of a Philips Android TV: power, volume, Ambilight mode and the current app.

| | |
| --- | --- |
| Class | `PhilipsTV` (`src/plugins/philips-tv.mts`) |
| Description | Philips Android TV monitoring |
| Interval | 1 minute |

### Environment variables

| Variable | Required | Format | Description |
| --- | --- | --- | --- |
| `PHILIPS_TV_HOST` | Yes | IP address or host, without protocol or port | The address of the TV, for example `192.168.1.101`. |
| `PHILIPS_TV_DEVICE_ID` | Yes | String | The device ID from the JointSpace pairing. |
| `PHILIPS_TV_AUTH_KEY` | Yes | String | The authentication key from the JointSpace pairing. |

### Pairing and setup

The TV needs two different pairings. The TV shows a code each time.

| Pairing | Required | Protocol and port | Code on the TV | Result |
| --- | --- | --- | --- | --- |
| `scripts/pair-philips-tv.mjs` | Yes | JointSpace API v6, HTTPS port 1926 | 4 digits | `PHILIPS_TV_DEVICE_ID` and `PHILIPS_TV_AUTH_KEY`, which you put in `.env` |
| `--setup --plugin philips-tv` | No, only for `current_app` | Android TV Remote v2, TLS ports 6467 and 6466 | 6 hexadecimal characters | A client certificate in the store |

**JointSpace pairing (required):**

1. Make sure that the TV is on and on the same network.
2. In a clone of the repository, run:

   ```sh
   node scripts/pair-philips-tv.mjs --host 192.168.1.101
   ```

3. Enter the 4-digit code that the TV shows.
4. Copy the 3 lines that the script prints into `.env`.

**Android TV Remote pairing (optional):**

1. Make sure that the TV is on.
2. Run:

   ```sh
   raspberry-home-monitor --setup --plugin philips-tv
   ```

3. Enter the 6-character code that the TV shows.

Without this pairing, the plugin does not send `current_app`. It writes a debug message.

### Store

| Key | Type | Description |
| --- | --- | --- |
| `remote_cert` | string | The self-signed client certificate for the Android TV Remote protocol, in PEM format. |
| `remote_key` | string | The private key of the certificate, in PEM format. |

The pairing does not expire. To remove it, run `--clear-store --plugin philips-tv`.

### How it works

- The plugin reads the power state first. It reads the volume, the Ambilight mode and the current app only when the TV is on. In standby, the TV can give an old volume.
- Each JointSpace request uses HTTP digest authentication.
- The plugin catches all errors and writes them at the debug level. When the TV does not answer, the record has only `type`, `name` and `state: 0`. When one request fails, the record does not have the property of this request.
- To get the current app, the plugin opens a TLS connection on port 6466. It waits up to 10 seconds for the TV to send the app.

### Record: `philips_tv`

One record in each run.

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `philips_tv` | Always | |
| `name` | string | `Philips TV` | Always | A fixed name. The plugin supports one TV. |
| `state` | number | 0/1 | Always | `1` only when the power state is `On`. |
| `power_state` | string | `On`, `Standby`, `StandbyKeep` | When the TV answers | |
| `volume` | number | The volume scale of the TV | When the TV is on and the request succeeds | |
| `muted` | boolean | `true`, `false` | When the TV is on and the request succeeds | A boolean, not 0/1. |
| `ambilight_mode` | string | For example `internal` | When the TV is on and the request succeeds | The mode that the TV gives. |
| `current_app` | string | For example `YouTube`, `TV`, `Home`, `Settings` | When the TV is on, is paired with `--setup` and sends the app | The name of the app on the screen. When the plugin does not know the app, it sends the Android package name. |

Metrics: `tv.state` (tags `power_state`, `current_app`), `tv.volume`, `tv.muted`.

---

## plex-media-server

Reports the libraries, the streams in progress and the playback history of a Plex Media Server.

| | |
| --- | --- |
| Class | `PlexMediaServer` (`src/plugins/plex-media-server.mts`) |
| Description | Plex Media Server library |
| Interval | 1 minute |

### Environment variables

| Variable | Required | Format | Description |
| --- | --- | --- | --- |
| `PLEX_HOST` | Yes | Host or IP address with a port, without protocol | The address of the server, for example `plex.local:32400`. The plugin uses HTTPS and accepts a self-signed certificate. |
| `PLEX_TOKEN` | Yes | String | A Plex authentication token. The plugin sends it in the `X-Plex-Token` header. |

### Store

The store keeps a cursor for the playback history.

| Key | Type | Description |
| --- | --- | --- |
| `lastHistoryViewedAt` | number | The time of the last history entry that the plugin sent, in epoch **seconds**. |
| `lastHistoryKeys` | string | A JSON array of the keys of the entries at this time. The plugin uses it to send each entry one time only. |

### How it works

- In each run, the plugin reads the server identity, the library sections and the number of items in each section.
- It reads the sessions in progress. It sends one `plex-session` record for each movie or episode that plays.
- It reads the playback history after the cursor, 50 entries for each page and 100 entries at most for each run. The remaining entries go in the next run.
- On the first run (empty store), it reads the history of the last 24 hours.
- It moves the cursor in `commit()`, after the Aftershow integration queued the records. See [writing-plugins.md](writing-plugins.md#cursors-and-the-commit-hook).
- In dry-run mode, the cursor does not move.
- If the history request fails, the plugin writes a warning and sends the other records.
- Music, photo and clip entries do not give records, but they move the cursor.

The records come in this order: libraries, history, sessions.

The plugin uses camelCase property names. This is an exception to the [naming rules](writing-plugins.md#name-the-properties).

### Records: libraries

One record for each library section of type movie, show, music or photo.

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `movie-library`, `show-library`, `music-library`, `photo-library` | Always | |
| `name` | string | | Always | The name of the library. |
| `count` | number | Items | Always | The number of items at the top level: movies, shows, artists or photos. |
| `plexVersion` | string | | Always | The version of the Plex server. |
| `episodeCount` | number | Items | `show-library` | The number of episodes. |
| `albumCount` | number | Items | `music-library` | The number of albums. |
| `trackCount` | number | Items | `music-library` | The number of tracks. |

Metrics: `plex.movies`, `plex.shows`, `plex.episodes`.

### Record: `plex-session`

One record for each movie or episode that plays now (also paused or buffering).

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `plex-session` | Always | |
| `mediaType` | string | `movie`, `episode` | Always | |
| `name` | string | | Always | A label. Episode: `Show - S01E02 - Title`. Movie: `Title (2010)`. |
| `plexVersion` | string | | Always | |
| `serverMachineIdentifier` | string | | Always | The identifier of the Plex server. |
| `eventId` | string | | Always | `session:<server>:<user>:<item>:<player>[:<session>]`. |
| `occurredAt` | string | ISO 8601 | Always | The time of the run. |
| `user` | object | | Always | See [user](#plex-user). |
| `playback` | object | | Always | See [playback](#plex-playback). |
| `player` | object | | Always | See [player](#plex-player). |
| `stream` | object | | Always | See [stream](#plex-stream). |
| `show`, `episode` | object | | When `mediaType` is `episode` | See [media](#plex-media). |
| `movie` | object | | When `mediaType` is `movie` | See [media](#plex-media). |

Metrics: `plex.sessions.active_streams` (tags `decision`, `location`, `state`, `relayed`, `hw_accelerated`), `plex.sessions.bandwidth_kbps` (tag `location`), `plex.sessions.transcode_speed` (tag `hw_accelerated`).

### Record: `plex-history`

One record for each movie or episode in the playback history after the cursor. The Aftershow integration forwards these records. See [integrations.md](integrations.md#aftershow).

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `plex-history` | Always | |
| `mediaType` | string | `movie`, `episode` | Always | |
| `name` | string | | Always | The same label as in `plex-session`. |
| `plexVersion` | string | | Always | |
| `serverMachineIdentifier` | string | | Always | |
| `eventId` | string | | Always | `history:<server>:<entry key>`. It is stable: the same entry always gives the same value. |
| `occurredAt` | string | ISO 8601 | Always | The time when the user watched the item. |
| `user` | object | | Always | See [user](#plex-user). |
| `playback` | object | | Always | Only `durationMs` (when known) and `viewedAt`. |
| `show`, `episode` | object | | When `mediaType` is `episode` | See [media](#plex-media). |
| `movie` | object | | When `mediaType` is `movie` | See [media](#plex-media). |

> **Note:** The date of the Datadog log is the time of the run, not the time of the watch. Use `occurredAt` for the time of the watch.

Metrics: `plex.watches` (tags `media_type`, `user`).

#### Plex user

| Property | Type | Presence | Description |
| --- | --- | --- | --- |
| `user.id` | string | Always | The Plex account ID. In history records, it is empty when Plex does not give it. |
| `user.name` | string | When known | The account name. |

#### Plex playback

| Property | Type | Unit | Presence | Description |
| --- | --- | --- | --- | --- |
| `playback.viewOffsetMs` | number | Milliseconds | Sessions, when known | The position in the item. |
| `playback.durationMs` | number | Milliseconds | When known | The length of the item. |
| `playback.progress` | number | Ratio, 0 to 1 | Sessions, when the duration and the position are known | `viewOffsetMs / durationMs`. |
| `playback.viewCount` | number | | Sessions, when known | |
| `playback.viewedAt` | string | ISO 8601 | History: always. Sessions: when known | The time of the last watch. |

#### Plex player

Only in `plex-session` records.

| Property | Type | Unit or values | Presence |
| --- | --- | --- | --- |
| `player.state` | string | `playing`, `paused`, `stopped`, `buffering` | Always |
| `player.machineIdentifier` | string | | Always |
| `player.platform` | string | | Always |
| `player.product` | string | | When known |
| `player.device` | string | | When known |
| `player.title` | string | | When known |
| `player.local` | boolean | | When known |
| `player.relayed` | boolean | | When known |

#### Plex stream

Only in `plex-session` records.

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `stream.decision` | string | `direct_play`, `direct_stream`, `transcode` | Always | `transcode` when the video or the audio is transcoded, or when the subtitles are burned in. |
| `stream.bandwidthKbps` | number | Kilobits per second | When known | |
| `stream.location` | string | `lan`, `wan` | When known | |
| `stream.videoResolution` | string | | When known | |
| `stream.bitrateKbps` | number | Kilobits per second | When known | |
| `stream.videoCodec` | string | | When known | |
| `stream.audioCodec` | string | | When known | |
| `stream.container` | string | | When known | |
| `stream.audioChannels` | number | | When known | |
| `stream.transcode` | object | | When Plex gives a transcode session. This is also true for some `direct_stream` sessions. | |
| `stream.transcode.videoDecision` | string | `copy`, `transcode` | When known | |
| `stream.transcode.audioDecision` | string | `copy`, `transcode` | When known | |
| `stream.transcode.subtitleDecision` | string | For example `burn` | When known | |
| `stream.transcode.speed` | number | Ratio | When known | The transcode speed. A value less than 1 can cause buffering. |
| `stream.transcode.throttled` | boolean | | When known | |
| `stream.transcode.hwAccelerated` | boolean | | Always in `stream.transcode` | `true` when the hardware decodes or encodes. |

#### Plex media

| Property | Type | Presence | Description |
| --- | --- | --- | --- |
| `show.ratingKey` | string | When known | The Plex key of the show. |
| `show.title` | string | Always | |
| `show.year` | number | When known | |
| `show.originallyAvailableAt` | string | When known | Date, `YYYY-MM-DD`. |
| `show.externalIds` | object | Always | See below. |
| `episode.ratingKey` | string | When known | |
| `episode.title` | string | Always | Can be empty. |
| `episode.season` | number | When known | |
| `episode.episode` | number | When known | The episode number. |
| `episode.originallyAvailableAt` | string | When known | Date, `YYYY-MM-DD`. |
| `episode.durationMs` | number | When known | Milliseconds. |
| `episode.externalIds` | object | Always | See below. |
| `movie.ratingKey` | string | When known | |
| `movie.title` | string | Always | |
| `movie.year` | number | When known | |
| `movie.originallyAvailableAt` | string | When known | Date, `YYYY-MM-DD`. |
| `movie.durationMs` | number | When known | Milliseconds. |
| `movie.externalIds` | object | Always | See below. |

`externalIds` has these properties:

| Property | Type | Presence | Description |
| --- | --- | --- | --- |
| `imdb` | string | When known | IMDb ID, for example `tt0903747`. |
| `tvdb` | number | When known | TheTVDB ID. |
| `tmdb` | number | When known | TMDB ID. |
| `guids` | string[] | Always | All raw Plex GUIDs, for example `imdb://tt0903747` or `plex://show/...`. Can be empty. |

For an episode, the plugin does not read IDs from the old-style Plex GUID, because it contains the ID of the series.

---

## resideo

Reports a Honeywell Home (Resideo) thermostat and its indoor and outdoor temperatures.

| | |
| --- | --- |
| Class | `Resideo` (`src/plugins/resideo.mts`) |
| Description | Resideo/Honeywell thermostat and sensors |
| Interval | 1 minute |

### Environment variables

| Variable | Required | Format | Description |
| --- | --- | --- | --- |
| `HW_API_KEY` | Yes | String | The consumer key of your application on the Honeywell Home developer portal. |
| `HW_API_SECRET` | Yes | String | The consumer secret of your application. |
| `HW_DEVICE_ID` | Yes | String | The ID of the thermostat. |
| `HW_LOCATION_ID` | Yes | String | The ID of the location. |
| `HW_USER_REF_ID` | Yes | String | Your user reference ID. |

### Store

The plugin gets an access token with the OAuth client credentials grant. It keeps the token in the store. No setup is necessary.

| Key | Type | Description |
| --- | --- | --- |
| `access_token` | string | The access token. |
| `expires_at` | number | The expiry time, in epoch milliseconds. |

The plugin gets a new token 60 seconds before the expiry. When the API refuses the token (HTTP 401), the plugin clears the store and the run fails. The next run gets a new token.

### Records

Three records in each run, in this order.

**Record: `thermostat`**

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `thermostat` | Always | |
| `name` | string | | Always | The name of the thermostat in the Resideo account. |
| `state` | number | 0/1 | Always | `1` when the system mode is `Heat`, `Cool`, `Auto` or `EmergencyHeat`. `0` when it is `Off`. |
| `operation_mode` | number | 0/1 | Always | `1` when the equipment heats or cools now. `0` when it is off. |
| `target` | number | °C | Always | The heat setpoint. The plugin does not convert the unit of the API. |

An unknown mode gives `0` and a warning.

**Record: `thermometer` (indoor)**

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `thermometer` | Always | |
| `name` | string | `<thermostat name> (indoor)` | Always | |
| `temperature` | number | °C | Always | The indoor temperature. |
| `humidity` | number | % | When the API gives it | The indoor humidity. |

**Record: `thermometer` (outdoor)**

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `thermometer` | Always | |
| `name` | string | `<thermostat name> (outdoor)` | Always | |
| `temperature` | number | °C | Always | The outdoor temperature. |
| `humidity` | number | % | Always | The outdoor humidity. |

Metrics: `thermostat.state`, `thermostat.operation_mode`, `thermostat.target_temperature`, `temperature`, `humidity`.

---

## thermobeacon

Reads ThermoBeacon WS08 temperature and humidity sensors with Bluetooth Low Energy.

| | |
| --- | --- |
| Class | `Thermobeacon` (`src/plugins/thermobeacon.mts`) |
| Description | Thermobeacon WS08 temperature and humidity sensors |
| Interval | 1 minute |

### Environment variables

| Variable | Required | Format | Description |
| --- | --- | --- | --- |
| `THERMOBEACON_DEVICES` | Yes | JSON object | Maps a MAC address to a sensor name. Write the MAC addresses in **lower case**. Example: `{"8e:bb:00:00:05:77":"Living Room","ab:cd:ef:12:34:56":"Bedroom"}`. |

### Requirements

- The plugin uses the native module `@abandonware/noble`. The release archive contains it.
- The process needs the `CAP_NET_RAW` and `CAP_NET_ADMIN` capabilities. The systemd service gives them. See [usage.md](usage.md#bluetooth-errors).

### How it works

- The plugin scans for Bluetooth advertisements. It stops when it receives all configured sensors, or after 5 seconds.
- It ignores the sensors that are not in `THERMOBEACON_DEVICES`.
- If the Bluetooth adapter does not power on in 5 seconds, the run fails.

### Record: `thermometer`

One record for each configured sensor that the scan received.

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `thermometer` | Always | |
| `name` | string | | Always | The name in `THERMOBEACON_DEVICES`. |
| `mac_address` | string | Lower case, `aa:bb:cc:dd:ee:ff` | Always | |
| `rssi` | number | dBm | Always | The signal strength of the advertisement. |
| `temperature` | number | °C | Always | Resolution 1/16 °C. |
| `humidity` | number | % | Always | Resolution 1/16 %. |
| `battery_level` | number | % | Always | Calculated from the battery voltage: 3400 mV = 100 %. It can be more than 100. |

Metrics: `temperature`, `humidity`, `battery_level`, `rssi`.

---

## transmission

Reports the statistics of a Transmission BitTorrent client.

| | |
| --- | --- |
| Class | `Transmission` (`src/plugins/transmission.mts`) |
| Description | Transmission client |
| Interval | 1 minute |

### Environment variables

| Variable | Required | Format | Description |
| --- | --- | --- | --- |
| `TRANSMISSION_HOST` | Yes | Host and port, without protocol | The address of the RPC server, for example `192.168.1.100:9091`. The plugin uses HTTP. |
| `TRANSMISSION_USERNAME` | Yes | String | The RPC user name. |
| `TRANSMISSION_PASSWORD` | Yes | String | The RPC password. |

The RPC server must use authentication: all three variables are required.

### Record: `transmission`

One record in each run.

| Property | Type | Unit or values | Presence | Description |
| --- | --- | --- | --- | --- |
| `type` | string | `transmission` | Always | |
| `name` | string | `Transmission` | Always | A fixed name. |
| `torrent_count` | number | Items | Always | All torrents. |
| `active_torrent_count` | number | Items | Always | Active torrents. |
| `paused_torrent_count` | number | Items | Always | Paused torrents. |
| `download_speed` | number | Bytes per second | Always | |
| `upload_speed` | number | Bytes per second | Always | |
| `total_downloaded` | number | Bytes | Always | Since the statistics of Transmission started. |
| `total_uploaded` | number | Bytes | Always | Since the statistics of Transmission started. |
| `total_files_added` | number | Items | Always | Since the statistics of Transmission started. |
| `total_session_count` | number | Items | Always | The number of times that Transmission started. |
| `total_seconds_active` | number | Seconds | Always | Since the statistics of Transmission started. |

Metrics: `transmission.<property>` for each numeric property.

---

## Record type index

| `type` | Plugin | Metrics |
| --- | --- | --- |
| `button` | [philips-hue](#record-button) | `button.events`, `battery_level` |
| `dishwasher` | [balay-dishwasher](#record-dishwasher) | `dishwasher.*` |
| `home-monitor` | [home-monitor](#record-home-monitor) | `home_monitor.uptime` |
| `lan_device` | [huawei-router](#record-lan_device) | None |
| `light` | [philips-hue](#record-light) | `light.*` |
| `light_group` | [philips-hue](#record-light_group) | None |
| `movie-library`, `show-library`, `music-library`, `photo-library` | [plex-media-server](#records-libraries) | `plex.movies`, `plex.shows`, `plex.episodes` |
| `philips_tv` | [philips-tv](#record-philips_tv) | `tv.*` |
| `plex-history` | [plex-media-server](#record-plex-history) | `plex.watches` |
| `plex-session` | [plex-media-server](#record-plex-session) | `plex.sessions.*` |
| `speedtest` | [fast-speed-test](#record-speedtest) | `internet.speed` |
| `thermometer` | [dht22](#record-thermometer), [resideo](#records), [thermobeacon](#record-thermometer-1) | `temperature`, `humidity`, `battery_level`, `rssi` |
| `thermostat` | [resideo](#records) | `thermostat.*` |
| `transmission` | [transmission](#record-transmission) | `transmission.*` |
| `wan_connection` | [huawei-router](#record-wan_connection) | `wan.*` |

## Property index

This index lists the top-level properties of all records. For the nested properties of Plex records, see [plex-media-server](#plex-user).

| Property | Type | Record types | Meaning |
| --- | --- | --- | --- |
| `active_program` | string | `dishwasher` | The running program. |
| `active_torrent_count` | number | `transmission` | Active torrents. |
| `albumCount` | number | `music-library` | Albums in the library. |
| `ambilight_mode` | string | `philips_tv` | Ambilight mode. |
| `battery_level` | number (%) | `thermometer` (thermobeacon), `button` | Battery level. |
| `battery_state` | string | `button` | `normal`, `low`, `critical` or `n/a`. |
| `brightness` | number (%) | `light`, `light_group` | Brightness. |
| `bytes_received` | number (bytes) | `wan_connection` | Received bytes. |
| `bytes_sent` | number (bytes) | `wan_connection` | Sent bytes. |
| `color_temperature` | number (mirek) | `light` | Color temperature. |
| `count` | number | `movie-library`, `show-library`, `music-library`, `photo-library` | Items in the library. |
| `current_app` | string | `philips_tv` | App on the screen. |
| `dev_type` | string | `lan_device` | Device type from the router. |
| `device_type` | string | `lan_device` | Device type from the router. |
| `dhcp_address_source` | string | `lan_device` | Address source of the DHCP lease. |
| `dhcp_device_type` | string | `lan_device` | Device type of the DHCP lease. |
| `dhcp_interface_type` | string | `lan_device` | Interface type of the DHCP lease. |
| `dns_servers` | string[] | `wan_connection` | DNS servers. |
| `door_state` | number (0/1) | `dishwasher` | `1` when the door is open. |
| `download_speed` | number (bytes/s) | `transmission` | Download speed. |
| `episode` | object | `plex-session`, `plex-history` | Episode metadata. |
| `episodeCount` | number | `show-library` | Episodes in the library. |
| `event` | string | `button` | Last button event. |
| `eventId` | string | `plex-session`, `plex-history` | Stable event identifier. |
| `gateway` | string | `wan_connection` | Gateway address. |
| `group_type` | string | `light_group` | `room` or `zone`. |
| `half_load` | boolean | `dishwasher` | Half-load option. |
| `hostname` | string | `lan_device` | Host name. |
| `humidity` | number (%) | `thermometer` | Relative humidity. |
| `ip_address` | string | `wan_connection`, `lan_device` | IP address. |
| `ip_type` | string | `lan_device` | IP type from the router. |
| `ipv4_enabled` | string (`"0"`/`"1"`) | `lan_device` | IPv4 enabled. |
| `ipv6_enabled` | string (`"0"`/`"1"`) | `lan_device` | IPv6 enabled. |
| `lease_time_remaining` | number (s) or string | `lan_device` | Remaining DHCP lease time. |
| `mac_address` | string | `thermometer` (thermobeacon), `lan_device` | MAC address. |
| `manufacturer` | string | `lan_device` | Owner of the MAC prefix. |
| `mediaType` | string | `plex-session`, `plex-history` | `movie` or `episode`. |
| `movie` | object | `plex-session`, `plex-history` | Movie metadata. |
| `muted` | boolean | `philips_tv` | Sound muted. |
| `name` | string | All | Name of the device or item. |
| `occurredAt` | string (ISO 8601) | `plex-session`, `plex-history` | Time of the event. |
| `operation_mode` | number (0/1) | `thermostat` | `1` when the equipment heats or cools. |
| `optical_rx_power_dbm` | number (dBm) | `wan_connection` | Received optical power. |
| `paused_torrent_count` | number | `transmission` | Paused torrents. |
| `playback` | object | `plex-session`, `plex-history` | Playback data. |
| `player` | object | `plex-session` | Player data. |
| `plexVersion` | string | Plex records | Plex server version. |
| `pon_mode` | string | `wan_connection` | `gpon` or `epon`. |
| `pon_status` | string | `wan_connection` | ONU state. |
| `port` | string | `lan_device` | Router port. |
| `port_type` | string | `lan_device` | Port type. |
| `power_state` | string | `philips_tv` | `On`, `Standby` or `StandbyKeep`. |
| `rssi` | number (dBm) | `thermometer` (thermobeacon) | Signal strength. |
| `serverMachineIdentifier` | string | `plex-session`, `plex-history` | Plex server identifier. |
| `show` | object | `plex-session`, `plex-history` | Show metadata. |
| `speed` | number (bits/s) | `speedtest` | Download speed. |
| `state` | number (0/1) | `thermostat`, `light`, `light_group`, `dishwasher`, `philips_tv`, `wan_connection` | Main on/off state. See each record for the meaning. |
| `status` | string | `lan_device` | Router status of the device. |
| `stream` | object | `plex-session` | Stream data. |
| `target` | number (°C) | `thermostat` | Heat setpoint. |
| `temperature` | number (°C) | `thermometer` | Temperature. |
| `timestamp` | number (epoch ms) | `button` | Time of the button event. |
| `torrent_count` | number | `transmission` | All torrents. |
| `total_downloaded` | number (bytes) | `transmission` | Downloaded bytes. |
| `total_files_added` | number | `transmission` | Added files. |
| `total_seconds_active` | number (s) | `transmission` | Active time. |
| `total_session_count` | number | `transmission` | Transmission starts. |
| `total_uploaded` | number (bytes) | `transmission` | Uploaded bytes. |
| `trackCount` | number | `music-library` | Tracks in the library. |
| `type` | string | All | Kind of record. |
| `upload_speed` | number (bytes/s) | `transmission` | Upload speed. |
| `uptime` | number (s) | `home-monitor`, `wan_connection` | Time since the start. |
| `user` | object | `plex-session`, `plex-history` | Plex user. |
| `user_device_alias` | string | `lan_device` | Alias in the router. |
| `user_specified_device_type` | string | `lan_device` | Device type set by a user. |
| `volume` | number | `philips_tv` | Volume. |
