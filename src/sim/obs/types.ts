/** Observability data for a mission: metric series and log streams are *models* (computed on demand). */

/** Something about the live system a series can depend on (so metrics react to fixes). */
export type Pred =
  | { unitActive: string }
  | { deploymentImage: { name: string; image: string; namespace?: string } }
  | { fileContains: { path: string; text: string } }
  | { diskUsageBelow: { mount: string; percent: number } }
  /** The Deployment asks for at least `min` replicas (default 1). */
  | { deploymentScaled: { name: string; namespace?: string; min?: number } }
  | { not: Pred };

export interface Phase {
  /** Seconds relative to the mission start (negative = in the past). Default: since forever. */
  from?: number;
  /** Phase applies only while this holds (transitions are recorded when observed). */
  when?: Pred;
  rate?: number;
  value?: number;
  latency?: { p50: number; p99: number };
}

export interface SeriesSpec {
  name: string;
  labels?: Record<string, string>;
  type: 'counter' | 'gauge' | 'histogram';
  /** counter: per-second increase; histogram: requests per second. */
  rate?: number;
  /** gauge value. */
  value?: number;
  /** histogram latency distribution (seconds). */
  latency?: { p50: number; p99: number };
  /** Later phases override earlier ones. */
  phases?: Phase[];
  /** Relative jitter for gauges (default 0.03). */
  noise?: number;
}

export interface LogStreamSpec {
  labels: Record<string, string>;
  /** Fixed lines at relative times. */
  lines?: { at: number; line: string }[];
  /** Lines cycled every `every` seconds between `from` and `to` (relative). `{n}` = counter, `{trace:i}` = the id of the trace model i's trace nearest that time. */
  repeat?: { every: number; from: number; to?: number; lines: string[]; when?: Pred };
}

export type AttrValue = string | number | boolean;
export type SpanKind = 'server' | 'client' | 'internal' | 'producer' | 'consumer';

/** One span of a trace model, with its children. */
export interface SpanSpec {
  /** Key for phases (default `service/name`). */
  id?: string;
  service: string;
  name: string;
  /** Default: server for the root, client for a span whose children are in another service, else internal. */
  kind?: SpanKind;
  /** The span's own time in ms; its children add to it (each varies by up to ±15 % from trace to trace). */
  ms: number;
  attrs?: Record<string, AttrValue>;
  /** Resource attributes besides `service.name` (e.g. `service.version`). */
  resource?: Record<string, AttrValue>;
  /** The span ends with status error and this message. */
  error?: string;
  children?: SpanSpec[];
  /** Children run at the same time (default: one after another). */
  parallel?: boolean;
}

/** Changes to some spans of a trace model, from a time and/or while something about the live system holds. */
export interface TracePhase {
  from?: number;
  when?: Pred;
  /** Only every nth trace (default: every trace). */
  nth?: number;
  /** Only these traces (sequence numbers from 0). */
  only?: number[];
  /** span id → changes (`drop` removes the span and its children; `ok` clears an error). */
  spans: Record<string, Partial<Omit<SpanSpec, 'children' | 'id' | 'service'>> & { drop?: boolean; ok?: boolean }>;
}

/** Requests of one kind: a trace every `every` seconds between `from` and `to` (relative to the mission start). */
export interface TraceSpec {
  every: number;
  from: number;
  to?: number;
  root: SpanSpec;
  phases?: TracePhase[];
}

/** The OpenTelemetry Collector between the apps and Tempo. */
export interface CollectorSpec {
  /** /etc/otelcol-contrib/config.yaml (default: a working one). */
  config?: string;
  /** Before this time (relative seconds) the collector exported every span (it was changed then). */
  since?: number;
}

/** What the running collector does with spans. */
export interface ExportStatus {
  ok: boolean;
  /** probabilistic_sampler's sampling_percentage. */
  percent: number;
  /** Why spans do not reach Tempo (the exporter's error). */
  problem?: string;
}

export interface RuleSpec {
  alert?: string;
  record?: string;
  expr: string;
  for?: string;
  labels?: Record<string, string>;
  annotations?: Record<string, string>;
}

/** One live scrape of a target nobody modelled (see scrape.ts). */
export interface LiveScrape {
  at: number;
  up: 0 | 1;
  /** The exposition text it answered. */
  text?: string;
  error?: string;
}

export interface ObsState {
  /** Clock (ms) when the mission started: relative times are measured from here. */
  epoch: number;
  series: SeriesSpec[];
  logs: LogStreamSpec[];
  /** Trace models (Tempo). */
  traces?: TraceSpec[];
  /** Spans go through the OpenTelemetry Collector (absent: straight to Tempo). */
  collector?: CollectorSpec;
  /** The config the running collector loaded at its last start. */
  otelLoaded?: ExportStatus;
  /** Observed export status: transitions (ms). */
  otelLog?: ({ at: number } & ExportStatus)[];
  /** Observed truth values of predicates: key → transitions (ms). */
  predLog: Record<string, { at: number; v: boolean }[]>;
  /** Rules Prometheus loaded at its last (re)start. */
  loaded?: { pid: number; groups: { name: string; rules: RuleSpec[] }[]; error?: string };
  /** When each rule (alert name + expr) started being evaluated. */
  ruleSince?: Record<string, number>;
  /** Live scrapes by "job|instance" (targets without a metric model). */
  scrapes?: Record<string, LiveScrape[]>;
  silences: { id: string; matchers: Record<string, string>; comment: string; createdBy: string; endsAt: number; expired?: boolean }[];
}
