/** Observability tools: Prometheus/PromQL (promtool), Alertmanager (amtool), Loki/LogQL (logcli), Tempo (HTTP API), the OpenTelemetry Collector. */
import { logcli } from './logs';
import { amtool, promtool } from './prometheus';
import { otelcol } from './otelcol';
import './tempo';

export { activeAlerts, amAlerts, promQuery } from './prometheus';
export { query as promqlQuery } from './promql';
export const obsCommands = [promtool, amtool, logcli, otelcol];
