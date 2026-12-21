# Home Automation Monitor

A TypeScript-based home automation monitoring system with a plugin architecture that collects data from different sources and sends it as logs to [Datadog](https://www.datadoghq.com/). Metrics and dashboards are built from these logs with the Terraform configuration in [`terraform/`](terraform/).

| Plugin | Data |
| --- | --- |
| [Resideo/Honeywell](docs/plugins.md#resideo) | Thermostat state and setpoint, indoor and outdoor temperature |
| [Philips Hue](docs/plugins.md#philips-hue) | Lights, rooms, zones, buttons |
| [Philips TV](docs/plugins.md#philips-tv) | Power, volume, Ambilight, current app |
| [Plex Media Server](docs/plugins.md#plex-media-server) | Libraries, streams in progress, watch history |
| [ThermoBeacon](docs/plugins.md#thermobeacon) | Bluetooth temperature and humidity sensors |
| [DHT22](docs/plugins.md#dht22) | GPIO temperature and humidity sensors |
| [Balay Dishwasher](docs/plugins.md#balay-dishwasher) | Program, door, half load (Home Connect) |
| [Fast SpeedTest](docs/plugins.md#fast-speed-test) | Download speed |
| [Huawei Router](docs/plugins.md#huawei-router) | WAN connection, optical signal, LAN devices |
| [Transmission](docs/plugins.md#transmission) | Torrents, transfer speeds |
| [Home Monitor](docs/plugins.md#home-monitor) | Uptime of the monitor itself |

## Quick install

On a Linux machine with Node.js 18 or later and systemd (for example a Raspberry Pi):

```sh
curl -fsSL https://raw.githubusercontent.com/thomas-lebeau/resideo/main/scripts/install.sh | sudo bash
```

> **Note:** Read a script before you run it as root: [`scripts/install.sh`](scripts/install.sh).

The installer installs the binary in `/usr/local/bin`, the systemd service and a daily auto-update timer. See [docs/usage.md](docs/usage.md#install).

## Quick start

1. Create a `.env` file with your Datadog API key and the variables of the plugins you use (see [`.env.example`](.env.example) and [docs/plugins.md](docs/plugins.md)):

   ```sh
   DD_API_KEY=xxx
   DD_SITE=datadoghq.eu
   ENV=production
   HUE_HOST=192.168.1.100
   HUE_USERNAME=xxx
   ```

2. Test the configuration without sending data:

   ```sh
   raspberry-home-monitor --env ~/.env --dry-run
   ```

3. Set `User=` and `EnvironmentFile=` in `/etc/systemd/system/raspberry-home-monitor.service`, then start the service:

   ```sh
   sudo systemctl daemon-reload
   sudo systemctl enable --now raspberry-home-monitor
   sudo journalctl -u raspberry-home-monitor -f
   ```

A plugin runs only when all its variables are set. Some plugins need a one-time setup, for example `raspberry-home-monitor --setup --plugin balay-dishwasher`. See [docs/usage.md](docs/usage.md#setup).

## Documentation

| Page | Content |
| --- | --- |
| [Usage](docs/usage.md) | Install, configuration, command-line options, setup, store, updates, troubleshooting, development |
| [Plugins](docs/plugins.md) | Each plugin, its variables and the properties of its records |
| [Integrations](docs/integrations.md) | Datadog (log format, metrics, dashboards) and Aftershow |
| [Writing plugins](docs/writing-plugins.md) | How to write a plugin, and the naming conventions |

## Contributing

Contributions are welcome. Before opening a pull request:

1. Run `npm run lint`, `npm run typecheck` and `npm test`
2. Use `<type>: <description>` commit messages (e.g., `fix: handle missing sensor data`), one logical change per commit
3. Document any new plugin or environment variable in [docs/plugins.md](docs/plugins.md)

See [AGENTS.md](AGENTS.md) for development conventions and an overview of the architecture, and [docs/writing-plugins.md](docs/writing-plugins.md) to write a plugin.

## Changelog

See [CHANGELOG.md](CHANGELOG.md) or [GitHub Releases](https://github.com/thomas-lebeau/resideo/releases).

## License

MIT License - see [LICENSE](LICENSE) for details.
