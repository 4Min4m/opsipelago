/** Install the monitoring stack on a machine: Prometheus, Alertmanager and Loki as systemd services. */
import type { SimState } from '../state';
import { Systemd } from '../systemd/manager';
import { Vfs } from '../vfs/vfs';
import type { CollectorSpec, LogStreamSpec, SeriesSpec, TraceSpec } from './types';
import { DEFAULT_OTELCOL_CONFIG, OTELCOL_CONFIG } from './otelcol';
import { TEMPO_HTTP, TEMPO_OTLP_GRPC, TEMPO_OTLP_HTTP } from './traces';
import { promQuery } from './prometheus';

const SERVICES = {
  prometheus: { exe: '/usr/local/bin/prometheus', port: 9090, args: '--config.file=/etc/prometheus/prometheus.yml', desc: 'Prometheus' },
  alertmanager: { exe: '/usr/local/bin/alertmanager', port: 9093, args: '--config.file=/etc/alertmanager/alertmanager.yml', desc: 'Alertmanager' },
  loki: { exe: '/usr/local/bin/loki', port: 3100, args: '-config.file=/etc/loki/config.yml', desc: 'Loki' },
  tempo: { exe: '/usr/local/bin/tempo', port: TEMPO_HTTP, args: '-config.file=/etc/tempo/tempo.yaml', desc: 'Grafana Tempo' },
  'otelcol-contrib': { exe: '/usr/bin/otelcol-contrib', port: 4317, args: `--config=${OTELCOL_CONFIG}`, desc: 'OpenTelemetry Collector Contrib' },
} as const;
type Service = keyof typeof SERVICES;
const APP: Record<Service, string> = { prometheus: 'prometheus', alertmanager: 'alertmanager', loki: 'loki', tempo: 'tempo', 'otelcol-contrib': 'otelcol' };

/** Tempo's configuration in this lab: its OTLP receivers move to 4417/4418 because the collector owns 4317/4318. */
export const TEMPO_CONFIG = `server:
  http_listen_port: ${TEMPO_HTTP}

distributor:
  receivers:
    otlp:
      protocols:
        grpc:
          endpoint: "localhost:${TEMPO_OTLP_GRPC}"   # 4317 is the OpenTelemetry Collector's, on this machine
        http:
          endpoint: "localhost:${TEMPO_OTLP_HTTP}"

storage:
  trace:
    backend: local
    local:
      path: /var/lib/tempo/traces

compactor:
  compaction:
    block_retention: 336h
`;

import { installReceiver } from '../grafana/alerting/receiver';

export interface StackSpec {
  series?: SeriesSpec[];
  logs?: LogStreamSpec[];
  /** Trace models: Tempo runs when there are any. */
  traces?: TraceSpec[];
  /** Spans go through an OpenTelemetry Collector (`true`: a working one). */
  collector?: CollectorSpec | true;
  /** Which services run (default: Prometheus, Alertmanager, Loki; Tempo with traces; the collector with `collector`). */
  services?: Service[];
  /** prometheus.yml (default: Prometheus itself and the lab's apps checkout, catalog and payments). */
  config?: string;
  /** Extra rule files: path → YAML. */
  rules?: Record<string, string>;
  /** alertmanager.yml (default: one receiver, `oncall`). */
  alertmanager?: string;
  /** The lab's webhook receiver on this port (`true`: 9000), logging every POST to /var/log/webhook-receiver/requests.log. */
  webhookReceiver?: number | true;
}

export function installStack(state: SimState, spec: StackSpec): void {
  const collector = spec.collector === true ? {} : spec.collector;
  state.obs = { epoch: state.clock, series: spec.series ?? [], logs: spec.logs ?? [], predLog: {}, silences: [], ...(spec.traces?.length ? { traces: spec.traces } : {}), ...(collector ? { collector } : {}) };
  if (!state.systemd) return;
  const v = new Vfs(state.fs, { name: 'root', groups: ['root'] }, () => state.clock);
  const write = (p: string, c: string, mode?: number) => {
    v.mkdir(p.replace(/\/[^/]+$/, ''), { parents: true });
    v.writeFile(p, c);
    if (mode) v.chmod(p, mode);
  };
  write('/etc/prometheus/prometheus.yml', spec.config ?? `global:\n  scrape_interval: 15s\n  evaluation_interval: 15s\n\nalerting:\n  alertmanagers:\n    - static_configs:\n        - targets: ["localhost:9093"]\n\nrule_files:\n  - "rules/*.yml"\n\nscrape_configs:\n  - job_name: prometheus\n    static_configs:\n      - targets: ["localhost:9090"]\n  - job_name: apps\n    static_configs:\n      - targets: ["checkout:8080", "catalog:8080", "payments:8080"]\n`);
  v.mkdir('/etc/prometheus/rules', { parents: true });
  for (const [p, c] of Object.entries(spec.rules ?? {})) write(p, c);
  write('/etc/alertmanager/alertmanager.yml', spec.alertmanager ?? 'route:\n  receiver: oncall\n  group_by: [alertname, service]\nreceivers:\n  - name: oncall\n');
  if (spec.webhookReceiver) installReceiver(state, spec.webhookReceiver === true ? 9000 : spec.webhookReceiver);
  write('/etc/loki/config.yml', 'auth_enabled: false\nserver:\n  http_listen_port: 3100\n');
  const services: Service[] = spec.services ?? ['prometheus', 'alertmanager', 'loki', ...(spec.traces?.length ? (['tempo'] as const) : []), ...(collector ? (['otelcol-contrib'] as const) : [])];
  if (services.includes('tempo')) write('/etc/tempo/tempo.yaml', TEMPO_CONFIG);
  if (services.includes('otelcol-contrib')) write(OTELCOL_CONFIG, collector?.config ?? DEFAULT_OTELCOL_CONFIG);
  const sd = new Systemd(state);
  for (const name of services) {
    const s = SERVICES[name];
    write(s.exe, `\x7fELF ${name}\n`, 0o755);
    state.systemd.binaries[s.exe] = { name, listen: s.port, app: APP[name], startLog: name === 'otelcol-contrib' ? [] : name === 'tempo' ? ['level=info msg="Tempo started"'] : [`level=info msg="Server is ready to receive web requests."`] };
    write(`/etc/systemd/system/${name}.service`, `[Unit]\nDescription=${s.desc}\nAfter=network-online.target\n\n[Service]\nUser=root\nExecStart=${s.exe} ${s.args}\nExecReload=/bin/kill -HUP $MAINPID\nRestart=on-failure\n\n[Install]\nWantedBy=multi-user.target\n`);
    sd.daemonReload();
    const u = sd.load(`${name}.service`);
    if (u) u.runtime.enabled = true;
    sd.start(`${name}.service`);
  }
}

/** Pretend Prometheus has been evaluating its current rules for `hours` (alerts already firing). */
export function backdateRules(state: SimState, hours = 6): void {
  if (!state.obs) return;
  promQuery(state, 'vector(1)');
  for (const k of Object.keys(state.obs.ruleSince ?? {})) state.obs.ruleSince![k] = state.clock - hours * 3600_000;
}
