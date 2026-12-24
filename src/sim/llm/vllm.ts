/** `vllm serve MODEL` as a container's main process: options, start-up log and the API on its port. */
import { Program, ProgramContext, readFile, writeFile } from '../docker/programs';
import { md5 } from '../ml/md5';
import { llmHttp, LlmServer, VLLM_VERSION } from './api';
import { parseWords } from './embed';
import { emptyStats, LlmStats } from './metrics';
import { parseScript } from './script';

export const STATS_PATH = '/tmp/vllm/stats.json';
/** Marks the CPU image; the GPU image finds no device in the lab. */
export const CPU_MARK = '/opt/vllm/cpu';

const VALUE_FLAGS: Record<string, string> = { '--model': 'model', '--served-model-name': 'name', '--max-model-len': 'maxLen', '--port': 'port', '--host': 'host', '--api-key': 'apiKey', '--gpu-memory-utilization': 'gpuUtil', '--max-num-seqs': 'maxSeqs', '--generation-config': 'generation', '--tool-call-parser': 'toolParser' };
/** Real options with nothing to change in the lab. */
const NO_EFFECT = ['--dtype', '--tensor-parallel-size', '--max-num-batched-tokens', '--download-dir', '--revision', '--tokenizer', '--quantization', '--kv-cache-dtype', '--load-format', '--uvicorn-log-level', '--runner', '--convert'];
const NO_VALUE = ['--trust-remote-code', '--enable-prefix-caching', '--no-enable-prefix-caching', '--disable-log-stats', '--enable-log-requests'];
/** Parsers for the ways open models write a tool call; any of them reads the lab model's calls. */
const TOOL_PARSERS = ['deepseek_v3', 'glm45', 'granite', 'hermes', 'internlm', 'jamba', 'kimi_k2', 'llama3_json', 'llama4_pythonic', 'mistral', 'phi4_mini_json', 'pythonic', 'qwen3_coder', 'xlam'];

type Opts = Partial<Record<'model' | 'name' | 'maxLen' | 'port' | 'host' | 'apiKey' | 'generation' | 'toolParser' | 'autoTools' | 'gpuUtil' | 'maxSeqs', string>>;

export function parse(args: string[]): Opts | string {
  const o: Opts = {};
  const unknown: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (!a.startsWith('-')) {
      if (o.model === undefined) o.model = a;
      else unknown.push(a);
      continue;
    }
    const eq = a.indexOf('=');
    // argparse takes --max_model_len too.
    const flag = (eq > 0 ? a.slice(0, eq) : a).replace(/(?!^)_/g, '-');
    if (NO_VALUE.includes(flag)) continue;
    if (flag === '--enable-auto-tool-choice') {
      o.autoTools = 'yes';
      continue;
    }
    if (!(flag in VALUE_FLAGS) && !NO_EFFECT.includes(flag)) {
      unknown.push(a);
      continue;
    }
    const v = eq > 0 ? a.slice(eq + 1) : args[++i];
    if (v === undefined) return `argument ${flag}: expected one argument`;
    if (flag in VALUE_FLAGS) o[VALUE_FLAGS[flag] as keyof Opts] = v;
  }
  return unknown.length ? `unrecognized arguments: ${unknown.join(' ')}` : o;
}

/** "2048", "2k" (2000) or "2K" (2048); null when it is no number. */
export function humanInt(v: string): number | null {
  const m = /^(\d+(?:\.\d+)?)([kKmMgG]?)$/.exec(v);
  if (!m) return null;
  const unit = { '': 1, k: 1e3, m: 1e6, g: 1e9, K: 1024, M: 1024 ** 2, G: 1024 ** 3 }[m[2]]!;
  return Math.floor(Number(m[1]) * unit);
}

const pad = (n: number) => String(n).padStart(2, '0');
function stamp(ms: number): string {
  const d = new Date(ms);
  return `${pad(d.getUTCMonth() + 1)}-${pad(d.getUTCDate())} ${pad(d.getUTCHours())}:${pad(d.getUTCMinutes())}:${pad(d.getUTCSeconds())}`;
}

function jsonFile(ctx: Pick<ProgramContext, 'container'>, path: string): Record<string, unknown> | null {
  try {
    const v = JSON.parse(readFile(ctx.container, path) ?? 'null') as unknown;
    return v && typeof v === 'object' ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}
const num = (v: unknown) => (typeof v === 'number' ? v : undefined);

/** The server these options start, or the last line of the error they fail with. */
export function configure(ctx: Pick<ProgramContext, 'container' | 'env' | 'now'>, args: string[], gpu = false): LlmServer | { usage: string } | { error: string } {
  const o = parse(args);
  if (typeof o === 'string') return { usage: o };
  if (!gpu && !readFile(ctx.container, CPU_MARK)) return { error: 'RuntimeError: Failed to infer device type, please set the environment variable `VLLM_LOGGING_LEVEL=DEBUG` to turn on verbose logging to help debug the issue.' };
  if (o.autoTools && !o.toolParser) return { error: 'TypeError: Error: --enable-auto-tool-choice requires --tool-call-parser' };
  if (o.autoTools && !TOOL_PARSERS.includes(o.toolParser!)) return { error: `KeyError: 'invalid tool call parser: ${o.toolParser} (chose from { ${TOOL_PARSERS.join(',')} })'` };
  if (!o.model) return { error: 'opsipelago: name the model folder: vllm serve /models/NAME (the default model of vLLM is not in the lab)' };
  if (o.gpuUtil !== undefined && !(Number(o.gpuUtil) > 0 && Number(o.gpuUtil) <= 1)) return Number.isNaN(Number(o.gpuUtil)) ? { usage: `argument --gpu-memory-utilization: invalid float value: '${o.gpuUtil}'` } : { error: `opsipelago: --gpu-memory-utilization is a share of the card's memory, above 0 and at most 1 (got ${o.gpuUtil})` };
  if (o.maxSeqs !== undefined && !(Number(o.maxSeqs) >= 1)) return { usage: `argument --max-num-seqs: invalid int value: '${o.maxSeqs}'` };
  const root = o.model.replace(/\/$/, '');
  const config = jsonFile(ctx, `${root}/config.json`);
  const text = readFile(ctx.container, `${root}/replies.yaml`);
  const words = readFile(ctx.container, `${root}/words.yaml`);
  if (!root.startsWith('/')) return { error: `opsipelago: '${root}' would be downloaded from Hugging Face, which is not simulated. Serve a model folder of the lab: vllm serve /models/NAME` };
  if (!config) return { error: `ValueError: Invalid repository ID or local directory specified: '${root}'. Please verify the following requirements: 1. Provide a valid Hugging Face repository ID. 2. Specify a local directory that contains a recognized configuration file.` };
  const dims = num(config.hidden_size) ?? 64;
  const embed = words === null ? undefined : parseWords(words, dims);
  if (typeof embed === 'string') return { error: `opsipelago: ${embed}` };
  if (!embed && text === null) return { error: `opsipelago: ${root} has no replies.yaml. The lab runs no neural network: a model folder needs scripted replies (or a words.yaml for an embedding model).` };
  const script = embed ? { replies: [] } : parseScript(text!);
  if (typeof script === 'string') return { error: `opsipelago: ${script}` };
  const derived = num(config.max_position_embeddings) ?? 2048;
  let maxModelLen = derived;
  if (o.maxLen !== undefined && o.maxLen !== '-1') {
    const n = humanInt(o.maxLen);
    if (n === null || n < 1) return { usage: `argument --max-model-len: invalid human_readable_int value: '${o.maxLen}'` };
    if (n > derived) return { error: `ValueError: User-specified max_model_len (${n}) is greater than the derived max_model_len (max_position_embeddings=${derived} or model_max_length=None in model's config.json). To allow overriding this maximum, set the env var VLLM_ALLOW_LONG_MAX_MODEL_LEN=1.` };
    maxModelLen = n;
  }
  const g = o.generation === 'vllm' ? null : jsonFile(ctx, `${root}/generation_config.json`);
  return {
    model: o.name ?? o.model,
    root: o.model,
    maxModelLen,
    apiKey: o.apiKey ?? ctx.env.VLLM_API_KEY,
    script,
    ...(embed ? { embed } : {}),
    toolParser: o.toolParser,
    autoTools: !!o.autoTools,
    defaults: { temperature: num(g?.temperature), top_p: num(g?.top_p), max_tokens: num(g?.max_new_tokens) },
    startedAt: ctx.container.startedAt || ctx.now,
  };
}

export function vllmProgram(argv: string[]): Program {
  const args = argv.slice(1);
  const o = parse(args);
  const port = typeof o === 'string' ? 8000 : Number(o.port ?? 8000);
  return {
    termExit: 0,
    start(ctx) {
      if (argv[0] !== 'serve') {
        ctx.log('stderr', `opsipelago: only 'vllm serve' is simulated\n`);
        return { kind: 'exited', code: 2 };
      }
      const s = configure(ctx, args);
      if ('usage' in s) {
        ctx.log('stderr', `usage: vllm serve [model_tag] [options]\nvllm serve: error: ${s.usage}\n`);
        return { kind: 'exited', code: 2 };
      }
      if ('error' in s) {
        ctx.log('stderr', s.error.startsWith('opsipelago:') ? `${s.error}\n` : `Traceback (most recent call last):\n  ...\n${s.error}\n`);
        return { kind: 'exited', code: 1 };
      }
      const info = (m: string) => ctx.log('stderr', `(APIServer pid=1) INFO ${stamp(ctx.now)} ${m}\n`);
      // A restart is a new process: its counters start at zero.
      writeFile(ctx.container, STATS_PATH, JSON.stringify(emptyStats()));
      info(`vLLM API server version ${VLLM_VERSION}`);
      info(`model ${s.root} served as ${s.model}, max_model_len ${s.maxModelLen}`);
      info(s.embed ? `opsipelago: embeddings of ${s.embed.dims} numbers, computed from the word lists in ${s.root}/words.yaml. No neural network runs in this lab.` : `opsipelago: scripted replies from ${s.root}/replies.yaml. No neural network runs in this lab.`);
      info(`Starting vLLM server on http://0.0.0.0:${port}`);
      ctx.log('stderr', '(APIServer pid=1) INFO:     Started server process [1]\n(APIServer pid=1) INFO:     Waiting for application startup.\n(APIServer pid=1) INFO:     Application startup complete.\n');
      return { kind: 'running', listen: [port] };
    },
    http(ctx, path, _port, req) {
      const s = configure(ctx, args);
      if (!('script' in s)) return { kind: 'response', res: { status: 500, body: '{"error":{"message":"opsipelago: the model folder changed and no longer loads; see docker logs","type":"InternalServerError","param":null,"code":500}}', headers: { server: 'uvicorn', 'content-type': 'application/json' } } };
      const stats = JSON.parse(readFile(ctx.container, STATS_PATH) ?? JSON.stringify(emptyStats())) as LlmStats;
      const salt = parseInt(md5(ctx.container.id).slice(0, 7), 16);
      const res = llmHttp(s, path, req, { now: ctx.now, stats, salt });
      if (ctx.silent) return res;
      writeFile(ctx.container, STATS_PATH, JSON.stringify(stats));
      if (res.kind === 'response') ctx.log('stdout', `(APIServer pid=1) INFO:     172.17.0.1:51234 - "${req?.method ?? 'GET'} ${path} HTTP/1.1" ${res.res.status} ${{ 200: 'OK', 400: 'Bad Request', 401: 'Unauthorized', 404: 'Not Found', 405: 'Method Not Allowed', 501: 'Not Implemented' }[res.res.status] ?? ''}\n`);
      return res;
    },
  };
}
