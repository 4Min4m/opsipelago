/** Observability tools: Prometheus/PromQL (promtool), Alertmanager (amtool), Loki/LogQL (logcli), Tempo (HTTP API), the OpenTelemetry Collector. */
import { logcli } from './logs';
import { promtool } from './prometheus';
import { amtool } from './alertmanager';
import { otelcol } from './otelcol';
import './tempo';

export { activeAlerts, promQuery } from './prometheus';
export { amAlerts } from './alertmanager';
export { query as promqlQuery } from './promql';
export const obsCommands = [promtool, amtool, logcli, otelcol];
