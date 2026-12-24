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
  /** The span and what is below it happen this many times, one after another (an agent's steps). */
  times?: number;
  /** Number attributes that grow with each repetition of this span or of the repeated span above it: added per step. */
  grow?: Record<string, number>;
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
  /** Labels of a discovered pod at that moment. */
  labels?: Record<string, string>;
}

export interface ObsState {
  /** Clock (ms) when the mission started: relative times are measured from here. */
  epoch: number;
  series: SeriesSpec[];
  logs: LogStreamSpec[];
  /** Trace models (Tempo). */
  traces?: TraceSpec[];
  /** Spans that programs sent over OTLP/HTTP (otlpin.ts), in the order they arrived. */
  pushed?: (import('./traces').Span & { traceId: string })[];
  /** Spans go through the OpenTelemetry Collector (absent: straight to Tempo). */
  collector?: CollectorSpec;
  /** The config the running collector loaded at its last start. */
  otelLoaded?: ExportStatus;
  /** Observed export status: transitions (ms). */
  otelLog?: ({ at: number } & ExportStatus)[];
  /** Observed truth values of predicates: key → transitions (ms). */
  predLog: Record<string, { at: number; v: boolean }[]>;
  /** Rules Prometheus loaded at its last (re)start. */
  loaded?: { pid: number; groups: { name: string; rules: RuleSpec[] }[]; error?: string; alertmanagers?: string[] };
  /** When each rule (alert name + expr) started being evaluated. */
  ruleSince?: Record<string, number>;
  /** Live scrapes by "job|instance" (targets without a metric model). */
  scrapes?: Record<string, LiveScrape[]>;
  /** Alertmanager's silences (kept across its restarts, as in its data directory). Older saves held `matchers` as a record. */
  silences: AmSilence[];
  /** Alertmanager's running state (step 183). */
  am?: AmState;
}

export interface AmSilenceMatcher {
  name: string;
  value: string;
  isRegex: boolean;
  isEqual: boolean;
}

export interface AmSilence {
  id: string;
  matchers: AmSilenceMatcher[];
  /** ms */
  startsAt: number;
  endsAt: number;
  updatedAt: number;
  createdBy: string;
  comment: string;
}

/** An alert Alertmanager holds (from Prometheus's rules or posted to its API). Times in seconds. */
export interface AmAlertRec {
  fp: string;
  labels: Record<string, string>;
  annotations: Record<string, string>;
  startsAt: number;
  /** Set once resolved. */
  endsAt?: number;
  /** Last time it was sent (Prometheus resends every evaluation). */
  seenAt: number;
  /** The rule series it came from ("alert|expr|labels"); absent for alerts posted to the API. */
  rule?: string;
  /** Posted to the API: it resolves at this time unless posted again. */
  expiresAt?: number;
  generatorURL: string;
}

export interface AmGroup {
  /** The route's key + ":" + the group labels. */
  key: string;
  routePath: string;
  receiver: string;
  labels: Record<string, string>;
  fps: string[];
  /** Next flush (s). */
  next: number;
}

export interface AmNotification {
  at: number;
  receiver: string;
  integration: string;
  status: 'firing' | 'resolved';
  groupKey: string;
  alerts: { labels: Record<string, string>; status: 'firing' | 'resolved' }[];
  error?: string;
}

export interface AmState {
  /** The process the running config belongs to. */
  pid?: number;
  /** The configuration in use (the last one that loaded) and when it loaded (ms). */
  config?: string;
  loadedAt?: number;
  /** Alertmanager's start time (ms). */
  startedAt?: number;
  /** The last reload's error, if it failed. */
  error?: string;
  /** Rule evaluation reached this time (s). */
  evalAt?: number;
  /** "alert|expr|labels" → since (s): series matching a rule's expression. */
  pending: Record<string, number>;
  alerts: Record<string, AmAlertRec>;
  groups: AmGroup[];
  /** "groupKey|receiver" → the firing alerts last notified and when (s). Kept across restarts. */
  nflog: Record<string, { at: number; firing: string[] }>;
  /** Notifications sent or failed, newest last (at most 200). */
  sent: AmNotification[];
}
