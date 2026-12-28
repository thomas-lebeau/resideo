import datadog from "../utils/Datadog.mts";

export type { MetricPoint } from "../utils/Datadog.mts";

/**
 * Sends metric points straight to Datadog, for plugins whose data is too old to
 * be sent as logs. Other plugins should return their data from `run()`.
 */
export type MetricsClient = Pick<typeof datadog, "submitMetric">;

export const metricsClient: MetricsClient = datadog;
