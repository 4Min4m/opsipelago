/**
 * vLLM in the cluster's pods. Real arithmetic, no neural network: the size of the weights and the shape of the model
 * (`model.safetensors.index.json`, `config.json`) and the card's memory decide whether it fits, how long it loads and how
 * many requests run at once. Traffic is modelled per pod: arrivals spread over the ready pods, each has its own queue.
 */
import { readFile } from '../docker/programs';
import type { Container } from '../docker/types';
import { getObj, listObjs, matches } from '../kube/cluster';
import { isPodReady } from '../kube/controllers';
import { registerContainerProgram, registerController, registerPodWeb } from '../kube/extensions';
import { gpuOf } from '../kube/gpu';
import { registerImageSource } from '../kube/images';
import { findCatalog, parseRef } from '../docker/catalog';
import type { J, KObj, KubeState } from '../kube/types';
import { md5 } from '../ml/md5';
import { llmHttp, VLLM_VERSION } from './api';
import { emptyStats, LlmStats, record } from './metrics';
import { configure, CPU_MARK, parse } from './vllm';

const GIB = 1024 ** 3;
const SEC = 1000;
/** What the CUDA context, buffers and activations of a small model take beside weights and cache. */
const OVERHEAD = 0.6 * GIB;
/** Loading from the lab's network disk, in bytes per second. */
const DISK = 0.16 * GIB;
/** Importing Python and starting the engine; profiling and warm-up after the weights. */
const BOOT = 24;
const WARMUP = 33;
const DEFAULT_UTIL = 0.92;
const DEFAULT_SEQS = 256;

export interface LlmTraffic {
  /** Requests per second from this many seconds after the traffic began. */
  rps: { from: number; rate: number }[];
  /** Seconds one request keeps its place (default 8) and the tokens it holds in the KV cache (default 2500). */
  seconds?: number;
  tokens?: number;
  /** Clients hang up after waiting this long (default 120 s). */
  patience?: number;
}

interface Engine {
  startedAt: number;
  kvTokens: number;
  /** Requests at once: `--max-num-seqs`, or fewer when the KV cache is full before. */
  maxSeqs: number;
  running: number;
  waiting: number;
  stats: LlmStats;
}

export interface LlmCluster {
  /** Traffic by Deployment ("ns/name"). */
  traffic?: Record<string, LlmTraffic & { since: number }>;
  /** By pod uid. */
  engines: Record<string, Engine>;
  at?: number;
}

const engines = (ks: KubeState): LlmCluster => (ks.llm ??= { engines: {} });
const gib = (n: number) => String(Math.round((n / GIB) * 100) / 100);
const isVllm = (image: string) => /^(docker\.io\/)?vllm\/vllm-openai(-cpu)?(:|$)/.test(image);

/** The arguments after `vllm serve`, also when a shell starts it; null when the pod runs something else. */
export function serveArgs(c: J): string[] | null {
  const args: string[] = (c.args ?? []).map(String);
  if (!c.command) return args;
  const line = [...c.command.map(String), ...args];
  const words = /(^|\/)(ba)?sh$/.test(line[0]) && line[1] === '-c' ? line.slice(2).join(' ').trim().split(/\s+/) : line;
  return /(^|\/)vllm$/.test(words[0] ?? '') && words[1] === 'serve' ? words.slice(2) : null;
}

const shim = (ks: KubeState, pod: KObj, startedAt: number) => ({ id: pod.metadata.uid, fs: ks.runtime[pod.metadata.uid].fs, startedAt }) as unknown as Container;

/** Memory of one token in the KV cache: a key and a value per layer and key/value head, two bytes a number. */
function kvBytes(config: J): number {
  const heads = config.num_key_value_heads ?? config.num_attention_heads;
  const dim = config.head_dim ?? config.hidden_size / config.num_attention_heads;
  return 2 * config.num_hidden_layers * heads * dim * 2;
}

function weightsOf(c: Container, root: string): number {
  try {
    return Number(JSON.parse(readFile(c, `${root}/model.safetensors.index.json`) ?? '{}').metadata?.total_size) || GIB;
  } catch {
    return GIB;
  }
}

registerImageSource((_ks, ref) => {
  if (!isVllm(ref)) return undefined;
  const { repository, tag } = parseRef(ref);
  const t = findCatalog(repository)?.tags.find((x) => x.name === tag);
  if (!t) return undefined;
  const cpu = repository.endsWith('-cpu');
  return { ok: true, image: { size: t.size, spec: { listen: [8000], http: { '/health': { body: '' } }, files: (cpu ? { [CPU_MARK]: 'cpu\n' } : {}) as Record<string, string>, memMi: 3300, cpuM: 180 } } };
});

registerContainerProgram((_host, ks, pod, c, now) => {
  if (!isVllm(String(c.image))) return undefined;
  const args = serveArgs(c);
  if (!args || !ks.runtime[pod.metadata.uid]?.fs) return undefined;
  const box = shim(ks, pod, now);
  const card = gpuOf(ks, pod);
  const env = Object.fromEntries((c.env ?? []).filter((e: J) => e.value !== undefined).map((e: J) => [e.name, String(e.value)]));
  const s = configure({ container: box, env, now }, args, !!card);
  const logs: { at: number; text: string }[] = [];
  const api = (at: number, m: string) => logs.push({ at: at * SEC, text: `(APIServer pid=1) INFO ${m}` });
  const core = (at: number, m: string, level = 'INFO') => logs.push({ at: at * SEC, text: `(EngineCore pid=187) ${level} ${m}` });
  const die = (at: number, lines: string[], exitCode = 1) => {
    for (const text of lines) logs.push({ at: at * SEC, text });
    return { logs, exitAt: now + at * SEC, exitCode };
  };
  if ('usage' in s) return die(4, ['usage: vllm serve [model_tag] [options]', `vllm serve: error: ${s.usage}`], 2);
  if ('error' in s) return die(12, s.error.startsWith('opsipelago:') ? [s.error] : ['Traceback (most recent call last):', '  ...', s.error]);
  const o = parse(args) as Exclude<ReturnType<typeof parse>, string>;
  const port = Number(o.port ?? 8000);
  api(6, `vLLM API server version ${VLLM_VERSION}`);
  api(6, `model ${s.root} served as ${s.model}, max_model_len ${s.maxModelLen}`);
  api(6, `opsipelago: scripted replies from ${s.root}/replies.yaml. No neural network runs in this lab; sizes and times are calculated.`);
  const config = JSON.parse(readFile(box, `${s.root}/config.json`)!);
  let ready = BOOT;
  let kvTokens = 32768;
  if (card && config.num_hidden_layers) {
    const weights = weightsOf(box, s.root);
    const total = card.memoryGi * GIB;
    const util = Number(o.gpuUtil ?? DEFAULT_UTIL);
    const loaded = BOOT + weights / DISK;
    const failed = 'RuntimeError: Engine core initialization failed. See root cause above. Failed core proc(s): {}';
    if (weights + OVERHEAD > total) return die(BOOT + 10, [`(EngineCore pid=187) ERROR torch.OutOfMemoryError: CUDA out of memory. GPU 0 has a total capacity of ${gib(total)} GiB, the weights need ${gib(weights)} GiB.`, failed]);
    core(loaded, `Loading weights took ${(weights / DISK).toFixed(2)} seconds`);
    core(loaded, `Model loading took ${gib(weights)} GiB memory and ${(weights / DISK + 1.4).toFixed(6)} seconds`);
    const free = total * util - weights - OVERHEAD;
    const per = kvBytes(config);
    core(loaded + 8, `Available KV cache memory: ${gib(free)} GiB`);
    const hint = 'Try increasing `gpu_memory_utilization` when initializing the engine (this flag also controls CPU memory reservation on the CPU backend, despite its name).';
    const docs = 'See https://docs.vllm.ai/en/latest/configuration/conserving_memory/ for more details.';
    if (free <= 0) return die(loaded + 9, [`(EngineCore pid=187) ERROR ValueError: No available memory for the cache blocks. ${hint} ${docs}`, failed]);
    // The cache is cut into blocks of 16 tokens.
    kvTokens = Math.floor(free / per / 16) * 16;
    if (kvTokens < s.maxModelLen) {
      return die(loaded + 9, [
        `(EngineCore pid=187) ERROR ValueError: To serve at least one request with the model's max seq len (${s.maxModelLen}), (${gib(s.maxModelLen * per)} GiB KV cache is needed, which is larger than the available KV cache memory (${gib(free)} GiB). Based on the available memory, the estimated maximum model length is ${kvTokens}. ${hint} Decreasing \`max_model_len\` also reduces what is needed. ${docs}`,
        failed,
      ]);
    }
    core(loaded + 9, `GPU KV cache size: ${kvTokens.toLocaleString('en-US')} tokens, Maximum concurrency for ${s.maxModelLen.toLocaleString('en-US')} tokens per request: ${(kvTokens / s.maxModelLen).toFixed(2)}x`);
    core(loaded + WARMUP, `init engine (profile, create kv cache, warmup model) took ${WARMUP.toFixed(2)} s`);
    ready = loaded + WARMUP + 2;
  }
  api(ready, `Starting vLLM server on http://0.0.0.0:${port}`);
  logs.push({ at: ready * SEC, text: '(APIServer pid=1) INFO:     Application startup complete.' });
  engines(ks).engines[pod.metadata.uid] = { startedAt: now, kvTokens, maxSeqs: Number(o.maxSeqs ?? DEFAULT_SEQS), running: 0, waiting: 0, stats: emptyStats() };
  return { logs, listen: [port], answersFrom: now + ready * SEC };
});

/** Requests a pod can work on at once: the KV cache is usually full before `--max-num-seqs` is reached. */
const slots = (e: Engine, tokens: number) => Math.max(1, Math.min(e.maxSeqs, Math.floor(e.kvTokens / tokens)));

registerController((_host, ks, now) => {
  const llm = ks.llm;
  if (!llm) return;
  const from = llm.at ?? now;
  llm.at = now;
  for (const uid of Object.keys(llm.engines)) if (!ks.runtime[uid]) delete llm.engines[uid];
  for (const [key, t] of Object.entries(llm.traffic ?? {})) {
    const [ns, name] = key.split('/');
    const d = getObj(ks, 'Deployment', ns, name);
    if (!d) continue;
    const pods = listObjs(ks, 'Pod', ns).filter((p) => llm.engines[p.metadata.uid] && matches(p.metadata.labels, d.spec.selector));
    const seconds = t.seconds ?? 8;
    const tokens = t.tokens ?? 2500;
    const serving = pods.filter(isPodReady);
    for (const p of pods) {
      const e = llm.engines[p.metadata.uid];
      // A container that ended took its queue along.
      if (Object.values(ks.runtime[p.metadata.uid].containers).every((x) => x.state !== 'running')) e.running = e.waiting = 0;
    }
    // Steps of at most a second, so a long `sleep` gives the same queue as many short ones.
    for (let at = Math.max(from, t.since); at < now; at += SEC) {
      const dt = Math.min(SEC, now - at) / SEC;
      const rate = [...t.rps].reverse().find((r) => (at - t.since) / SEC >= r.from)?.rate ?? 0;
      for (const p of pods) {
        const e = llm.engines[p.metadata.uid];
        const arrive = serving.includes(p) ? (rate / serving.length) * dt : 0;
        const places = slots(e, tokens);
        const done = Math.min(e.running * (dt / seconds), e.running);
        // Whoever waited too long hangs up.
        const most = (t.patience ?? 120) * (places / seconds);
        const all = Math.min(e.running + e.waiting - done + arrive, places + most);
        e.running = Math.min(places, all);
        e.waiting = all - e.running;
        const wait = (e.waiting * seconds) / places;
        if (done > 0) record(e.stats, { prompt: Math.round(tokens * 0.9), generated: Math.round(tokens * 0.1), finish: ['stop'], ttft: wait + 0.2, e2e: wait + seconds }, done);
      }
    }
  }
});

/** The gauges and counters as whole requests, the way the server shows them. */
function whole(s: LlmStats): LlmStats {
  const cumulative = (counts: number[]) => {
    let acc = 0;
    let shown = 0;
    return counts.map((c) => {
      acc += c;
      const n = Math.floor(acc + 1e-6) - shown;
      shown += n;
      return n;
    });
  };
  return {
    ...s,
    promptTokens: Math.floor(s.promptTokens),
    generationTokens: Math.floor(s.generationTokens),
    finished: Object.fromEntries(Object.entries(s.finished).map(([k, v]) => [k, Math.floor(v + 1e-6)])),
    ttft: { ...s.ttft, counts: cumulative(s.ttft.counts) },
    e2e: { ...s.e2e, counts: cumulative(s.e2e.counts) },
  };
}

registerPodWeb((host, ks, pod, port, req, opts) => {
  const c = (pod.spec.containers ?? []).find((x: J) => isVllm(String(x.image)));
  const e = c && ks.llm?.engines[pod.metadata.uid];
  const cs = c && ks.runtime[pod.metadata.uid]?.containers[c.name];
  if (!c || !e || !cs || cs.state !== 'running' || !cs.listen.includes(port)) return undefined;
  if (host.clock < cs.answersFrom) return undefined;
  const now = host.clock;
  const s = configure({ container: shim(ks, pod, e.startedAt), env: cs.env, now }, serveArgs(c) ?? [], !!gpuOf(ks, pod));
  if (!('script' in s)) return undefined;
  const tokens = trafficOf(ks, pod)?.tokens ?? 2500;
  const seconds = trafficOf(ks, pod)?.seconds ?? 8;
  const load = { running: Math.round(e.running), waiting: Math.round(e.waiting), cache: Math.round(Math.min(1, (e.running * tokens) / e.kvTokens) * 1000) / 1000 };
  const isMetrics = req.path.split('?')[0] === '/metrics';
  const stats = isMetrics ? whole(e.stats) : opts.silent ? structuredClone(e.stats) : e.stats;
  const r = llmHttp(s, req.path, req, { now, stats, load, salt: parseInt(md5(pod.metadata.uid).slice(0, 7), 16) });
  // A request has to queue like everybody else's.
  if (r.kind === 'response' && load.waiting && /completions/.test(req.path)) {
    const wait = Math.round(((load.waiting * seconds) / slots(e, tokens)) * SEC);
    return { ...r, res: { ...r.res, latencyMs: (r.res.latencyMs ?? 0) + wait, ...(r.res.firstMs !== undefined ? { firstMs: r.res.firstMs + wait } : {}) } };
  }
  return r;
});

function trafficOf(ks: KubeState, pod: KObj): LlmTraffic | undefined {
  return Object.entries(ks.llm?.traffic ?? {}).find(([key]) => {
    const d = getObj(ks, 'Deployment', key.split('/')[0], key.split('/')[1]);
    return d && d.metadata.namespace === pod.metadata.namespace && matches(pod.metadata.labels, d.spec.selector);
  })?.[1];
}

/** Traffic starts now. */
export function seedTraffic(ks: KubeState, traffic: Record<string, LlmTraffic>, now: number): void {
  engines(ks).traffic = Object.fromEntries(Object.entries(traffic).map(([k, t]) => [k, { ...t, since: now }]));
}
