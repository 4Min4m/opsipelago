/** vLLM's OpenAI-compatible HTTP API over a scripted model: chat completions, models, tokenize, health, metrics. */
import type { HttpResult, Request } from '../net';
import { md5 } from '../ml/md5';
import { embed, EmbedModel } from './embed';
import { EngineLoad, LlmStats, metricsText, record } from './metrics';
import { JsonSchema, modelJson, schemaProblem, shape } from './schema';
import { offeredCalls, toolsOf } from './tools';
import { Candidate, FINGERPRINT, findEntry, NOT_SCRIPTED, sample, Script } from './script';
import { ChatMessage, pieces, renderChat, tokenId } from './tokenizer';

export const VLLM_VERSION = '0.35.0';

/** A running server: what `vllm serve` was started with. */
export interface LlmServer {
  model: string;
  root: string;
  maxModelLen: number;
  apiKey?: string;
  script: Script;
  /** An embedding model (words.yaml in its folder): it answers /v1/embeddings and does not chat. */
  embed?: EmbedModel;
  /** `--tool-call-parser`, and `--enable-auto-tool-choice`: without them the server refuses requests with tools. */
  toolParser?: string;
  autoTools?: boolean;
  /** From the model's generation_config.json; a request's own values win. */
  defaults: { temperature?: number; top_p?: number; max_tokens?: number };
  startedAt: number;
}

export interface ApiContext {
  now: number;
  stats: LlmStats;
  /** Running and waiting requests of simulated traffic. */
  load?: EngineLoad;
  /** Differs per container, so two servers don't draw the same unseeded numbers. */
  salt: number;
}

/** Speed of the lab's model on a CPU, in tokens per second. */
const PREFILL = 400;
const DECODE = 25;
/** Texts are embedded in one pass, much faster than a chat model reads. */
const EMBED = 4000;

const HEADERS = { server: 'uvicorn', 'content-type': 'application/json' };
const json = (status: number, body: unknown, latencyMs?: number): HttpResult => ({ kind: 'response', res: { status, body: JSON.stringify(body), headers: HEADERS, ...(latencyMs ? { latencyMs } : {}) } });
const fail = (status: number, message: string, type: string, param: string | null = null) => json(status, { error: { message, type, param, code: status } });
const badRequest = (message: string, param: string | null = null) => fail(400, message, 'BadRequestError', param);
const notSimulated = (what: string) => fail(501, `opsipelago: ${what} is not simulated`, 'NotImplementedError');
/** A body FastAPI's models refuse: Python's text for the error. */
const invalid = (loc: string, kind: string, msg: string) => fail(400, `1 validation error:\n  {'type': '${kind}', 'loc': '${loc}', 'msg': '${msg}'}`, 'Bad Request', loc);

type Body = Record<string, unknown>;

function parseBody(req: Request | undefined): Body | HttpResult {
  const type = (req?.headers?.['content-type'] ?? 'application/x-www-form-urlencoded').split(';')[0].trim().toLowerCase();
  if (type !== 'application/json') return fail(400, "1 validation error:\n  Unsupported Media Type: Only 'application/json' is allowed", 'Bad Request');
  try {
    const b = JSON.parse(req?.body ?? '') as unknown;
    return b && typeof b === 'object' && !Array.isArray(b) ? (b as Body) : invalid('body', 'model_attributes_type', 'Input should be a valid dictionary or object to extract fields from');
  } catch {
    return invalid('body', 'json_invalid', 'JSON decode error');
  }
}
const isResult = (x: Body | HttpResult): x is HttpResult => 'kind' in x && x.kind === 'response';

const ROLES = ['system', 'user', 'assistant', 'developer', 'tool'];

function messagesOf(b: Body): ChatMessage[] | HttpResult {
  if (b.messages === undefined) return invalid('body.messages', 'missing', 'Field required');
  if (!Array.isArray(b.messages)) return invalid('body.messages', 'list_type', 'Input should be a valid list');
  const out: ChatMessage[] = [];
  for (const [i, m] of (b.messages as Body[]).entries()) {
    if (typeof m?.role !== 'string') return invalid(`body.messages.${i}.role`, 'missing', 'Field required');
    if (!ROLES.includes(m.role)) return notSimulated(`the message role '${m.role}'`);
    const parts = Array.isArray(m.content) ? (m.content as { type?: string; text?: string }[]) : null;
    if (parts?.some((p) => p?.type !== 'text')) return notSimulated('a message with images or audio');
    const calls = m.role === 'assistant' && Array.isArray(m.tool_calls) && m.tool_calls.length ? (m.tool_calls as { function?: { name?: string; arguments?: string } }[]) : null;
    const content = parts ? parts.map((p) => p.text ?? '').join('\n') : calls ? (m.content ?? '') : m.content;
    if (calls) {
      const bad = calls.findIndex((c) => typeof c?.function?.name !== 'string' || typeof c.function.arguments !== 'string');
      if (bad >= 0) return invalid(`body.messages.${i}.tool_calls.${bad}.function.arguments`, 'string_type', 'Input should be a valid string');
      out.push({ role: 'assistant', content: [content, ...calls.map((c) => `<tool_call>\n{"name": "${c.function!.name}", "arguments": ${c.function!.arguments}}\n</tool_call>`)].filter(Boolean).join('\n') });
      continue;
    }
    if (typeof content !== 'string') return invalid(`body.messages.${i}.content`, 'string_type', 'Input should be a valid string');
    out.push({ role: m.role, content });
  }
  return out;
}

function numberOf(b: Body, key: string): number | undefined | HttpResult {
  const v = b[key];
  if (v === undefined || v === null) return undefined;
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) ? n : invalid(`body.${key}`, 'float_parsing', 'Input should be a valid number, unable to parse string as a number');
}

function overLimit(s: LlmServer, tokens: number): HttpResult | null {
  if (tokens <= s.maxModelLen) return null;
  // The tokenizer stops one token after the limit, so vLLM only knows a lower bound.
  return badRequest(`This model's maximum context length is ${s.maxModelLen} tokens. However, your prompt contains at least ${s.maxModelLen + 1} input tokens, which exceeds this limit even without any output tokens. Please reduce the length of the input prompt.`, 'input_tokens');
}

/** The candidates' texts for the requested output format. */
function formatted(cands: Candidate[], format: Body | undefined): { cands: Candidate[] } | HttpResult {
  const type = format?.type;
  if (type === undefined || type === 'text') return { cands };
  if (type !== 'json_object' && type !== 'json_schema') return invalid('body.response_format.type', 'literal_error', "Input should be 'text', 'json_object' or 'json_schema'");
  let schema: JsonSchema | null = null;
  if (type === 'json_schema') {
    const js = format!.json_schema as { name?: string; schema?: JsonSchema } | undefined;
    if (!js) return badRequest("When response_format type is 'json_schema', the 'json_schema' field must be provided.", 'response_format');
    if (typeof js.name !== 'string') return invalid('body.response_format.json_schema.name', 'missing', 'Field required');
    if (!js.schema) return badRequest("When response_format type is 'json_schema', the 'json_schema' field must be provided.", 'response_format');
    const bad = schemaProblem(js.schema);
    if (bad) return badRequest(`opsipelago: the JSON schema is not valid: ${bad}`, 'response_format');
    schema = js.schema;
  }
  const out = cands.flatMap((c) => {
    const v = c.data === undefined ? undefined : schema ? shape(c.data, schema) : c.data;
    return v === undefined ? [] : [{ ...c, text: modelJson(v) }];
  });
  return out.length ? { cands: out } : fail(501, 'opsipelago: scripted replies. The script of the lab model has no reply with the fields this JSON schema asks for.', 'NotImplementedError');
}

interface Choice {
  /** Present when the model asked for tools; its text is empty then. */
  calls?: { name: string; arguments: string }[];
  text: string[];
  finish: 'stop' | 'length';
  stop: string | null;
  tokens: number;
}

function generate(c: Candidate, limit: number, stops: string[]): Choice {
  if (c.calls) {
    const written = c.calls.map((x) => ({ name: x.name, arguments: modelJson(x.arguments) }));
    const p = pieces(written.map((x) => `<tool_call>\n{"name": "${x.name}", "arguments": ${x.arguments}}\n</tool_call>`).join('\n'));
    // A call cut at the limit is no call: the parser leaves the half-written text in the content.
    return p.length + 1 <= limit ? { calls: written, text: [], finish: 'stop', stop: null, tokens: p.length + 1 } : { text: p.slice(0, limit), finish: 'length', stop: null, tokens: limit };
  }
  let text = c.text;
  let stop: string | null = null;
  for (const s of stops) {
    const i = s ? text.indexOf(s) : -1;
    if (i >= 0) {
      text = text.slice(0, i);
      stop = s;
    }
  }
  const p = pieces(text);
  // The end-of-text token counts too; a stop string ends the answer without one.
  const needed = p.length + 1;
  return needed <= limit ? { text: p, finish: 'stop', stop, tokens: needed } : { text: p.slice(0, limit), finish: 'length', stop: null, tokens: limit };
}

function chat(s: LlmServer, b: Body, ctx: ApiContext): HttpResult {
  const messages = messagesOf(b);
  if (!Array.isArray(messages)) return messages;
  if (typeof b.model === 'string' && b.model && b.model !== s.model) return fail(404, `The model \`${b.model}\` does not exist.`, 'NotFoundError', 'model');
  const tools = toolsOf(b, s);
  if ('error' in tools) return badRequest(tools.error, tools.param ?? null);
  if (b.stream_options && !b.stream) return badRequest('Stream options can only be defined when `stream=True`.', 'stream_options');
  const nums: Record<string, number | undefined> = {};
  for (const k of ['temperature', 'top_p', 'max_tokens', 'max_completion_tokens', 'n', 'seed']) {
    const v = numberOf(b, k);
    if (typeof v === 'object') return v;
    nums[k] = v;
  }
  const temperature = nums.temperature ?? s.defaults.temperature ?? 1;
  const topP = nums.top_p ?? s.defaults.top_p ?? 1;
  const n = nums.n ?? 1;
  const maxKey = nums.max_completion_tokens !== undefined ? 'max_completion_tokens' : 'max_tokens';
  const max = nums[maxKey];
  if (max !== undefined && max > s.maxModelLen) return badRequest(`${maxKey}=${max} cannot be greater than max_model_len=${s.maxModelLen}. Please request fewer output tokens.`, maxKey);
  const prompt = renderChat(messages).length + (tools.list.length ? pieces(JSON.stringify(tools.list)).length : 0);
  const over = overLimit(s, prompt);
  if (over) return over;
  if (temperature < 0) return badRequest(`temperature must be non-negative, got ${temperature}.`, 'temperature');
  if (temperature > 2) return badRequest(`temperature must be in [0, 2], got ${temperature}.`, 'temperature');
  if (!(topP > 0 && topP <= 1)) return badRequest(`top_p must be in (0, 1], got ${topP}.`, 'top_p');
  if (!Number.isInteger(n) || n < 1) return badRequest(`n must be at least 1, got ${n}.`, 'n');
  if (n > 1 && temperature === 0) return badRequest(`n must be 1 when using greedy sampling, got ${n}.`);
  if (max !== undefined && max < 1) return badRequest(`max_tokens must be at least 1, got ${max}.`, 'max_tokens');

  const question = [...messages].reverse().find((m) => m.role === 'user')?.content ?? '';
  const lastOther = messages.map((m) => m.role).lastIndexOf('assistant');
  const results = messages[messages.length - 1]?.role === 'tool' ? messages.slice(lastOther + 1).map((m) => m.content).join('\n') : null;
  const found = findEntry(s.script, question, messages.map((m) => m.content).join('\n'), results);
  const usable = found && offeredCalls(found.say, tools);
  if (found && !usable!.length) return fail(501, `opsipelago: scripted replies. Here the script of the lab model wants to call ${[...new Set(found.say.flatMap((c) => c.calls ?? []).map((c) => c.name))].join(', ') || 'no tool'}, which does not fit the tools of this request.`, 'NotImplementedError');
  const entry = found && { ...found, say: usable! };
  if (!entry && tools.choice !== 'auto' && tools.choice !== 'none') return fail(501, NOT_SCRIPTED, 'NotImplementedError');
  let cands: Candidate[] = entry && !b.response_format ? entry.say : [{ text: NOT_SCRIPTED }];
  if (b.response_format && !entry?.say.some((c) => c.calls)) {
    const f = formatted(entry?.say ?? [], b.response_format as Body | undefined);
    if (!('cands' in f)) return f;
    cands = f.cands.length ? f.cands : cands;
  }
  const limit = Math.min(s.maxModelLen - prompt, max ?? s.defaults.max_tokens ?? Infinity);
  const stops = typeof b.stop === 'string' ? [b.stop] : Array.isArray(b.stop) ? (b.stop as string[]) : [];
  const base = nums.seed !== undefined ? nums.seed * 7919 : ctx.salt + (ctx.stats.seen + 1) * 7368787;
  const choices = Array.from({ length: n }, (_, i) => generate(sample(cands, temperature, topP, base + i), limit, stops));

  const generated = choices.reduce((a, c) => a + c.tokens, 0);
  const longest = Math.max(...choices.map((c) => c.tokens));
  const ttft = 0.05 + prompt / PREFILL;
  const e2e = ttft + Math.max(0, longest - 1) / DECODE;
  record(ctx.stats, { prompt, generated, finish: choices.map((c) => c.finish), ttft, e2e });

  const id = `chatcmpl-${md5(`${ctx.salt}/${ctx.stats.seen}/${ctx.now}`).slice(0, 32)}`;
  const created = Math.floor(ctx.now / 1000);
  const usage = { prompt_tokens: prompt, total_tokens: prompt + generated, completion_tokens: generated };
  const latencyMs = Math.round(e2e * 1000);
  if (b.stream && choices.some((c) => c.calls)) return notSimulated('streaming a tool call');
  if (b.stream) return stream({ id, created, model: s.model }, choices, usage, !!(b.stream_options as Body | undefined)?.include_usage, latencyMs, Math.round(ttft * 1000));
  return json(200, {
    id,
    object: 'chat.completion',
    created,
    model: s.model,
    choices: choices.map((c, index) => ({
      index,
      message: {
        role: 'assistant',
        content: c.calls ? (tools.choice === 'auto' ? null : '') : c.text.join(''),
        refusal: null,
        ...(c.calls ? { tool_calls: c.calls.map((x, k) => ({ id: `chatcmpl-tool-${md5(`${id}/${index}/${k}`).slice(0, 32)}`, type: 'function', function: x })) } : {}),
        reasoning: null,
      },
      logprobs: null,
      finish_reason: c.calls ? 'tool_calls' : c.finish,
      stop_reason: c.stop,
    })),
    service_tier: null,
    system_fingerprint: FINGERPRINT,
    usage,
  }, latencyMs);
}

/** Server-sent events: one chunk per token, then `[DONE]`. */
function stream(head: { id: string; created: number; model: string }, choices: Choice[], usage: unknown, withUsage: boolean, latencyMs: number, firstMs: number): HttpResult {
  const events: unknown[] = [];
  const chunk = (c: unknown[], extra: object = {}) => events.push({ id: head.id, object: 'chat.completion.chunk', created: head.created, model: head.model, choices: c, ...extra });
  choices.forEach((c, index) => {
    chunk([{ index, delta: { role: 'assistant', content: '' }, logprobs: null, finish_reason: null }]);
    c.text.forEach((t) => chunk([{ index, delta: { content: t }, logprobs: null, finish_reason: null }]));
    chunk([{ index, delta: { content: '' }, logprobs: null, finish_reason: c.finish, stop_reason: c.stop }], { system_fingerprint: FINGERPRINT });
  });
  if (withUsage) chunk([], { usage });
  const body = events.map((e) => `data: ${JSON.stringify(e)}\n\n`).join('') + 'data: [DONE]\n\n';
  return { kind: 'response', res: { status: 200, body, headers: { server: 'uvicorn', 'content-type': 'text/event-stream; charset=utf-8' }, latencyMs, firstMs } };
}

function embeddings(s: LlmServer, b: Body, ctx: ApiContext): HttpResult {
  if (b.input === undefined) return b.messages !== undefined ? notSimulated('embedding a list of chat messages') : invalid('body.input', 'missing', 'Field required');
  const input = typeof b.input === 'string' ? [b.input] : b.input;
  if (!Array.isArray(input) || !input.every((x) => typeof x === 'string')) {
    if (Array.isArray(input) && input.length && input.every((x) => typeof x === 'number' || Array.isArray(x))) return notSimulated('embedding token ids');
    return invalid('body.input', 'string_type', 'Input should be a valid string');
  }
  if (typeof b.model === 'string' && b.model && b.model !== s.model) return fail(404, `The model \`${b.model}\` does not exist.`, 'NotFoundError', 'model');
  if (!input.length) return badRequest('opsipelago: `input` is an empty list: there is nothing to embed.', 'input');
  if (b.dimensions !== undefined && b.dimensions !== null) return badRequest(`Model '${s.model}' does not support Matryoshka embeddings; dimensions must be unset (received dimensions=${String(b.dimensions)}).`, 'dimensions');
  const format = b.encoding_format ?? 'float';
  if (format !== 'float' && format !== 'base64') return invalid('body.encoding_format', 'literal_error', "Input should be 'float', 'base64' or 'bytes'");
  const counts = (input as string[]).map((t) => pieces(t).length + 1);
  for (const n of counts) {
    const over = overLimit(s, n);
    if (over) return over;
  }
  const prompt = counts.reduce((a, n) => a + n, 0);
  ctx.stats.promptTokens += prompt;
  const shown = (v: number[]) => (format === 'float' ? v : btoa(String.fromCharCode(...new Uint8Array(Float32Array.from(v).buffer))));
  return json(200, {
    id: `embd-${md5(`${ctx.salt}/${ctx.stats.seen}/${ctx.now}`).slice(0, 32)}`,
    object: 'list',
    created: Math.floor(ctx.now / 1000),
    model: s.model,
    data: (input as string[]).map((t, index) => ({ index, object: 'embedding', embedding: shown(embed(s.embed!, t)) })),
    usage: { prompt_tokens: prompt, total_tokens: prompt, completion_tokens: 0, prompt_tokens_details: null },
  }, Math.round(8 + (prompt / EMBED) * 1000));
}

function tokenize(s: LlmServer, b: Body): HttpResult {
  if (typeof b.model === 'string' && b.model && b.model !== s.model) return fail(404, `The model \`${b.model}\` does not exist.`, 'NotFoundError', 'model');
  let toks: string[];
  if (b.messages !== undefined) {
    const m = messagesOf(b);
    if (!Array.isArray(m)) return m;
    toks = renderChat(m);
  } else if (typeof b.prompt === 'string') toks = pieces(b.prompt);
  else return invalid('body.prompt', b.prompt === undefined ? 'missing' : 'string_type', b.prompt === undefined ? 'Field required' : 'Input should be a valid string');
  return json(200, { count: toks.length, max_model_len: s.maxModelLen, tokens: toks.map(tokenId), token_strs: b.return_token_strs ? toks : null });
}

function models(s: LlmServer): HttpResult {
  const created = Math.floor(s.startedAt / 1000);
  const permission = { id: `modelperm-${md5(`${s.model}${created}`)}`, object: 'model_permission', created, allow_create_engine: false, allow_sampling: true, allow_logprobs: true, allow_search_indices: false, allow_view: true, allow_fine_tuning: false, organization: '*', group: null, is_blocking: false };
  return json(200, { object: 'list', data: [{ id: s.model, object: 'model', created, owned_by: 'vllm', root: s.root, parent: null, max_model_len: s.maxModelLen, permission: [permission] }] });
}

const GET = ['/v1/models', '/health', '/ping', '/version', '/metrics'];
const POST = ['/v1/chat/completions', '/v1/embeddings', '/tokenize'];
/** Real routes the lab has no answer for: they say so instead of a 404. */
const REAL = ['/v1/completions', '/v1/responses', '/v1/messages', '/detokenize', '/v2/embed', '/invocations', '/pooling', '/classify', '/score', '/rerank', '/load', '/docs', '/openapi.json'];

export function llmHttp(s: LlmServer, path: string, req: Request | undefined, ctx: ApiContext): HttpResult {
  const p = path.split('?')[0];
  const method = req?.method ?? 'GET';
  if (p.startsWith('/v1') && s.apiKey && req?.headers?.authorization !== `Bearer ${s.apiKey}`) return json(401, { error: 'Unauthorized' });
  if (REAL.includes(p)) return notSimulated(`vLLM's ${p}`);
  if (!GET.includes(p) && !POST.includes(p)) return fail(404, 'Not Found', 'Not Found');
  if (method !== (POST.includes(p) ? 'POST' : 'GET') && !(p === '/ping' && method === 'POST')) return fail(405, 'Method Not Allowed', 'Method Not Allowed');
  if (p === '/health' || p === '/ping') return { kind: 'response', res: { status: 200, body: '', headers: { server: 'uvicorn' } } };
  if (p === '/version') return json(200, { version: VLLM_VERSION });
  if (p === '/v1/models') return models(s);
  if (p === '/metrics') return { kind: 'response', res: { status: 200, body: metricsText(s.model, ctx.stats, ctx.load), headers: { server: 'uvicorn', 'content-type': 'text/plain; version=0.0.4; charset=utf-8' } } };
  const b = parseBody(req);
  if (isResult(b)) return b;
  if (p === '/tokenize') return tokenize(s, b);
  if (!s.embed !== (p === '/v1/chat/completions')) return fail(501, `The model does not support ${s.embed ? 'Chat Completions' : 'Embeddings'} API`, 'NotImplementedError');
  const res = s.embed ? embeddings(s, b, ctx) : chat(s, b, ctx);
  ctx.stats.seen++;
  return res;
}
