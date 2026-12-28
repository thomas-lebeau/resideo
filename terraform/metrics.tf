locals {
  # metric prefix
  name = "raspberry_home_monitor"

  # Common group_by configurations - applied to all metrics
  common_group_by = {
    name = {
      path     = "@name"
      tag_name = "name"
    }
    type = {
      path     = "@type"
      tag_name = "type"
    }
    env = {
      path     = "env"
      tag_name = "env"
    }
    host = {
      path     = "host"
      tag_name = "host"
    }
    plugin = {
      path     = "@logger.name"
      tag_name = "plugin"
    }
  }
}

# Temperature Metrics
resource "datadog_logs_metric" "temperature_readings" {
  name = "${local.name}.temperature"
  filter {
    query = "service:${var.service_name} @temperature:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@temperature"
    include_percentiles = true
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Humidity Metrics
resource "datadog_logs_metric" "humidity_readings" {
  name = "${local.name}.humidity"
  filter {
    query = "service:${var.service_name} @humidity:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@humidity"
    include_percentiles = true
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Battery Level Metrics
resource "datadog_logs_metric" "battery_levels" {
  name = "${local.name}.battery_level"
  filter {
    query = "service:${var.service_name} @battery_level:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@battery_level"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# RSSI (Signal Strength) Metrics
resource "datadog_logs_metric" "rssi" {
  name = "${local.name}.rssi"
  filter {
    query = "service:${var.service_name} @rssi:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@rssi"
    include_percentiles = true
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Thermostat Metrics
resource "datadog_logs_metric" "thermostat_target_temperature" {
  name = "${local.name}.thermostat.target_temperature"
  filter {
    query = "service:${var.service_name} @type:thermostat"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@target"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

resource "datadog_logs_metric" "thermostat_state" {
  name = "${local.name}.thermostat.state"
  filter {
    query = "service:${var.service_name} @type:thermostat"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@state"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

resource "datadog_logs_metric" "thermostat_operation_mode" {
  name = "${local.name}.thermostat.operation_mode"
  filter {
    query = "service:${var.service_name} @type:thermostat"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@operation_mode"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Light Metrics
resource "datadog_logs_metric" "light_state" {
  name = "${local.name}.light.state"
  filter {
    query = "service:${var.service_name} @type:light"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@state"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

resource "datadog_logs_metric" "light_brightness" {
  name = "${local.name}.light.brightness"
  filter {
    query = "service:${var.service_name} @type:light @brightness:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@brightness"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

resource "datadog_logs_metric" "light_color_temperature" {
  name = "${local.name}.light.color_temperature"
  filter {
    query = "service:${var.service_name} @type:light @color_temperature:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@color_temperature"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Button Events Counter
resource "datadog_logs_metric" "button_events" {
  name = "${local.name}.button.events"
  filter {
    query = "service:${var.service_name} @type:button @event:*"
  }
  compute {
    aggregation_type = "count"
  }

  # Apply all common group_by configurations plus event type
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }

  # Additional group_by for event type
  group_by {
    path     = "@event"
    tag_name = "event_type"
  }
}

# Network Performance Metrics
resource "datadog_logs_metric" "internet_speed" {
  name = "${local.name}.internet.speed"
  filter {
    query = "service:${var.service_name} @type:speedtest @speed:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@speed"
    include_percentiles = true
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Plex Media Library Metrics
resource "datadog_logs_metric" "plex_movie_count" {
  name = "${local.name}.plex.movies"
  filter {
    query = "service:${var.service_name} @type:movie-library @count:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@count"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

resource "datadog_logs_metric" "plex_show_count" {
  name = "${local.name}.plex.shows"
  filter {
    query = "service:${var.service_name} @type:show-library @count:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@count"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

resource "datadog_logs_metric" "plex_episode_count" {
  name = "${local.name}.plex.episodes"
  filter {
    query = "service:${var.service_name} @type:show-library @episodeCount:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@episodeCount"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Plex Active Stream Metrics (derived from plex-session; omits @name to keep cardinality low)
resource "datadog_logs_metric" "plex_active_streams" {
  name = "${local.name}.plex.sessions.active_streams"
  filter {
    query = "service:${var.service_name} @type:plex-session"
  }
  compute {
    aggregation_type = "count"
  }

  group_by {
    path     = "env"
    tag_name = "env"
  }
  group_by {
    path     = "host"
    tag_name = "host"
  }
  group_by {
    path     = "@stream.decision"
    tag_name = "decision"
  }
  group_by {
    path     = "@stream.location"
    tag_name = "location"
  }
  group_by {
    path     = "@player.state"
    tag_name = "state"
  }
  group_by {
    path     = "@player.relayed"
    tag_name = "relayed"
  }
  group_by {
    path     = "@stream.transcode.hwAccelerated"
    tag_name = "hw_accelerated"
  }
}

resource "datadog_logs_metric" "plex_stream_bandwidth" {
  name = "${local.name}.plex.sessions.bandwidth_kbps"
  filter {
    query = "service:${var.service_name} @type:plex-session @stream.bandwidthKbps:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@stream.bandwidthKbps"
  }

  group_by {
    path     = "env"
    tag_name = "env"
  }
  group_by {
    path     = "host"
    tag_name = "host"
  }
  group_by {
    path     = "@stream.location"
    tag_name = "location"
  }
}

resource "datadog_logs_metric" "plex_transcode_speed" {
  name = "${local.name}.plex.sessions.transcode_speed"
  filter {
    query = "service:${var.service_name} @type:plex-session @stream.transcode.speed:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@stream.transcode.speed"
  }

  group_by {
    path     = "env"
    tag_name = "env"
  }
  group_by {
    path     = "host"
    tag_name = "host"
  }
  group_by {
    path     = "@stream.transcode.hwAccelerated"
    tag_name = "hw_accelerated"
  }
}

# Plex Completed Watches (omits @name to keep cardinality low: only media_type x user)
resource "datadog_logs_metric" "plex_watches" {
  name = "${local.name}.plex.watches"
  filter {
    query = "service:${var.service_name} @type:plex-history"
  }
  compute {
    aggregation_type = "count"
  }

  group_by {
    path     = "env"
    tag_name = "env"
  }
  group_by {
    path     = "host"
    tag_name = "host"
  }
  group_by {
    path     = "@mediaType"
    tag_name = "media_type"
  }
  group_by {
    path     = "@user.name"
    tag_name = "user"
  }
}

# Error Rate Metrics
resource "datadog_logs_metric" "error_rate" {
  name = "${local.name}.error.rate"
  filter {
    query = "service:${var.service_name} status:error"
  }
  compute {
    aggregation_type = "count"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Event Count Metrics
resource "datadog_logs_metric" "event_count" {
  name = "${local.name}.event.count"
  filter {
    query = "service:${var.service_name}"
  }
  compute {
    aggregation_type = "count"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }

  group_by {
    path     = "@status"
    tag_name = "status"
  }

  group_by {
    path     = "version"
    tag_name = "version"
  }
}


# Transmission Metrics
resource "datadog_logs_metric" "transmission" {
  for_each = toset(["active_torrent_count", "paused_torrent_count", "torrent_count", "upload_speed", "download_speed", "total_downloaded", "total_uploaded", "total_files_added", "total_session_count", "total_seconds_active"])
  name = "${local.name}.transmission.${each.value}"
  filter {
    query = "service:${var.service_name} @type:transmission"
  }

  compute {
    aggregation_type = "distribution"
    path             = "@${each.value}"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Huawei Router WAN Connection Metrics
resource "datadog_logs_metric" "wan_connection" {
  for_each = toset(["state", "uptime", "bytes_received", "bytes_sent"])
  name = "${local.name}.wan.${each.value}"
  filter {
    query = "service:${var.service_name} @type:wan_connection"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@${each.value}"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }

  group_by {
    path     = "@ip_address"
    tag_name = "ip_address"
  }
}

# Huawei Router Optical Receive Power
resource "datadog_logs_metric" "wan_optical_rx_power" {
  name = "${local.name}.wan.optical_rx_power"
  filter {
    query = "service:${var.service_name} @type:wan_connection @optical_rx_power_dbm:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@optical_rx_power_dbm"
    include_percentiles = true
  }

  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }

  group_by {
    path     = "@pon_mode"
    tag_name = "pon_mode"
  }

  group_by {
    path     = "@pon_status"
    tag_name = "pon_status"
  }
}

# Balay Dishwasher Metrics
resource "datadog_logs_metric" "dishwasher_state" {
  name = "${local.name}.dishwasher.state"
  filter {
    query = "service:${var.service_name} @type:dishwasher"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@state"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }

  group_by {
    path     = "@active_program"
    tag_name = "active_program"
  }

  group_by {
    path     = "@half_load"
    tag_name = "half_load"
  }
}

resource "datadog_logs_metric" "dishwasher_door_state" {
  name = "${local.name}.dishwasher.door_state"
  filter {
    query = "service:${var.service_name} @type:dishwasher"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@door_state"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Philips TV Metrics
resource "datadog_logs_metric" "tv_state" {
  name = "${local.name}.tv.state"
  filter {
    query = "service:${var.service_name} @type:philips_tv"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@state"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }

  group_by {
    path     = "@power_state"
    tag_name = "power_state"
  }

  group_by {
    path     = "@current_app"
    tag_name = "current_app"
  }
}

resource "datadog_logs_metric" "tv_volume" {
  name = "${local.name}.tv.volume"
  filter {
    query = "service:${var.service_name} @type:philips_tv @volume:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@volume"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

resource "datadog_logs_metric" "tv_muted" {
  name = "${local.name}.tv.muted"
  filter {
    query = "service:${var.service_name} @type:philips_tv @muted:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@muted"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Smart Plug Metrics
resource "datadog_logs_metric" "smart_plug" {
  for_each = toset(["state", "power", "voltage", "current", "energy"])

  name = "${local.name}.smart_plug.${each.key}"
  filter {
    query = "service:${var.service_name} @type:smart-plug @${each.key}:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@${each.key}"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Ceiling Fan Metrics
resource "datadog_logs_metric" "fan" {
  for_each = toset(["state", "speed"])

  name = "${local.name}.fan.${each.key}"
  filter {
    query = "service:${var.service_name} @type:fan @${each.key}:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@${each.key}"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Home Monitor Metrics
resource "datadog_logs_metric" "home_monitor_uptime" {
  name = "${local.name}.home_monitor.uptime"
  filter {
    query = "service:${var.service_name} @type:home-monitor @uptime:*"
  }
  compute {
    aggregation_type = "distribution"
    path             = "@uptime"
  }

  # Apply all common group_by configurations
  dynamic "group_by" {
    for_each = local.common_group_by
    content {
      path     = group_by.value.path
      tag_name = group_by.value.tag_name
    }
  }
}

# Metric Metadata Configuration for Units
# see available units at https://docs.datadoghq.com/metrics/units/
resource "datadog_metric_metadata" "temperature_readings_metadata" {
  metric      = datadog_logs_metric.temperature_readings.name
  type        = "distribution"
  unit        = "degree celsius"
  description = "Temperature readings from sensors"
}

resource "datadog_metric_metadata" "humidity_readings_metadata" {
  metric      = datadog_logs_metric.humidity_readings.name
  type        = "distribution"
  unit        = "percent"
  description = "Humidity level readings from sensors"
}

resource "datadog_metric_metadata" "battery_levels_metadata" {
  metric      = datadog_logs_metric.battery_levels.name
  type        = "distribution"
  unit        = "percent"
  description = "Battery level percentage for devices"
}

resource "datadog_metric_metadata" "rssi_metadata" {
  metric      = datadog_logs_metric.rssi.name
  type        = "distribution"
  # using milliwatt as unit because datadog doesn't support decibel milliwatt
  unit        = "milliwatt"
  description = "Received Signal Strength Indicator (RSSI) for Bluetooth devices (in dBm)"
}

resource "datadog_metric_metadata" "wan_optical_rx_power_metadata" {
  metric      = datadog_logs_metric.wan_optical_rx_power.name
  type        = "distribution"
  description = "Received optical fibre signal power in dBm"
}

resource "datadog_metric_metadata" "thermostat_target_temperature_metadata" {
  metric      = datadog_logs_metric.thermostat_target_temperature.name
  type        = "distribution"
  unit        = "degree celsius"
  description = "Target temperature set on thermostat"
}

resource "datadog_metric_metadata" "thermostat_state_metadata" {
  metric      = datadog_logs_metric.thermostat_state.name
  type        = "distribution"
  description = "Current state of the thermostat (0=off, 1=auto)"
}

resource "datadog_metric_metadata" "thermostat_operation_mode_metadata" {
  metric      = datadog_logs_metric.thermostat_operation_mode.name
  type        = "distribution"
  description = "Thermostat operation mode (0=off, 1=heat)"
}

resource "datadog_metric_metadata" "light_state_metadata" {
  metric      = datadog_logs_metric.light_state.name
  type        = "distribution"
  description = "Light state (0=off, 1=on)"
}

resource "datadog_metric_metadata" "light_brightness_metadata" {
  metric      = datadog_logs_metric.light_brightness.name
  type        = "distribution"
  unit        = "percent"
  description = "Light brightness level"
}

resource "datadog_metric_metadata" "light_color_temperature_metadata" {
  metric      = datadog_logs_metric.light_color_temperature.name
  type        = "distribution"
  description = "Light color temperature in mirek"
}

resource "datadog_metric_metadata" "button_events_metadata" {
  metric      = datadog_logs_metric.button_events.name
  type        = "count"
  description = "Count of button press events"
}

resource "datadog_metric_metadata" "internet_speed_metadata" {
  metric      = datadog_logs_metric.internet_speed.name
  type        = "distribution"
  unit        = "bit"
  per_unit    = "second"
  description = "Internet connection speed"
}

resource "datadog_metric_metadata" "plex_movie_count_metadata" {
  metric      = datadog_logs_metric.plex_movie_count.name
  type        = "distribution"
  description = "Number of movies in Plex library"
}

resource "datadog_metric_metadata" "plex_show_count_metadata" {
  metric      = datadog_logs_metric.plex_show_count.name
  type        = "distribution"
  description = "Number of TV shows in Plex library"
}

resource "datadog_metric_metadata" "plex_episode_count_metadata" {
  metric      = datadog_logs_metric.plex_episode_count.name
  type        = "distribution"
  description = "Number of TV shows episodes in Plex library"
}

resource "datadog_metric_metadata" "plex_active_streams_metadata" {
  metric      = datadog_logs_metric.plex_active_streams.name
  type        = "count"
  description = "Active Plex playback streams sampled per minute, tagged by decision, location, player state, relayed, and hardware acceleration"
}

resource "datadog_metric_metadata" "plex_stream_bandwidth_metadata" {
  metric      = datadog_logs_metric.plex_stream_bandwidth.name
  type        = "distribution"
  unit        = "kilobit"
  per_unit    = "second"
  description = "Plex stream bandwidth in kbps, tagged by location (lan/wan)"
}

resource "datadog_metric_metadata" "plex_transcode_speed_metadata" {
  metric      = datadog_logs_metric.plex_transcode_speed.name
  type        = "distribution"
  description = "Plex transcode speed multiplier (< 1.0 indicates buffering risk)"
}

resource "datadog_metric_metadata" "plex_watches_metadata" {
  metric      = datadog_logs_metric.plex_watches.name
  type        = "count"
  description = "Count of completed Plex movie and episode watches"
}

resource "datadog_metric_metadata" "error_rate_metadata" {
  metric      = datadog_logs_metric.error_rate.name
  type        = "count"
  description = "Count of errors"
}

resource "datadog_metric_metadata" "event_count_metadata" {
  metric      = datadog_logs_metric.event_count.name
  type        = "count"
  description = "Count of events"
}

resource "datadog_metric_metadata" "transmission_active_torrent_count_metadata" {
  metric      = datadog_logs_metric.transmission["active_torrent_count"].name
  type        = "distribution"
  description = "Number of active torrents currently downloading or uploading"
}

resource "datadog_metric_metadata" "transmission_paused_torrent_count_metadata" {
  metric      = datadog_logs_metric.transmission["paused_torrent_count"].name
  type        = "distribution"
  description = "Number of paused torrents"
}

resource "datadog_metric_metadata" "transmission_torrent_count_metadata" {
  metric      = datadog_logs_metric.transmission["torrent_count"].name
  type        = "distribution"
  description = "Total number of torrents in Transmission"
}

resource "datadog_metric_metadata" "transmission_download_speed_metadata" {
  metric      = datadog_logs_metric.transmission["download_speed"].name
  type        = "distribution"
  unit        = "byte"
  per_unit    = "second"
  description = "Current download speed"
}

resource "datadog_metric_metadata" "transmission_upload_speed_metadata" {
  metric      = datadog_logs_metric.transmission["upload_speed"].name
  type        = "distribution"
  unit        = "byte"
  per_unit    = "second"
  description = "Current upload speed"
}

resource "datadog_metric_metadata" "transmission_total_downloaded_metadata" {
  metric      = datadog_logs_metric.transmission["total_downloaded"].name
  type        = "distribution"
  unit        = "byte"
  description = "Cumulative total bytes downloaded across all sessions"
}

resource "datadog_metric_metadata" "transmission_total_uploaded_metadata" {
  metric      = datadog_logs_metric.transmission["total_uploaded"].name
  type        = "distribution"
  unit        = "byte"
  description = "Cumulative total bytes uploaded across all sessions"
}

resource "datadog_metric_metadata" "transmission_total_files_added_metadata" {
  metric      = datadog_logs_metric.transmission["total_files_added"].name
  type        = "distribution"
  description = "Total number of torrent files added to Transmission"
}

resource "datadog_metric_metadata" "transmission_total_session_count_metadata" {
  metric      = datadog_logs_metric.transmission["total_session_count"].name
  type        = "distribution"
  description = "Total number of Transmission sessions started"
}

resource "datadog_metric_metadata" "transmission_total_seconds_active_metadata" {
  metric      = datadog_logs_metric.transmission["total_seconds_active"].name
  type        = "distribution"
  unit        = "second"
  description = "Cumulative total seconds Transmission has been active"
}

# Huawei Router Metric Metadata
resource "datadog_metric_metadata" "wan_connection_state_metadata" {
  metric      = datadog_logs_metric.wan_connection["state"].name
  type        = "distribution"
  description = "WAN connection state (0=down, 1=up)"
}

resource "datadog_metric_metadata" "wan_connection_uptime_metadata" {
  metric      = datadog_logs_metric.wan_connection["uptime"].name
  type        = "distribution"
  unit        = "second"
  description = "WAN connection uptime in seconds"
}

resource "datadog_metric_metadata" "wan_connection_bytes_received_metadata" {
  metric      = datadog_logs_metric.wan_connection["bytes_received"].name
  type        = "distribution"
  unit        = "byte"
  description = "Total bytes received on WAN connection"
}

resource "datadog_metric_metadata" "wan_connection_bytes_sent_metadata" {
  metric      = datadog_logs_metric.wan_connection["bytes_sent"].name
  type        = "distribution"
  unit        = "byte"
  description = "Total bytes sent on WAN connection"
}

# Balay Dishwasher Metric Metadata
resource "datadog_metric_metadata" "dishwasher_state_metadata" {
  metric      = datadog_logs_metric.dishwasher_state.name
  type        = "distribution"
  description = "Dishwasher state (0=off/inactive, 1=on/running)"
}

resource "datadog_metric_metadata" "dishwasher_door_state_metadata" {
  metric      = datadog_logs_metric.dishwasher_door_state.name
  type        = "distribution"
  description = "Dishwasher door state (0=closed, 1=open)"
}

# Philips TV Metric Metadata
resource "datadog_metric_metadata" "tv_state_metadata" {
  metric      = datadog_logs_metric.tv_state.name
  type        = "distribution"
  description = "TV state (0=off, 1=on)"
}

resource "datadog_metric_metadata" "tv_volume_metadata" {
  metric      = datadog_logs_metric.tv_volume.name
  type        = "distribution"
  description = "TV volume level"
}

resource "datadog_metric_metadata" "tv_muted_metadata" {
  metric      = datadog_logs_metric.tv_muted.name
  type        = "distribution"
  description = "TV muted state (false=not muted, true=muted)"
}

# Smart Plug Metric Metadata
resource "datadog_metric_metadata" "smart_plug_state_metadata" {
  metric      = datadog_logs_metric.smart_plug["state"].name
  type        = "distribution"
  description = "Smart plug state (0=off, 1=on)"
}

resource "datadog_metric_metadata" "smart_plug_power_metadata" {
  metric      = datadog_logs_metric.smart_plug["power"].name
  type        = "distribution"
  unit        = "watt"
  description = "Power drawn through the smart plug"
}

resource "datadog_metric_metadata" "smart_plug_voltage_metadata" {
  metric      = datadog_logs_metric.smart_plug["voltage"].name
  type        = "distribution"
  unit        = "volt"
  description = "Mains voltage at the smart plug"
}

resource "datadog_metric_metadata" "smart_plug_current_metadata" {
  metric      = datadog_logs_metric.smart_plug["current"].name
  type        = "distribution"
  unit        = "ampere"
  description = "Current drawn through the smart plug"
}

resource "datadog_metric_metadata" "smart_plug_energy_metadata" {
  metric      = datadog_logs_metric.smart_plug["energy"].name
  type        = "distribution"
  description = "Total energy used through the smart plug, in kWh"
}

# Ceiling Fan Metric Metadata
resource "datadog_metric_metadata" "fan_state_metadata" {
  metric      = datadog_logs_metric.fan["state"].name
  type        = "distribution"
  description = "Fan state (0=off, 1=on)"
}

resource "datadog_metric_metadata" "fan_speed_metadata" {
  metric      = datadog_logs_metric.fan["speed"].name
  type        = "distribution"
  description = "Fan speed, from 0 (off) to 6"
}

# Home Monitor Metric Metadata
resource "datadog_metric_metadata" "home_monitor_uptime_metadata" {
  metric      = datadog_logs_metric.home_monitor_uptime.name
  type        = "distribution"
  unit        = "second"
  description = "Home monitoring system uptime in seconds"
}
