/** vLLM's /metrics: the metrics a dashboard uses, with the names and buckets of the real server. */

const LATENCY = [0.3, 0.5, 0.8, 1, 1.5, 2, 2.5, 5, 10, 15, 20, 30, 40, 50, 60, 120, 240, 480, 960, 1920, 7680];
const FIRST_TOKEN = [0.001, 0.005, 0.01, 0.02, 0.04, 0.06, 0.08, 0.1, 0.25, 0.5, 0.75, 1, 2.5, 5, 7.5, 10, 20, 40, 80, 160, 640, 2560];

interface Histogram {
  /** Observations per bucket (not cumulative); the last one is +Inf. */
  counts: number[];
  sum: number;
}

export interface LlmStats {
  /** Chat requests seen, refused ones included: the unseeded random numbers follow it. */
  seen: number;
  promptTokens: number;
  generationTokens: number;
  finished: Record<string, number>;
  ttft: Histogram;
  e2e: Histogram;
}

const empty = (b: number[]): Histogram => ({ counts: new Array<number>(b.length + 1).fill(0), sum: 0 });

export const emptyStats = (): LlmStats => ({ seen: 0, promptTokens: 0, generationTokens: 0, finished: {}, ttft: empty(FIRST_TOKEN), e2e: empty(LATENCY) });

function observe(h: Histogram, buckets: number[], v: number, n: number): void {
  const i = buckets.findIndex((b) => v <= b);
  h.counts[i < 0 ? buckets.length : i] += n;
  h.sum += v * n;
}

export function record(s: LlmStats, r: { prompt: number; generated: number; finish: string[]; ttft: number; e2e: number }, n = 1): void {
  s.promptTokens += r.prompt * n;
  s.generationTokens += r.generated * n;
  for (const f of r.finish) s.finished[f] = (s.finished[f] ?? 0) + n;
  observe(s.ttft, FIRST_TOKEN, r.ttft, n);
  observe(s.e2e, LATENCY, r.e2e, n);
}

const float = (n: number) => (Number.isInteger(n) ? `${n}.0` : String(Math.round(n * 1e6) / 1e6));

/** What the engine is doing right now (nothing, unless traffic is simulated: `kube.ts`). */
export interface EngineLoad {
  running: number;
  waiting: number;
  /** Share of the KV cache in use, 0 to 1. */
  cache: number;
}

export function metricsText(model: string, s: LlmStats, load: EngineLoad = { running: 0, waiting: 0, cache: 0 }): string {
  const l = `engine="0",model_name="${model}"`;
  const out: string[] = [];
  const head = (name: string, type: string, help: string) => out.push(`# HELP ${name} ${help}`, `# TYPE ${name} ${type}`);
  const one = (name: string, type: string, help: string, v: number) => {
    head(name, type, help);
    out.push(`${name}{${l}} ${float(v)}`);
  };
  const histogram = (name: string, help: string, buckets: number[], h: Histogram) => {
    head(name, 'histogram', help);
    let acc = 0;
    h.counts.forEach((c, i) => {
      acc += c;
      out.push(`${name}_bucket{engine="0",le="${i < buckets.length ? float(buckets[i]) : '+Inf'}",model_name="${model}"} ${float(acc)}`);
    });
    out.push(`${name}_count{${l}} ${float(acc)}`, `${name}_sum{${l}} ${float(h.sum)}`);
  };
  one('vllm:num_requests_running', 'gauge', 'Number of requests in model execution batches.', load.running);
  one('vllm:num_requests_waiting', 'gauge', 'Number of requests waiting to be processed.', load.waiting);
  one('vllm:kv_cache_usage_perc', 'gauge', 'KV-cache usage. 1 means 100 percent usage.', load.cache);
  one('vllm:prompt_tokens_total', 'counter', 'Number of prefill tokens processed.', s.promptTokens);
  one('vllm:generation_tokens_total', 'counter', 'Number of generation tokens processed.', s.generationTokens);
  head('vllm:request_success_total', 'counter', 'Count of successfully processed requests.');
  for (const f of ['stop', 'length', 'abort']) out.push(`vllm:request_success_total{engine="0",finished_reason="${f}",model_name="${model}"} ${float(s.finished[f] ?? 0)}`);
  histogram('vllm:time_to_first_token_seconds', 'Histogram of time to first token in seconds.', FIRST_TOKEN, s.ttft);
  histogram('vllm:e2e_request_latency_seconds', 'Histogram of e2e request latency in seconds.', LATENCY, s.e2e);
  return out.join('\n') + '\n';
}
