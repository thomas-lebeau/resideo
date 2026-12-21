# Usage

This page tells how to install, configure, run and update the home monitor.

## Contents

- [Requirements](#requirements)
- [Install](#install)
- [Configuration](#configuration)
- [Run as a service](#run-as-a-service)
- [Command-line options](#command-line-options)
- [Select the plugins](#select-the-plugins)
- [Setup](#setup)
- [Store](#store)
- [Dry run](#dry-run)
- [Logs](#logs)
- [Updates](#updates)
- [Troubleshooting](#troubleshooting)
- [Development](#development)

## Requirements

| Item | Requirement |
| --- | --- |
| Operating system | Linux on x86_64, ARMv7 (also ARMv6) or ARM64. For example a Raspberry Pi. |
| Node.js | Version 18 or later, in the `PATH` of the service. The release binary is a Node.js script. The ARM releases are built and tested with Node.js 18. |
| Service manager | systemd, for the service and the automatic updates. |
| Datadog | A Datadog account and an API key. |
| Bluetooth | Only for the [`thermobeacon`](plugins.md#thermobeacon) plugin. |
| GPIO | Only for the [`dht22`](plugins.md#dht22) plugin. |

To develop, you need a later Node.js version. See [Development](#development).

## Install

### Quick install

Run the installer as root:

```sh
curl -fsSL https://raw.githubusercontent.com/thomas-lebeau/resideo/main/scripts/install.sh | sudo bash
```

> **Note:** Read a script before you run it as root. The installer is at [`scripts/install.sh`](../scripts/install.sh).

The installer does these steps:

1. It finds the architecture of the machine and downloads the archive of the latest release.
2. It extracts the archive into a temporary folder, and runs `raspberry-home-monitor --version` to make sure that the binary works.
3. It replaces `/usr/local/raspberry-home-monitor` with the new folder, in one operation. It keeps a backup of the previous version until the end.
4. It makes the link `/usr/local/bin/raspberry-home-monitor`.
5. On the first installation, it copies the service unit to `/etc/systemd/system/raspberry-home-monitor.service`. It does not start the service.
6. It installs the update service and the update timer, and enables the timer. See [Updates](#updates).

If a step fails, the installer restores the previous version.

The archive contains the binary, the native modules (`node_modules`) and the systemd units.

**Without root:** the installer installs the binary in `/usr/local` if it can write there, or else in `~/.local`. It does not install the systemd units.

### First installation

After the first installation, do these steps:

1. Make the `.env` file, for example `/home/pi/.env`. See [Configuration](#configuration).
2. Edit the service unit:

   ```sh
   sudo nano /etc/systemd/system/raspberry-home-monitor.service
   ```

   Change these two lines:

   ```ini
   # The user that runs the service
   User=pi
   # The path of your .env file
   EnvironmentFile=/home/pi/.env
   ```

3. If a plugin needs a setup, do it now, as the same user. See [Setup](#setup).
4. Enable and start the service:

   ```sh
   sudo systemctl daemon-reload
   sudo systemctl enable raspberry-home-monitor
   sudo systemctl start raspberry-home-monitor
   ```

5. Make sure that it runs:

   ```sh
   sudo journalctl -u raspberry-home-monitor -f
   ```

The updates do not change your service unit.

## Configuration

The application reads its configuration from environment variables.

### Where the values come from

| Source | When |
| --- | --- |
| `EnvironmentFile=` in the service unit | When systemd starts the service. |
| The files of `--env` | At the start. The default is `.env` in the current folder. If the file does not exist, nothing happens. |
| The shell | When you start the command yourself. |

Rules:

- The values of the `--env` files **replace** the values of the shell. Thus, `LOG_LEVEL=7 raspberry-home-monitor` has no effect when `.env` sets `LOG_LEVEL`.
- You can give `--env` more than one time. When two files set the same variable, the **last** file wins.
- `~` in a path is your home folder.

```sh
raspberry-home-monitor --env ~/.env --env ~/.env.local
```

The file uses the `dotenv` format:

```sh
DD_API_KEY=xxx
DD_SITE=datadoghq.eu
ENV=production
HUE_HOST=192.168.1.100
THERMOBEACON_DEVICES={"8e:bb:00:00:05:77":"Living Room"}
```

The repository has a full example: [`.env.example`](../.env.example).

### Global variables

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DD_API_KEY` | Yes, except with `--dry-run` | | The Datadog API key. The commands that do not send logs (`--help`, `--version`, `--list-plugins`, `--update`, `--setup`, `--clear-store`) do not need it. |
| `DD_SITE` | No | `datadoghq.com` | The Datadog site, for example `datadoghq.eu`. |
| `ENV` | No | `dev` | The `env` tag of the logs and metrics. |
| `LOG_LEVEL` | No | `6` | The console log level, as a syslog severity: `3` error, `4` warning, `6` info, `7` debug. It does not change what goes to Datadog. |
| `AFTERSHOW_URL` | No | | The URL of the Aftershow endpoint. See [integrations.md](integrations.md#aftershow). |
| `AFTERSHOW_API_KEY` | No | | The Aftershow secret. |

### Plugin variables

Each plugin has its own variables. **A plugin runs only when all its required variables are set and are not empty.** When one is missing, the application writes one error for this plugin, for example `HUE_HOST is not set`, and ignores the plugin until the process stops.

| Plugin | Required variables | Optional variables |
| --- | --- | --- |
| [`balay-dishwasher`](plugins.md#balay-dishwasher) | `BALAY_CLIENT_ID` | |
| [`dht22`](plugins.md#dht22) | `DHT22_SENSORS` | |
| [`fast-speed-test`](plugins.md#fast-speed-test) | `FAST_SPEEDTEST_TOKEN` | |
| [`home-monitor`](plugins.md#home-monitor) | None | |
| [`huawei-router`](plugins.md#huawei-router) | `HUAWEI_ROUTER_HOST`, `HUAWEI_ROUTER_USERNAME`, `HUAWEI_ROUTER_PASSWORD` | `HUAWEI_ROUTER_DEVICE_NAMES` |
| [`philips-hue`](plugins.md#philips-hue) | `HUE_HOST`, `HUE_USERNAME` | |
| [`philips-tv`](plugins.md#philips-tv) | `PHILIPS_TV_HOST`, `PHILIPS_TV_DEVICE_ID`, `PHILIPS_TV_AUTH_KEY` | |
| [`plex-media-server`](plugins.md#plex-media-server) | `PLEX_HOST`, `PLEX_TOKEN` | |
| [`resideo`](plugins.md#resideo) | `HW_API_KEY`, `HW_API_SECRET`, `HW_DEVICE_ID`, `HW_LOCATION_ID`, `HW_USER_REF_ID` | |
| [`thermobeacon`](plugins.md#thermobeacon) | `THERMOBEACON_DEVICES` | |
| [`transmission`](plugins.md#transmission) | `TRANSMISSION_HOST`, `TRANSMISSION_USERNAME`, `TRANSMISSION_PASSWORD` | |

For the format of each variable and how to get the values, see [plugins.md](plugins.md).

To stop the error for a plugin that you do not use, exclude it with `--no-plugin`. See [Select the plugins](#select-the-plugins).

## Run as a service

The service runs the application all the time. The application runs the plugins at the start, then every minute.

```sh
sudo systemctl status raspberry-home-monitor     # show the status
sudo systemctl start raspberry-home-monitor      # start
sudo systemctl stop raspberry-home-monitor       # stop
sudo systemctl restart raspberry-home-monitor    # restart, for example after you change .env
sudo systemctl disable raspberry-home-monitor    # do not start at boot
sudo journalctl -u raspberry-home-monitor -f     # follow the logs
```

The service unit (`scripts/raspberry-home-monitor.service`) has these settings:

| Setting | Value | Reason |
| --- | --- | --- |
| `User=` | `pi` | Change it to your user. The [store](#store) is in the home folder of this user. |
| `EnvironmentFile=` | `/home/pi/.env` | Change it to the path of your `.env` file. |
| `Restart=` | `always`, after 10 seconds | systemd stops the restarts after 5 failures in 5 minutes. |
| `AmbientCapabilities=` | `CAP_NET_RAW CAP_NET_ADMIN` | Bluetooth scans need them. The service does not run as root. |
| `StandardOutput=` | `journal` | The logs go to journald. |

To change the service unit:

```sh
sudo nano /etc/systemd/system/raspberry-home-monitor.service
sudo systemctl daemon-reload
sudo systemctl restart raspberry-home-monitor
```

To change only the `.env` file, restart the service.

When the service stops, the application calls `stop()` on each plugin, then sends the logs that are in the queue.

## Command-line options

```sh
raspberry-home-monitor [options]
```

| Option | Short | Default | Description |
| --- | --- | --- | --- |
| `--help` | `-h` | | Show the help. |
| `--version` | `-v` | | Show the version. |
| `--list-plugins` | `-l` | | Show the slugs and the descriptions of the plugins. |
| `--plugin <slug>` | `-p` | `all` | Run only this plugin. You can give it more than one time. |
| `--no-plugin <slug>` | `-x` | | Do not run this plugin. You can give it more than one time. |
| `--env <file>` | `-e` | `.env` | Read the variables from this file. You can give it more than one time. |
| `--setup` | `-s` | | Run the setup of the selected plugins, then stop. |
| `--clear-store` | `-S` | | Clear the store of the selected plugins, then stop. |
| `--dry-run` | `-d` | | Collect the data, but do not send it. |
| `--update` | `-u` | | Install the latest release. |
| `--yes` | `-y` | | Do not ask for confirmation. Use it with `--update`. |

The application refuses unknown options.

Examples:

```sh
# Run all configured plugins
raspberry-home-monitor --env ~/.env

# Run two plugins, without sending data
raspberry-home-monitor -p resideo -p philips-hue --dry-run

# Run all plugins except the speed test
raspberry-home-monitor -x fast-speed-test

# Do the setup of one plugin
raspberry-home-monitor --setup --plugin balay-dishwasher
```

The commands run in this order of priority: `--help`, `--list-plugins`, `--version`, `--update`, `--setup`, `--clear-store`, then the normal run. For example, `--setup --clear-store` does only the setup.

## Select the plugins

- By default, the application selects all plugins (`--plugin all`).
- `--plugin` selects only the plugins that you give.
- `--no-plugin` removes plugins from the selection. It applies after `--plugin`: a plugin in both lists does not run.
- A slug that does not exist gives a warning. Use `--list-plugins` to see the slugs.
- If no plugin is selected, the application stops with an error.

The selection applies to the normal run, to `--setup` and to `--clear-store`.

## Setup

Some plugins need a step at the terminal before they can run. For example, you must approve an access in a browser, or enter a code that a device shows.

| Plugin | Setup | What it does |
| --- | --- | --- |
| [`balay-dishwasher`](plugins.md#balay-dishwasher) | Required | Gets OAuth tokens from Home Connect, with a URL and a code. |
| [`philips-tv`](plugins.md#philips-tv) | Optional | Pairs with the TV to get the current app. The TV shows a code. |

```sh
raspberry-home-monitor --setup --plugin balay-dishwasher
```

Rules:

- **Always give `--plugin`.** Without it, the application runs the setup of all configured plugins at the same time, and the prompts mix.
- **Run the setup as the user of the service**, not with `sudo`. The setup writes to the store of the user that runs it. If you use another user, the service does not find the result.
- **Use the same configuration as the service.** The plugin must have all its variables. Give the `.env` file with `--env`.
- After the setup, restart the service.

Example, for a service that runs as `pi` with `/home/pi/.env`:

```sh
sudo -u pi raspberry-home-monitor --env /home/pi/.env --setup --plugin balay-dishwasher
```

The Philips TV also needs a pairing script before you can configure it. See [plugins.md](plugins.md#pairing-and-setup).

## Store

Some plugins keep data between runs: tokens, a pairing certificate or a cursor. The application keeps this data in a JSON file:

```text
~/.config/raspberry-home-monitor-nodejs/config.json
```

The file is in the home folder of the user that runs the application. If `XDG_CONFIG_HOME` is set, the folder is `$XDG_CONFIG_HOME/raspberry-home-monitor-nodejs/`.

The file has one key for each plugin class:

| Key | Plugin | Data |
| --- | --- | --- |
| `BalayDishwasher` | `balay-dishwasher` | OAuth tokens |
| `PhilipsTV` | `philips-tv` | Client certificate and key of the Android TV Remote pairing |
| `PlexMediaServer` | `plex-media-server` | Cursor of the watch history |
| `Resideo` | `resideo` | Access token |
| `Aftershow` | (Aftershow integration) | Events that are not sent yet |

> **Warning:** The file contains secrets. Do not share it.

### Clear the store

```sh
raspberry-home-monitor --clear-store --plugin balay-dishwasher
```

- **Always give `--plugin`.** Without it, the command clears the store of all configured plugins: tokens, pairings and the Plex cursor.
- The plugin must have all its variables, as for the setup.
- The command does not clear the `Aftershow` key.

After you clear the store:

| Plugin | Result |
| --- | --- |
| `balay-dishwasher` | Run the setup again. |
| `philips-tv` | `current_app` stops until you run the setup again. |
| `plex-media-server` | The next run reads the watch history of the last 24 hours again. |
| `resideo` | The next run gets a new token. |

## Dry run

With `--dry-run`, the application collects the data, but does not send it.

| Item | In dry-run mode |
| --- | --- |
| Datadog | Not sent. `DD_API_KEY` is not necessary. With `LOG_LEVEL=7`, the console shows the logs. |
| Aftershow | Not sent. The queue is not written to the store. |
| Plex cursor | Does not move. |
| Plugin requests | Sent as usual. The plugins read the devices and the APIs. |
| Tokens | Written as usual. For example, a refreshed token goes to the store. |

Use it to test a configuration or a plugin:

```sh
raspberry-home-monitor --dry-run --plugin philips-hue
```

To see the records, set `LOG_LEVEL=7` in the `.env` file.

## Logs

The application writes its logs to the console. The service sends the console to journald:

```sh
sudo journalctl -u raspberry-home-monitor -f            # follow
sudo journalctl -u raspberry-home-monitor --since today  # today
```

`LOG_LEVEL` sets what the console shows. The warnings and the errors also go to Datadog, with the `plugin:<slug>` tag. See [integrations.md](integrations.md#application-logs).

After each flush, the console shows the number of sent logs and a Datadog Live Tail link.

## Updates

### Automatic updates

The installer enables a systemd timer that checks for updates each day:

| Unit | Setting |
| --- | --- |
| `raspberry-home-monitor-update.timer` | `OnCalendar=daily`, with a random delay of up to 1 hour. `Persistent=true`: if the machine was off, the check runs at the next boot. |
| `raspberry-home-monitor-update.service` | Runs `/usr/local/bin/raspberry-home-monitor --update --yes` as root. |

When a later release exists, the update:

1. downloads the installer of this release (not of `main`);
2. installs the new version (see [Quick install](#quick-install));
3. restarts the service, if it was running;
4. makes sure that the service runs for 5 seconds without a restart.

If the service does not start correctly, the installer restores the previous version and restarts it.

The update does not change your service unit. It also does not change a timer that already exists, so your schedule stays.

```sh
sudo systemctl status raspberry-home-monitor-update.timer    # next check
sudo journalctl -u raspberry-home-monitor-update             # update logs
sudo systemctl start raspberry-home-monitor-update.service   # check now
sudo systemctl edit raspberry-home-monitor-update.timer      # change the schedule
sudo systemctl disable --now raspberry-home-monitor-update.timer  # stop the automatic updates
```

### Manual update

```sh
raspberry-home-monitor --update
```

1. The command compares the version with the latest GitHub release. If the version is the latest, it stops.
2. It shows the update command and asks for a confirmation.
3. It runs the installer of the new release, with `sudo` if you are not root.

Use `--update --yes` to update without a confirmation.

### Release notes

See [CHANGELOG.md](../CHANGELOG.md) or [GitHub Releases](https://github.com/thomas-lebeau/resideo/releases).

## Troubleshooting

### A plugin does not run

**Symptom:** an error such as `HUE_HOST is not set` at the start, and no data for the plugin.

**Cause:** a required variable is not set, or is empty.

**Solution:**

1. Check the variables of the plugin in [plugins.md](plugins.md).
2. Make sure that the service reads the correct file: `EnvironmentFile=` in the service unit.
3. Restart the service. The application checks the variables again only after a restart.

### Bluetooth errors

**Symptom:** `Error: Cannot start scanning, state is unsupported`, or a timeout when the Bluetooth adapter powers on. Only the `thermobeacon` plugin uses Bluetooth.

**Solution:**

1. Make sure that the machine has a Bluetooth adapter and that it is on: `bluetoothctl show`.
2. Make sure that the service unit has the capabilities:

   ```ini
   AmbientCapabilities=CAP_NET_RAW CAP_NET_ADMIN
   CapabilityBoundingSet=CAP_NET_RAW CAP_NET_ADMIN
   ```

   To get the latest service unit:

   ```sh
   curl -fsSL https://raw.githubusercontent.com/thomas-lebeau/resideo/main/scripts/raspberry-home-monitor.service -o /tmp/raspberry-home-monitor.service
   sudo cp /tmp/raspberry-home-monitor.service /etc/systemd/system/
   sudo systemctl daemon-reload
   sudo systemctl restart raspberry-home-monitor
   ```

   Then set `User=` and `EnvironmentFile=` again.

3. When you run the command yourself (not as a service), give the capabilities to Node.js:

   ```sh
   sudo setcap cap_net_raw,cap_net_admin+eip "$(readlink -f "$(which node)")"
   ```

### Authentication errors

**Symptom:** a plugin with a setup fails with an authentication error, for example `balay-dishwasher`.

**Solution:** clear the store of the plugin, then do the setup again, as the user of the service:

```sh
raspberry-home-monitor --clear-store --plugin balay-dishwasher
raspberry-home-monitor --setup --plugin balay-dishwasher
```

For `resideo`, no action is necessary: the plugin gets a new token in the next run. If the error continues, check `HW_API_KEY` and `HW_API_SECRET`.

### DHT22 errors

**Symptom:** a warning for a DHT22 sensor, and no data for it.

**Solution:**

- Make sure that the pin numbers in `DHT22_SENSORS` are GPIO numbers (BCM), not the physical pin numbers.
- Make sure that the user of the service has access to the GPIO. On Raspberry Pi OS, add the user to the `gpio` group: `sudo usermod -aG gpio pi`, then restart the service.
- A DHT22 sensor sometimes gives no value. One warning from time to time is normal.

### The service does not start: node not found

**Symptom:** `journalctl` shows `/usr/bin/env: 'node': No such file or directory`.

**Cause:** the binary is a Node.js script. systemd does not read your shell profile, so a Node.js from `nvm` is not in its `PATH`.

**Solution:** install Node.js for the system, for example from your distribution or from NodeSource, so that `node` is in `/usr/bin` or `/usr/local/bin`.

### "Previous run is still in progress"

**Symptom:** the warning `⏳ Previous run of <slug> is still in progress, skipping`.

**Cause:** the previous run of the plugin did not finish in 1 minute. The application does not start a second run of the same plugin at the same time.

**Solution:** one warning is not a problem. If it repeats, the device or the API is slow or does not answer. Check the network and the device.

### No data in Datadog

1. Check the logs of the service. After each flush, the console shows `✅ Sent N logs to Datadog`, or an error.
2. Check `DD_SITE`. It must be the site of your Datadog account.
3. Check `DD_API_KEY`. An invalid key gives an HTTP 403 error, and the logs are dropped.
4. When Datadog is not available, the application keeps up to 10,000 logs in memory and sends them later. See [integrations.md](integrations.md#queue-and-retries).
5. The log index keeps only 0.1% of the records. Use Live Tail or the metrics to see all of them. See [integrations.md](integrations.md#log-index).

## Development

### Requirements

- Node.js `^22.18.0 || >=23.6.0`. Node.js runs the `.mts` files directly, with type stripping. The exact version is in `.nvmrc` and in the `volta` field of `package.json`.
- Run `nvm use`, or use Volta.

The release binary is different: `npm run build` makes a bundle for Node.js 18.

### Install

```sh
git clone https://github.com/thomas-lebeau/resideo.git
cd resideo
npm install
cp .env.example .env   # then set your values
```

### Run

```sh
npm run dev                                      # all plugins
npm run dev -- --plugin resideo                  # one plugin
npm run dev -- --plugin resideo --dry-run        # one plugin, no data sent
npm run dev -- --setup --plugin balay-dishwasher # setup
```

Set `LOG_LEVEL=7` in `.env` to see the debug messages and, in dry-run mode, the records.

### Check

| Command | What it does |
| --- | --- |
| `npm run lint` | ESLint. |
| `npm run typecheck` | `tsc --noEmit`. |
| `npm test` | The unit tests (`src/**/*.test.mts`), with the Node.js test runner. |
| `npm run build` | Makes the bundle in `bin/raspberry-home-monitor`. |
| `scripts/smoke-test.sh` | Checks a release archive. |

The `ci` GitHub workflow runs lint, typecheck, tests, and the build and smoke test for each platform, on each push and pull request.

To write a plugin, see [writing-plugins.md](writing-plugins.md). For the development rules, see [AGENTS.md](../AGENTS.md).
