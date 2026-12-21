# Dashboard definition lives in dashboard.json (exported from Datadog), so it can be
# edited in the UI and pulled back with "Export dashboard JSON".
resource "datadog_dashboard_json" "home_monitoring_dashboard" {
  dashboard = file("${path.module}/dashboard.json")

  # dashboard.json references the log-based metrics by name, not by reference
  depends_on = [datadog_logs_metric.wan_optical_rx_power, datadog_logs_metric.plex_active_streams, datadog_logs_metric.plex_stream_bandwidth, datadog_logs_metric.plex_transcode_speed, datadog_logs_metric.plex_watches]
}
