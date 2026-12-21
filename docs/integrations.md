# Integrations

An integration receives the records of the plugins and sends them to an external service. There are two integrations:

| Integration | Source file | Receives | Required |
| --- | --- | --- | --- |
| [Datadog](#datadog) | `src/utils/Datadog.mts` | All records, and the warnings and errors of the application | Yes |
| [Aftershow](#aftershow) | `src/utils/Aftershow.mts` | Only the `plex-history` records | No |

This page also describes the Datadog resources that use the logs: the [log-based metrics](#metrics), the [Datadog dashboard](#datadog-dashboard), the [log index](#log-index) and the [web dashboard](#web-dashboard).

## Contents

- [How records go to the integrations](#how-records-go-to-the-integrations)
- [Datadog](#datadog)
  - [Configuration](#datadog-configuration)
  - [Log format](#log-format)
  - [Application logs](#application-logs)
  - [Queue and retries](#queue-and-retries)
  - [Dry run](#datadog-dry-run)
  - [Metrics](#metrics)
  - [Add metrics for a new plugin](#add-metrics-for-a-new-plugin)
  - [Datadog dashboard](#datadog-dashboard)
  - [Log index](#log-index)
  - [Web dashboard](#web-dashboard)
- [Aftershow](#aftershow)
  - [Configuration](#aftershow-configuration)
  - [Which records it forwards](#which-records-it-forwards)
  - [Request format](#request-format)
  - [Queue, persistence and retries](#queue-persistence-and-retries)
  - [Delivery guarantee](#delivery-guarantee)
  - [Dry run](#aftershow-dry-run)
  - [Forward other records](#forward-other-records)

## How records go to the integrations

The main loop (`src/main.mts`) does these steps in each cycle:

1. It runs each plugin. When a plugin returns data, the loop:
   1. gives the data to the Datadog integration (`datadog.send()`);
   2. gives the data to the Aftershow integration (`aftershow.send()`);
   3. calls `commit()` on the plugin.
2. When all plugins are done, it flushes the two integrations in parallel (`flushIntegrations()`).

```mermaid
sequenceDiagram
    participant Loop as Main loop
    participant Plugin
    participant DD as Datadog integration
    participant AS as Aftershow integration
    Loop->>Plugin: run()
    Plugin-->>Loop: records
    Loop->>DD: send(slug, records)
    Loop->>AS: send(slug, records)
    Loop->>Plugin: commit()
    Note over Loop: All plugins are done
    par
        Loop->>DD: flush()
    and
        Loop->>AS: flush()
    end
```

`send()` only puts the records in a queue. It does not send a request. `flush()` sends the queue.

The loop also flushes the integrations:

- when the process stops (`SIGTERM`, `SIGINT`), after `stop()` on each plugin;
- when the process fails with an error. In this case, the flush can take 5 seconds at most.

If `aftershow.send()` or `commit()` throws an error, the loop writes the error to the log. The records are already in the Datadog queue.

---

## Datadog

The Datadog integration sends each record as one log to the [Datadog Logs API](https://docs.datadoghq.com/api/latest/logs/#send-logs). Datadog then makes [metrics](#metrics) from the logs.

### Datadog configuration

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `DD_API_KEY` | Yes, except with `--dry-run` | | A Datadog API key. |
| `DD_SITE` | No | `datadoghq.com` | The [Datadog site](https://docs.datadoghq.com/getting_started/site/), for example `datadoghq.eu` or `us5.datadoghq.com`. |
| `ENV` | No | `dev` | The value of the `env` tag. Use `production` on the Raspberry Pi. |

The application stops at the start if `DD_API_KEY` is not set, except in dry-run mode. The `--help`, `--version`, `--list-plugins`, `--update`, `--setup` and `--clear-store` commands do not send logs, so they do not need the key.

The integration sends the logs to `https://http-intake.logs.<DD_SITE>/api/v2/logs`.

### Log format

The integration converts each record into a log:

1. It starts with the properties of the record.
2. It adds the common attributes. They replace the properties of the record that have the same name.
3. It sets `timestamp`, if the record does not have one.

| Attribute | Value | Example |
| --- | --- | --- |
| `ddsource` | `NodeJS` | |
| `ddtags` | `version:<version>,env:<ENV>,plugin:<slug>` | `version:4.3.0,env:production,plugin:philips-hue` |
| `host` | The host name of the machine | `raspberrypi` |
| `service` | The package name | `raspberry-home-monitor` |
| `node_version` | The Node.js version | `v22.11.0` |
| `git.commit.sha` | The commit of the build | |
| `git.repository_url` | The repository URL | |
| `logger.name` | The plugin slug | `philips-hue` |
| `timestamp` | The `timestamp` of the record, or the current time, in epoch milliseconds | `1766300000000` |

Example: the `home-monitor` plugin returns this record:

```json
{ "type": "home-monitor", "name": "Home Monitor", "uptime": 3600 }
```

Datadog receives this log:

```json
{
  "type": "home-monitor",
  "name": "Home Monitor",
  "uptime": 3600,
  "ddsource": "NodeJS",
  "node_version": "v22.11.0",
  "host": "raspberrypi",
  "service": "raspberry-home-monitor",
  "git": {
    "commit": { "sha": "339d485…" },
    "repository_url": "https://github.com/thomas-lebeau/resideo"
  },
  "ddtags": "version:4.3.0,env:production,plugin:home-monitor",
  "timestamp": 1766300000000,
  "logger": { "name": "home-monitor" }
}
```

How the integration converts the value that `run()` returns:

| Value | Result |
| --- | --- |
| An object | One log. |
| An array | One log for each item. |
| `undefined`, `null` or `""` | No log. |
| An `Error` | One log with `status: "error"`, `message` and an `error` object (`type`, `message`, `stack`, `causes`, `code`). `causes` contains up to 10 levels of `error.cause`. |
| A string, number or boolean | One log with `message` set to the value. |

The tag value `plugin:<slug>` is also the `plugin` tag of the [metrics](#metrics). For the property names that you must not use, see [Reserved names](writing-plugins.md#reserved-names).

### Application logs

The logger (`src/utils/Loggers.mts`) writes all messages to the console. It also sends some messages to Datadog:

| Method | Console | Datadog |
| --- | --- | --- |
| `logger.debug()` | When `LOG_LEVEL` is `7` | No |
| `logger.info()` | When `LOG_LEVEL` is `6` or more (default) | No |
| `logger.warn()` | When `LOG_LEVEL` is `4` or more | Yes, as `{ ...payload, level: "warn", message }` |
| `logger.error()` | When `LOG_LEVEL` is `3` or more | Yes, as an `Error` log (see the table above) |
| `logger.prompt()` | Always | No |

`LOG_LEVEL` changes only the console output. It does not change what goes to Datadog.

The logger of a plugin uses the plugin slug as its name. Thus, the warnings and errors of a plugin have the `plugin:<slug>` tag and `logger.name: <slug>`, like its records. When `run()` throws an error, the main loop sends the error with the logger of the plugin. These logs have `status: error`, and the [`error.rate`](#metrics) metric counts them.

The Datadog integration has its own logger, which never sends to Datadog. Thus, a failed flush cannot add more logs to the queue. See [AGENTS.md](../AGENTS.md#logger--datadog-circular-import).

### Queue and retries

The integration keeps the logs in a queue in memory. It sends the queue in each flush, at the end of each cycle.

| Limit | Value | Reason |
| --- | --- | --- |
| Queue size | 10,000 logs | About 8 hours of logs, at about 20 logs each minute |
| Logs per request | 1,000 | Limit of the Datadog intake |
| Request size | 5,000,000 bytes, not compressed | Limit of the Datadog intake |
| Request timeout | 30 seconds | A full request of 5 MB can be slow on a home connection |

A flush does these steps:

1. If the queue was full since the last flush, it writes a warning with the number of dropped logs.
2. It removes all logs from the queue.
3. It splits the logs into requests that obey the limits.
4. It sends the requests one after the other.

The result of each request:

| Result | Action |
| --- | --- |
| HTTP 2xx | The logs are sent. The console shows a Live Tail link for the request. |
| Network error or timeout | The integration puts this request and the next ones back at the front of the queue, and stops the flush. The next flush sends them again. |
| HTTP 5xx, 408 or 429 | Same as a network error. |
| Other HTTP 4xx | The integration drops the logs of this request and writes an error. A retry would fail in the same way. It continues with the next request. |
| `DD_API_KEY` not set | The integration keeps all logs in the queue and writes a warning. |

When the queue has more than 10,000 logs, the integration removes the oldest logs.

The queue is not persisted. If the process stops while Datadog is not available, the logs in the queue are lost. The flush at shutdown tries to send them first.

### Datadog dry run

With `--dry-run`:

- the application does not need `DD_API_KEY`;
- a flush writes the logs to the console at the debug level (`LOG_LEVEL=7`) and removes them from the queue. It sends nothing.

To see the logs that a plugin makes, set `LOG_LEVEL=7` in `.env`, then run:

```sh
npm run dev -- --dry-run --plugin home-monitor
```

> **Note:** The values of `.env` replace the values of the shell. Thus, `LOG_LEVEL=7 npm run dev` has no effect when `.env` sets `LOG_LEVEL`.

### Metrics

The Terraform configuration in `terraform/` makes [log-based metrics](https://docs.datadoghq.com/logs/log_configuration/logs_to_metrics/) from the logs. Datadog calculates these metrics from all received logs, also the logs that the [log index](#log-index) does not keep.

All metric names start with `raspberry_home_monitor.`. The table shows the names without this prefix.

Most metrics have these tags:

| Tag | Source attribute |
| --- | --- |
| `name` | `@name` |
| `type` | `@type` |
| `env` | `env` (from `ddtags`) |
| `host` | `host` |
| `plugin` | `@logger.name` |

The `plex.sessions.*` and `plex.watches` metrics use only `env` and `host`, plus their own tags. Each episode has a different name, so a `name` tag would make too many series.

| Metric | Type | Logs | Value | Unit | More tags |
| --- | --- | --- | --- | --- | --- |
| `temperature` | Distribution | All logs with `@temperature` | `@temperature` | °C | |
| `humidity` | Distribution | All logs with `@humidity` | `@humidity` | % | |
| `battery_level` | Distribution | All logs with `@battery_level` | `@battery_level` | % | |
| `rssi` | Distribution | All logs with `@rssi` | `@rssi` | dBm | |
| `thermostat.target_temperature` | Distribution | `@type:thermostat` | `@target` | °C | |
| `thermostat.state` | Distribution | `@type:thermostat` | `@state` | 0/1 | |
| `thermostat.operation_mode` | Distribution | `@type:thermostat` | `@operation_mode` | 0/1 | |
| `light.state` | Distribution | `@type:light` | `@state` | 0/1 | |
| `light.brightness` | Distribution | `@type:light` with `@brightness` | `@brightness` | % | |
| `light.color_temperature` | Distribution | `@type:light` with `@color_temperature` | `@color_temperature` | Mirek | |
| `button.events` | Count | `@type:button` with `@event` | Number of logs | | `event_type` |
| `internet.speed` | Distribution | `@type:speedtest` with `@speed` | `@speed` | Bits per second | |
| `plex.movies` | Distribution | `@type:movie-library` with `@count` | `@count` | | |
| `plex.shows` | Distribution | `@type:show-library` with `@count` | `@count` | | |
| `plex.episodes` | Distribution | `@type:show-library` with `@episodeCount` | `@episodeCount` | | |
| `plex.sessions.active_streams` | Count | `@type:plex-session` | Number of logs | | `decision`, `location`, `state`, `relayed`, `hw_accelerated` |
| `plex.sessions.bandwidth_kbps` | Distribution | `@type:plex-session` with `@stream.bandwidthKbps` | `@stream.bandwidthKbps` | Kilobits per second | `location` |
| `plex.sessions.transcode_speed` | Distribution | `@type:plex-session` with `@stream.transcode.speed` | `@stream.transcode.speed` | Ratio | `hw_accelerated` |
| `plex.watches` | Count | `@type:plex-history` | Number of logs | | `media_type`, `user` |
| `error.rate` | Count | `status:error` | Number of logs | | |
| `event.count` | Count | All logs | Number of logs | | `status`, `version` |
| `transmission.<property>` | Distribution | `@type:transmission` | `@<property>` | See [transmission](plugins.md#transmission) | |
| `wan.state` | Distribution | `@type:wan_connection` | `@state` | 0/1 | `ip_address` |
| `wan.uptime` | Distribution | `@type:wan_connection` | `@uptime` | Seconds | `ip_address` |
| `wan.bytes_received` | Distribution | `@type:wan_connection` | `@bytes_received` | Bytes | `ip_address` |
| `wan.bytes_sent` | Distribution | `@type:wan_connection` | `@bytes_sent` | Bytes | `ip_address` |
| `wan.optical_rx_power` | Distribution | `@type:wan_connection` with `@optical_rx_power_dbm` | `@optical_rx_power_dbm` | dBm | `pon_mode`, `pon_status` |
| `dishwasher.state` | Distribution | `@type:dishwasher` | `@state` | 0/1 | `active_program`, `half_load` |
| `dishwasher.door_state` | Distribution | `@type:dishwasher` | `@door_state` | 0/1 | |
| `tv.state` | Distribution | `@type:philips_tv` | `@state` | 0/1 | `power_state`, `current_app` |
| `tv.volume` | Distribution | `@type:philips_tv` with `@volume` | `@volume` | | |
| `tv.muted` | Distribution | `@type:philips_tv` with `@muted` | `@muted` | Boolean | |
| `home_monitor.uptime` | Distribution | `@type:home-monitor` with `@uptime` | `@uptime` | Seconds | |

The `transmission.<property>` metrics exist for these properties: `active_torrent_count`, `paused_torrent_count`, `torrent_count`, `upload_speed`, `download_speed`, `total_downloaded`, `total_uploaded`, `total_files_added`, `total_session_count`, `total_seconds_active`.

All filters also contain `service:raspberry-home-monitor`.

These record types have no metric: `light_group`, `lan_device`, `music-library` and `photo-library`. You can search them in the Logs Explorer.

#### Apply the Terraform configuration

The configuration uses these variables:

| Variable | Default | Description |
| --- | --- | --- |
| `datadog_api_key` | | A Datadog API key. |
| `datadog_app_key` | | A Datadog application key. |
| `datadog_api_url` | `https://api.datadoghq.eu` | The API URL of your Datadog site, for example `https://api.datadoghq.com`. |
| `service_name` | `raspberry-home-monitor` | Must be the same as the `name` in `package.json`, because it is the `service` of the logs. |

```sh
cd terraform
cp terraform.tfvars.example terraform.tfvars   # then set the keys
terraform init
terraform plan
terraform apply
```

> **Note:** The Datadog site of Terraform (`datadog_api_url`) and of the application (`DD_SITE`) must be the same.

### Add metrics for a new plugin

A new plugin sends its records as logs. It does not need a metric. Add a metric only when you want a graph, a monitor or a dashboard tile.

1. **Use the generic metrics when you can.** A record with `temperature`, `humidity`, `battery_level` or `rssi` is already in the generic metrics, for all types. Use the same property names and units. See [Generic metrics](writing-plugins.md#generic-metrics).
2. **Choose the metric name.** Use `raspberry_home_monitor.<domain>.<property>`, in snake_case, for example `dishwasher.door_state`. Use a short domain, not the plugin slug.
3. **Add a `datadog_logs_metric` resource** in `terraform/metrics.tf`:
   - Filter on the record type: `service:${var.service_name} @type:<type>`.
   - Add `@<property>:*` to the filter when the property is optional. Otherwise, the logs without the property can give wrong values.
   - Use `distribution` with `path = "@<property>"` for a value. Use `count` to count logs, for example events.
   - Add the common tags with the `dynamic "group_by"` block, like the other metrics.
   - Add a tag only for a property with few values, for example a state or a mode. Never add a tag for a value that changes a lot, for example a title or an ID. See [Cardinality](writing-plugins.md#cardinality).
4. **Add a `datadog_metric_metadata` resource** with the unit and a description. See [the units of Datadog](https://docs.datadoghq.com/metrics/units/).
5. **For many numeric properties of one type**, use `for_each`, like `transmission_metrics` and `wan_metrics`.
6. **Apply** the configuration with `terraform plan` and `terraform apply`.
7. **Update the documentation:** the metrics table on this page, and the metrics of the record in [plugins.md](plugins.md).

Example, for a hypothetical `air-purifier` record:

```hcl
resource "datadog_logs_metric" "air_purifier_fan_speed" {
  name = "${local.name}.air_purifier.fan_speed"
  filter {
    query = "service:${var.service_name} @type:air-purifier"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@fan_speed"
  }

  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

resource "datadog_metric_metadata" "air_purifier_fan_speed_metadata" {
  metric      = datadog_logs_metric.air_purifier_fan_speed.name
  short_name  = "Fan speed"
  description = "Fan speed of the air purifier"
  unit        = "percent"
}
```

> **Note:** A log-based metric starts at the time when you create it. Datadog does not calculate it for older logs.

A metric shows in the [web dashboard](#web-dashboard) only when you add it to `dashboard/src/queries.ts` and `dashboard/src/tiles.ts`.

### Datadog dashboard

The Datadog dashboard is in `terraform/dashboard.json`. The `datadog_dashboard_json` resource in `terraform/dashboard.tf` loads it.

To change the dashboard:

1. Edit the dashboard in the Datadog UI.
2. Export it with **Export dashboard JSON**, in the settings of the dashboard.
3. Replace the content of `terraform/dashboard.json` with the export.
4. Run `terraform apply`, or commit the file.

The dashboard uses the metric names as strings. If you add a widget for a new metric, add the metric resource to the `depends_on` list in `terraform/dashboard.tf`. Then Terraform makes the metric before the dashboard.

### Log index

`terraform/logs.tf` configures the `main` log index. It keeps all logs, except 99.9% of the `status:info` logs of the service. Thus, the index keeps:

- all errors and warnings;
- 0.1% of the records.

This keeps the cost of the index low. The exclusion filter does not change the [metrics](#metrics): Datadog makes them from all received logs. Live Tail also shows all logs.

A record has no `status` attribute, so its status is `info`. Datadog reads a `status` property as the log status. The `lan_device` records have `status: "Online"`, so their status is not `info` and the index keeps all of them.

### Web dashboard

The `dashboard/` folder contains a separate web application (Vite and React). It shows the metrics on a phone or a computer. It reads the metrics with the Datadog [timeseries query API](https://docs.datadoghq.com/api/latest/metrics/#query-timeseries-data-across-multiple-products).

| Item | Value |
| --- | --- |
| Sections | Climate, network, devices, health |
| Queries | `dashboard/src/queries.ts`. The browser sends only a section and a range. The server runs only the queries in this file. |
| Tiles | `dashboard/src/tiles.ts`, tested by `dashboard/src/tiles.test.ts` |
| Server handler | `dashboard/server/handler.ts`, exposed as a Vercel function by `dashboard/api/query.ts` |
| Mock data | When the keys are not set, the handler returns generated data |
| Deployment | The `Dashboard` GitHub workflow deploys to Vercel when `dashboard/` changes on `main` |

Environment variables of the handler:

| Variable | Description |
| --- | --- |
| `DD_API_KEY` | A Datadog API key. |
| `DD_APP_KEY` | A Datadog application key with the `timeseries_query` scope. |
| `DD_SITE` | The Datadog site, for example `datadoghq.eu`. |
| `DD_QUERY_SCOPE` | Optional. A tag scope for all queries, for example `env:production`. Default: `*`. |

To run it, to add a tile and to deploy it, see [dashboard/README.md](../dashboard/README.md).

> **Note:** The deployment has no access protection. Anyone with the URL can see the data.

---

## Aftershow

The Aftershow integration sends the Plex watch history to an Aftershow service. Aftershow is an external service that keeps a history of the movies and episodes that you watched. The integration is optional.

### Aftershow configuration

| Variable | Description |
| --- | --- |
| `AFTERSHOW_URL` | The full URL of the ingestion endpoint. The integration sends `POST` requests to this URL. |
| `AFTERSHOW_API_KEY` | The shared secret. The integration sends it as a bearer token. |

- The integration is enabled only when both variables are set and are not empty.
- When only one variable is set, the integration writes a warning one time, and does nothing.
- The integration needs the [`plex-media-server`](plugins.md#plex-media-server) plugin. Without it, there are no records to forward.

### Which records it forwards

The integration receives the data of all plugins, but it keeps only the records that obey all these rules (`isPlexHistoryEvent()`):

- `type` is `plex-history`;
- `eventId` is a string;
- `occurredAt` is a string;
- the record has a `show` object and an `episode` object, or a `movie` object.

It ignores all other records. It does not forward the `plex-session` records or the library records.

The integration forwards the record as the plugin made it. It does not add the Datadog attributes. For the properties, see [`plex-history`](plugins.md#record-plex-history).

### Request format

```http
POST <AFTERSHOW_URL>
Content-Type: application/json
Authorization: Bearer <AFTERSHOW_API_KEY>

{
  "source": "resideo",
  "events": [
    {
      "type": "plex-history",
      "mediaType": "episode",
      "name": "Breaking Bad - S01E01 - Pilot",
      "plexVersion": "1.41.0.8992",
      "serverMachineIdentifier": "abc123",
      "eventId": "history:abc123:4567",
      "occurredAt": "2026-12-20T21:30:00.000Z",
      "user": { "id": "1", "name": "alice" },
      "playback": { "durationMs": 3480000, "viewedAt": "2026-12-20T21:30:00.000Z" },
      "show": { "title": "Breaking Bad", "year": 2008, "externalIds": { "imdb": "tt0903747", "tvdb": 81189, "guids": ["imdb://tt0903747", "tvdb://81189"] } },
      "episode": { "title": "Pilot", "season": 1, "episode": 1, "externalIds": { "guids": [] } }
    }
  ]
}
```

- A request contains 50 events at most.
- The request timeout is 15 seconds.
- The receiver must use `eventId` to find duplicates. See [Delivery guarantee](#delivery-guarantee).

### Queue, persistence and retries

The integration keeps the events in a queue.

| Limit | Value |
| --- | --- |
| Queue size | 1,000 events |
| Events per request | 50 |
| Request timeout | 15 seconds |

**Queue:**

- When an event with the same `eventId` is already in the queue, the new event replaces it.
- When the queue has more than 1,000 events, the integration removes the oldest events. The next flush writes a warning with the number of dropped events.

**Persistence:** the integration writes the queue to the [store](usage.md#store), with the key `Aftershow`:

```json
{ "Aftershow": { "pendingEvents": "[{\"type\":\"plex-history\",…}]" } }
```

- It writes the queue after it adds events, and after each sent request.
- It clears the key when the queue is empty.
- At the start, it reads the key and puts the events back in the queue. If the value is not valid JSON, it clears the key.
- Events that are in a request are also in the persisted queue. Thus, a crash during a request does not lose them.

**Flush:** the flush sends the events in requests of 50, one after the other. Only one flush runs at a time. A second flush waits for the first one.

| Result | Action |
| --- | --- |
| HTTP 2xx | The events of the request are sent. The integration removes them from the persisted queue. |
| Network error or timeout | The integration puts all unsent events back in the queue, writes an error and stops the flush. The next flush sends them again. |
| HTTP 5xx, 408 or 429 | Same as a network error. |
| Other HTTP status | The integration drops the events of this request, writes an error and continues. |

### Delivery guarantee

The integration delivers each event **at least one time**:

1. The `plex-media-server` plugin reads the new history entries in `run()`. It does not move its cursor yet.
2. The main loop gives the records to the integration. The integration writes them to the store.
3. The main loop calls `commit()`. The plugin moves its cursor.

If the process stops before step 3, the plugin reads the same entries again in the next run. The integration replaces the duplicates in its queue. If the process stops after step 2, the events are in the store, and the integration sends them after the restart.

An event can arrive more than one time, for example when a request times out after the server received it. The receiver must ignore an event with an `eventId` that it already has.

> **Note:** The main loop calls `commit()` also when Aftershow is not enabled. Then the cursor moves, and the history entries go only to Datadog.

For more information about `commit()`, see [Cursors and the commit() hook](writing-plugins.md#cursors-and-the-commit-hook).

### Aftershow dry run

With `--dry-run`:

- the integration does not write the queue to the store;
- a flush writes the events to the console at the debug level and removes them from the queue. It sends nothing.

The `plex-media-server` plugin also does not move its cursor in dry-run mode. Thus, a dry run does not change the next real run.

### Forward other records

The integration forwards only `plex-history` records. It has no generic option to forward other records. To forward another record type:

1. Add a type guard like `isPlexHistoryEvent()` in `src/utils/Aftershow.mts`.
2. Use it in `send()` and in `loadPersistedQueue()`.
3. Make sure that each record has a stable `eventId`, because the queue uses it to find duplicates.
4. If the records come from a cursor, move the cursor in `commit()`, not in `run()`.
5. Add tests in `src/utils/Aftershow.test.mts`.
