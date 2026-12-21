/**
 * The OpenTelemetry Collector (contrib 0.114) as a systemd service between the apps and Tempo: it reads
 * /etc/otelcol-contrib/config.yaml when it starts (an invalid file fails the start with the collector's own
 * errors), and what its traces pipelines do decides whether spans reach Tempo: an OTLP receiver on :4317 (where
 * the apps' SDKs send), an exporter that reaches Tempo (endpoint, port, TLS), and probabilistic_sampler's
 * percentage. `otelcol-contrib validate --config=...` checks a file without starting anything.
 */
import { parse as parseYaml } from 'yaml';
import type { CommandDef } from '../shell/types';
import type { SimState } from '../state';
import { appStart, startHooks } from '../systemd/hooks';
import { Vfs } from '../vfs/vfs';
import { TEMPO_OTLP_GRPC, TEMPO_OTLP_HTTP } from './traces';
import type { ExportStatus } from './types';

export const OTELCOL_VERSION = '0.114.0';
export const OTELCOL_CONFIG = '/etc/otelcol-contrib/config.yaml';
export const OTELCOL_UNIT = 'otelcol-contrib.service';

/** A working configuration: OTLP in, batched, out to Tempo. */
export const DEFAULT_OTELCOL_CONFIG = `receivers:
  otlp:
    protocols:
      grpc:
        endpoint: 0.0.0.0:4317
      http:
        endpoint: 0.0.0.0:4318

processors:
  batch: {}

exporters:
  otlp/tempo:
    endpoint: localhost:${TEMPO_OTLP_GRPC}
    tls:
      insecure: true

service:
  pipelines:
    traces:
      receivers: [otlp]
      processors: [batch]
      exporters: [otlp/tempo]
`;

const KNOWN = {
  receivers: ['otlp', 'jaeger', 'zipkin', 'prometheus', 'hostmetrics', 'filelog'],
  processors: ['batch', 'memory_limiter', 'probabilistic_sampler', 'attributes', 'resource', 'k8sattributes', 'filter', 'tail_sampling'],
  exporters: ['otlp', 'otlphttp', 'debug', 'prometheusremotewrite', 'loki'],
  extensions: ['health_check', 'pprof', 'zpages'],
} as const;
type Kind = keyof typeof KNOWN;
const SINGULAR: Record<Kind, string> = { receivers: 'receiver', processors: 'processor', exporters: 'exporter', extensions: 'extension' };

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object' && !Array.isArray(v);
const typeOf = (id: string) => id.split('/')[0];

export interface Loaded {
  status: ExportStatus;
  /** Ports its receivers listen on (and 8888 for its own metrics). */
  ports: number[];
  /** Lines it logs once it runs. */
  log: { msg: string; prio: number }[];
}

const portOf = (endpoint: string | undefined, dflt: number) => {
  const m = /:(\d+)$/.exec(endpoint ?? '');
  return m ? Number(m[1]) : dflt;
};

/** Check a configuration as the collector does at start; `{ error }` holds the lines it prints when it refuses. */
export function loadConfig(state: SimState, text: string | null, path = OTELCOL_CONFIG): Loaded | { error: string[] } {
  const fail = (msg: string) => ({ error: [`Error: ${msg}`, `${goTime(state)} collector server run finished with error: ${msg}`] });
  if (text === null) return fail(`failed to get config: cannot resolve the configuration: cannot retrieve the configuration: unable to read the file file:${path}: open ${path}: no such file or directory`);
  let cfg: unknown;
  try {
    cfg = parseYaml(text) ?? {};
  } catch (e) {
    const m = /at line (\d+)/.exec((e as Error).message);
    return fail(`failed to get config: cannot resolve the configuration: cannot retrieve the configuration: unable to read the file file:${path}: yaml: line ${m?.[1] ?? 1}: ${(e as Error).message.split('\n')[0].replace(/ at line .*$/, '').toLowerCase()}`);
  }
  if (!isObj(cfg)) return fail('failed to get config: cannot unmarshal the configuration: decoding failed due to the following error(s):\n\n\'\' expected a map, got \'string\'');
  const comps: Record<Kind, Obj> = { receivers: {}, processors: {}, exporters: {}, extensions: {} };
  for (const kind of Object.keys(KNOWN) as Kind[]) {
    const sec = cfg[kind];
    if (sec === undefined || sec === null) continue;
    if (!isObj(sec)) return fail(`failed to get config: cannot unmarshal the configuration: decoding failed due to the following error(s):\n\n'${kind}' expected a map, got '${Array.isArray(sec) ? 'slice' : typeof sec}'`);
    for (const [id, body] of Object.entries(sec)) {
      if (!(KNOWN[kind] as readonly string[]).includes(typeOf(id))) {
        return fail(`failed to get config: cannot unmarshal the configuration: decoding failed due to the following error(s):\n\n'${kind}' unknown type: "${typeOf(id)}" for id: "${id}" (valid values: [${[...KNOWN[kind]].join(' ')}])`);
      }
      if (body !== null && body !== undefined && !isObj(body)) {
        return fail(`failed to get config: cannot unmarshal the configuration: decoding failed due to the following error(s):\n\nerror decoding '${kind}': error reading configuration for "${id}": '' expected a map, got '${Array.isArray(body) ? 'slice' : typeof body}'`);
      }
      comps[kind][id] = body ?? {};
    }
  }
  for (const k of Object.keys(cfg)) {
    if (!['receivers', 'processors', 'exporters', 'extensions', 'connectors', 'service'].includes(k)) return fail(`failed to get config: cannot unmarshal the configuration: decoding failed due to the following error(s):\n\n'' has invalid keys: ${k}`);
  }
  // Component settings the collector validates.
  for (const [id, body] of Object.entries(comps.receivers)) {
    if (typeOf(id) !== 'otlp') continue;
    const protos = isObj(body) && isObj(body.protocols) ? body.protocols : undefined;
    if (!protos || (!('grpc' in protos) && !('http' in protos))) return fail(`invalid configuration: receivers::${id}: must specify at least one protocol when using the OTLP receiver`);
  }
  for (const [id, body] of Object.entries(comps.exporters)) {
    const b = isObj(body) ? body : {};
    if (typeOf(id) === 'otlp' && !b.endpoint) return fail(`invalid configuration: exporters::${id}: requires a non-empty "endpoint"`);
    if (typeOf(id) === 'otlphttp' && !b.endpoint && !b.traces_endpoint) return fail(`invalid configuration: exporters::${id}: at least one endpoint must be specified`);
  }
  for (const [id, body] of Object.entries(comps.processors)) {
    const b = isObj(body) ? body : {};
    if (typeOf(id) === 'memory_limiter' && !b.check_interval) return fail(`invalid configuration: processors::${id}: 'check_interval' must be greater than zero`);
    if (typeOf(id) === 'probabilistic_sampler' && typeof b.sampling_percentage === 'number' && b.sampling_percentage < 0) return fail(`invalid configuration: processors::${id}: negative sampling rate: ${b.sampling_percentage}`);
    if (typeOf(id) === 'tail_sampling') return { error: [`Error: opsipelago: the tail_sampling processor is not simulated (use probabilistic_sampler, or no sampling)`] };
  }
  const service = isObj(cfg.service) ? cfg.service : {};
  const pipelines = isObj(service.pipelines) ? service.pipelines : {};
  if (!Object.keys(pipelines).length) return fail('invalid configuration: service must have at least one pipeline');
  for (const ext of (Array.isArray(service.extensions) ? service.extensions : []) as string[]) {
    if (!(ext in comps.extensions)) return fail(`invalid configuration: service::extensions: references extension "${ext}" which is not configured`);
  }
  const traceLines: { receivers: string[]; processors: string[]; exporters: string[] }[] = [];
  for (const [name, body] of Object.entries(pipelines)) {
    if (!/^(traces|metrics|logs)(\/.+)?$/.test(name)) return fail(`failed to get config: cannot unmarshal the configuration: decoding failed due to the following error(s):\n\n'service.pipelines' unknown type: "${typeOf(name)}" for id: "${name}" (valid values: [traces metrics logs])`);
    const b = isObj(body) ? body : {};
    const list = (k: string) => (Array.isArray(b[k]) ? (b[k] as unknown[]).map(String) : []);
    const pl = { receivers: list('receivers'), processors: list('processors'), exporters: list('exporters') };
    if (!pl.receivers.length) return fail(`invalid configuration: service::pipelines::${name}: must have at least one receiver`);
    if (!pl.exporters.length) return fail(`invalid configuration: service::pipelines::${name}: must have at least one exporter`);
    for (const k of ['receivers', 'processors', 'exporters'] as const) {
      for (const id of pl[k]) if (!(id in comps[k])) return fail(`invalid configuration: service::pipelines::${name}: references ${SINGULAR[k]} "${id}" which is not configured`);
    }
    if (typeOf(name) === 'traces') traceLines.push(pl);
  }

  // What happens to spans.
  const ports = new Set<number>([8888]);
  const log: Loaded['log'] = [];
  const t = isoTime(state);
  log.push({ msg: `${t}\tinfo\tservice@v${OTELCOL_VERSION}/service.go:238\tStarting otelcol-contrib...\t{"Version": "${OTELCOL_VERSION}", "NumCPU": 4}`, prio: 6 });
  for (const [id, body] of Object.entries(comps.receivers)) {
    if (typeOf(id) !== 'otlp') continue;
    const protos = (body as Obj).protocols as Obj;
    for (const [proto, def] of [['grpc', 4317], ['http', 4318]] as const) {
      if (!(proto in protos)) continue;
      const ep = isObj(protos[proto]) ? (protos[proto] as Obj).endpoint : undefined;
      const port = portOf(ep as string | undefined, def);
      ports.add(port);
      log.push({ msg: `${t}\tinfo\totlpreceiver@v${OTELCOL_VERSION}/otlp.go:${proto === 'grpc' ? 112 : 169}\tStarting ${proto === 'grpc' ? 'GRPC' : 'HTTP'} server\t{"kind": "receiver", "name": "${id}", "endpoint": "${ep ?? `localhost:${def}`}"}`, prio: 6 });
    }
  }
  log.push({ msg: `${t}\tinfo\tservice@v${OTELCOL_VERSION}/service.go:261\tEverything is ready. Begin running and processing data.`, prio: 6 });

  let status: ExportStatus = { ok: false, percent: 100, problem: 'no traces pipeline' };
  for (const pl of traceLines) {
    const grpcIn = pl.receivers.some((id) => {
      if (typeOf(id) !== 'otlp') return false;
      const protos = (comps.receivers[id] as Obj).protocols as Obj;
      return 'grpc' in protos && portOf(isObj(protos.grpc) ? (protos.grpc.endpoint as string) : undefined, 4317) === 4317;
    });
    const sampler = pl.processors.find((id) => typeOf(id) === 'probabilistic_sampler');
    const sp = sampler ? (comps.processors[sampler] as Obj).sampling_percentage : 100;
    const percent = typeof sp === 'number' ? Math.min(100, sp) : sampler ? 0 : 100;
    let reached = false;
    for (const id of pl.exporters) {
      const err = exportError(state, id, (isObj(comps.exporters[id]) ? comps.exporters[id] : {}) as Obj);
      if (err === undefined) continue;
      if (err === '') reached = true;
      else {
        log.push({ msg: `${t}\terror\tinternal/queue_sender.go:128\tExporting failed. Dropping data.\t{"kind": "exporter", "data_type": "traces", "name": "${id}", "error": ${JSON.stringify(err)}, "dropped_items": 6}`, prio: 3 });
        status = { ...status, problem: `${id}: ${err}` };
      }
    }
    if (!grpcIn) status = { ok: false, percent, problem: 'no traces pipeline receives OTLP gRPC on :4317, where the apps send their spans' };
    else if (reached) {
      status = { ok: true, percent };
      break;
    } else if (status.problem === 'no traces pipeline') status = { ok: false, percent, problem: 'no exporter of the traces pipeline sends to Tempo' };
  }
  return { status, ports: [...ports].sort((a, b) => a - b), log };
}

/** '' = this exporter reaches Tempo; a message = it fails with this error; undefined = it does not send to Tempo. */
function exportError(state: SimState, id: string, b: Obj): string | undefined {
  const type = typeOf(id);
  if (type !== 'otlp' && type !== 'otlphttp') return undefined;
  const raw = String(type === 'otlphttp' ? (b.traces_endpoint ?? b.endpoint) : b.endpoint);
  const m = /^(?:(https?):\/\/)?([^/:]+)(?::(\d+))?(\/.*)?$/.exec(raw);
  if (!m) return `parse "${raw}": invalid URI for request`;
  const [, scheme, host, portStr] = m;
  const tls = isObj(b.tls) ? b.tls : {};
  const local = ['localhost', '127.0.0.1', '0.0.0.0', '::1', state.hostname].includes(host);
  if (!local) return type === 'otlp' ? `rpc error: code = Unavailable desc = name resolver error: produced zero addresses` : `Post "${raw}": dial tcp: lookup ${host} on 127.0.0.53:53: no such host`;
  if (type === 'otlp') {
    const port = Number(portStr ?? 4317);
    const insecure = tls.insecure === true || scheme === 'http';
    const listening = state.processes.some((p) => p.ports?.includes(port)) || port === 4317 || port === 4318 || port === 8888;
    if (!listening) return `rpc error: code = Unavailable desc = connection error: desc = "transport: Error while dialing: dial tcp 127.0.0.1:${port}: connect: connection refused"`;
    if (port === 4317) return 'rpc error: code = Unavailable desc = the traces came back to this collector\'s own receiver (opsipelago: the exporter must point at Tempo)';
    if (port !== TEMPO_OTLP_GRPC) return 'rpc error: code = Unavailable desc = connection error: desc = "error reading server preface: http2: frame too large"';
    if (!insecure) return 'rpc error: code = Unavailable desc = connection error: desc = "transport: authentication handshake failed: tls: first record does not look like a TLS handshake"';
    return '';
  }
  const port = Number(portStr ?? (scheme === 'https' ? 443 : 80));
  const url = b.traces_endpoint ? raw : `${raw.replace(/\/$/, '')}/v1/traces`;
  if (!state.processes.some((p) => p.ports?.includes(port)) && port !== 4318 && port !== 4317) return `Post "${url}": dial tcp 127.0.0.1:${port}: connect: connection refused`;
  if (scheme === 'https') return `Post "${url}": tls: first record does not look like a TLS handshake`;
  if (port !== TEMPO_OTLP_HTTP || !/\/v1\/traces$/.test(url)) return `Permanent error: rpc error: code = Unimplemented desc = error exporting items, request to ${url} responded with HTTP Status Code 404`;
  return '';
}

const isoTime = (state: SimState) => new Date(state.clock).toISOString().replace(/\.\d+Z$/, '.000Z');
const goTime = (state: SimState) => new Date(state.clock).toISOString().slice(0, 19).replace('T', ' ').replace(/-/g, '/');

const readConfig = (state: SimState, path = OTELCOL_CONFIG) => {
  try {
    return new Vfs(state.fs, { name: 'root', groups: ['root'] }).readFile(path);
  } catch {
    return null;
  }
};

const pending = new WeakMap<SimState, Loaded['log']>();
appStart.otelcol = (state) => {
  const r = loadConfig(state, readConfig(state));
  if ('error' in r) return { error: r.error };
  if (state.obs) state.obs.otelLoaded = r.status;
  pending.set(state, r.log);
  return { ports: r.ports };
};

// The lines a started collector logs (its receivers, and every exporter that cannot reach Tempo).
startHooks.push((state, unit) => {
  if (unit !== OTELCOL_UNIT || !state.systemd) return;
  const pid = state.processes.find((p) => p.unit === unit)?.pid ?? 0;
  for (const l of pending.get(state) ?? []) state.systemd.journal.push({ time: state.clock, ident: 'otelcol-contrib', pid, unit, message: l.msg, priority: l.prio });
  pending.delete(state);
});

export const otelcol: CommandDef = {
  name: 'otelcol-contrib',
  summary: 'the OpenTelemetry Collector (otelcol-contrib validate --config=FILE, --version)',
  run(ctx) {
    const args = ctx.args;
    if (!ctx.vfs.exists('/usr/bin/otelcol-contrib') && !ctx.vfs.exists('/usr/local/bin/otelcol-contrib')) {
      ctx.err('otelcol-contrib: command not found\n');
      return 127;
    }
    if (args.includes('--version') || args.includes('-v')) {
      ctx.out(`otelcol-contrib version ${OTELCOL_VERSION}\n`);
      return 0;
    }
    if (!args.length || args.includes('--help') || args.includes('-h')) {
      ctx.out(`OpenTelemetry Collector Contrib\n\nUsage:\n  otelcol-contrib [flags]\n  otelcol-contrib [command]\n\nAvailable Commands:\n  components  Outputs available components in this collector distribution\n  help        Help about any command\n  validate    Validates the config without running the collector\n\nFlags:\n      --config -config=file:/path/to/first --config=file:path/to/second   Locations to the config file(s)...\n  -h, --help   help for otelcol-contrib\n  -v, --version   version for otelcol-contrib\n`);
      return 0;
    }
    const cfgArg = (() => {
      for (let i = 0; i < args.length; i++) {
        const m = /^--?config=(.*)$/.exec(args[i]);
        if (m) return m[1];
        if ((args[i] === '--config' || args[i] === '-config') && args[i + 1]) return args[i + 1];
      }
      return undefined;
    })();
    if (args[0] === 'components') {
      ctx.out(`buildinfo:\n    command: otelcol-contrib\n    description: OpenTelemetry Collector Contrib\n    version: ${OTELCOL_VERSION}\n${(Object.keys(KNOWN) as Kind[]).map((k) => `${k}:\n${KNOWN[k].map((n) => `    - name: ${n}\n`).join('')}`).join('')}`);
      return 0;
    }
    if (args[0] === 'validate') {
      if (!cfgArg) {
        ctx.err('Error: at least one config flag must be provided\n');
        return 1;
      }
      const path = ctx.resolve(cfgArg.replace(/^file:/, ''));
      let text: string | null = null;
      try {
        text = ctx.vfs.readFile(path);
      } catch {
        text = null;
      }
      const r = loadConfig(ctx.state, text, path);
      if ('error' in r) {
        ctx.err(`${r.error[0]}\n`);
        return 1;
      }
      return 0;
    }
    ctx.err('opsipelago: run the collector as a service: sudo systemctl start otelcol-contrib (it reads /etc/otelcol-contrib/config.yaml)\n');
    return 1;
  },
};
