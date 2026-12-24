import { describe, expect, it } from 'vitest';
import '../../game/packs/ml';
import '../../game/packs/ops';
import { buildInitialState } from '../../game/initialState';
import { evaluateMl, MlCheck } from '../../game/mlChecks';
import { makeShell } from '../testing';
import { modelJson, schemaProblem, shape } from './schema';
import { NOT_SCRIPTED, parseScript, sample, weights } from './script';
import { countTokens, pieces, renderChat } from './tokenizer';
import { humanInt } from './vllm';

const REPLIES = `replies:
  - ask: [kettle, return|refund]
    needs: [30 days]
    say:
      - { text: "You can return the kettle within 30 days.", p: 1, data: { days: 30, item: kettle } }
  - ask: [kettle, return|refund]
    say:
      - { text: "You have 14 days.", p: 1 }
  - ask: [slogan]
    say:
      - { text: "Tea in a minute.", p: 5 }
      - { text: "Boil less, live more.", p: 3 }
      - { text: "Hot stuff.", p: 2 }
`;
const M = '/srv/models/harbor';
const IMAGE = 'vllm/vllm-openai-cpu:v0.35.0-x86_64';
const RUN = `docker run -d --name llm -p 8000:8000 -v ${M}:/models/harbor ${IMAGE}`;

function world(files: Record<string, string> = {}, extra: Record<string, unknown> = {}) {
  return makeShell(buildInitialState({ files: { [`${M}/config.json`]: '{"max_position_embeddings": 4096}\n', [`${M}/replies.yaml`]: REPLIES, ...files }, ...extra } as never));
}
type T = ReturnType<typeof world>;
const up = (args = '--served-model-name harbor', files: Record<string, string> = {}) => {
  const t = world(files);
  expect(t.run(`${RUN} /models/harbor ${args}`).code).toBe(0);
  return t;
};
const post = (t: T, body: unknown, path = '/v1/chat/completions', curl = '-s') => t.run(`curl ${curl} localhost:8000${path} -H 'Content-Type: application/json' -d '${typeof body === 'string' ? body : JSON.stringify(body)}'`);
const ask = (content: string, more: object = {}) => ({ model: 'harbor', messages: [{ role: 'user', content }], ...more });
const answer = (t: T, body: unknown) => JSON.parse(post(t, body).out);

describe('tokenizer', () => {
  it('gives the text back and counts long words, numbers and other scripts higher', () => {
    for (const s of ['Hello, world!\n\n  Two  spaces.', 'Größe 12345 — €', 'سلام دنیا', '{"a": [1, 2]}', '東京 🎉 orderNumber']) expect(pieces(s).join('')).toBe(s);
    expect(pieces('How long is the refund?')).toEqual(['How', ' long', ' is', ' the', ' refund', '?']);
    expect(countTokens('internationalization')).toBeGreaterThan(1);
    expect(pieces('12345')).toEqual(['123', '45']);
    expect(countTokens('سلام دنیا')).toBeGreaterThan(countTokens('Hello world'));
  });
  it('adds the chat template around each message', () => {
    expect(renderChat([{ role: 'user', content: 'Hi' }])).toEqual(['<|im_start|>', 'user', '\n', 'Hi', '<|im_end|>', '\n', '<|im_start|>', 'assistant', '\n']);
  });
});

describe('sampling', () => {
  const c = [{ text: 'a', p: 6 }, { text: 'b', p: 3 }, { text: 'c', p: 1 }];
  it('sharpens at low and flattens at high temperature', () => {
    expect(weights(c, 0)).toEqual([1, 0, 0]);
    expect(weights(c, 1).map((x) => Math.round(x * 100))).toEqual([60, 30, 10]);
    expect(weights(c, 0.2)[0]).toBeGreaterThan(0.95);
    expect(weights(c, 2)[0]).toBeLessThan(0.5);
    expect(weights(c, 0.001).every(Number.isFinite)).toBe(true);
    expect(weights(c, 1, 0.5)).toEqual([1, 0, 0]);
  });
  it('draws the same answer for the same seed', () => {
    expect(sample(c, 1, 1, 42)).toBe(sample(c, 1, 1, 42));
    const n = Array.from({ length: 2000 }, (_, i) => sample(c, 1, 1, i * 7919).text).filter((x) => x === 'a').length;
    expect(n / 2000).toBeGreaterThan(0.55);
    expect(n / 2000).toBeLessThan(0.65);
  });
  it('explains a broken script', () => {
    expect(parseScript('x: 1')).toContain("needs a list 'replies'");
    expect(parseScript('replies: [{ ask: [a] }]')).toContain('reply 1');
    expect(parseScript('replies: [')).toContain('replies.yaml:');
  });
});

describe('structured output', () => {
  it('shapes the fields to the schema', () => {
    const s = { type: 'object', properties: { b: { type: 'integer' }, a: { type: 'string' }, k: { enum: ['x', 'y'] } }, required: ['b'] };
    expect(modelJson(shape({ a: 5, b: '7', k: 'Y', z: 1 }, s))).toBe('{"b": 7, "a": "5", "k": "y"}');
    expect(shape({ a: 1 }, s)).toBeUndefined();
    expect(shape([1, 'x'], { type: 'array', items: { type: 'integer' } })).toEqual([1]);
    expect(schemaProblem({ type: 'object', properties: { a: { type: 'str' } } })).toBe('Unsupported type: "str"');
  });
  it('reads numbers as vLLM does', () => {
    expect([humanInt('2048'), humanInt('2k'), humanInt('2K'), humanInt('x')]).toEqual([2048, 2000, 2048, null]);
  });
});

describe('vllm serve in a container', () => {
  it('answers a chat with usage, a finish reason and the label', () => {
    const t = up();
    const r = answer(t, ask('How do I return a kettle?', { temperature: 0 }));
    expect(r.object).toBe('chat.completion');
    expect(r.choices[0]).toMatchObject({ message: { role: 'assistant', content: 'You have 14 days.' }, finish_reason: 'stop' });
    expect(r.system_fingerprint).toBe('opsipelago-scripted-replies');
    expect(r.usage.total_tokens).toBe(r.usage.prompt_tokens + r.usage.completion_tokens);
    expect(t.run('docker logs llm').err + t.run('docker logs llm').out).toContain('No neural network runs in this lab');
  });
  it('answers from a document in the prompt, and says when a question is not scripted', () => {
    const t = up();
    const withDoc = { model: 'harbor', messages: [{ role: 'system', content: 'Returns: 30 days.' }, { role: 'user', content: 'Can I return the kettle?' }] };
    expect(answer(t, withDoc).choices[0].message.content).toContain('30 days');
    expect(answer(t, ask('What is the capital of France?')).choices[0].message.content).toBe(NOT_SCRIPTED);
  });
  it('cuts an answer at max_tokens and at a stop string', () => {
    const t = up();
    const cut = answer(t, ask('return the kettle', { max_tokens: 3 }));
    expect(cut.choices[0]).toMatchObject({ message: { content: 'You have 14'.slice(0, 9) }, finish_reason: 'length' });
    expect(cut.usage.completion_tokens).toBe(3);
    const stop = answer(t, ask('return the kettle', { stop: ' 14' }));
    expect(stop.choices[0]).toMatchObject({ message: { content: 'You have' }, finish_reason: 'stop', stop_reason: ' 14' });
  });
  it('returns JSON for a schema, and can still cut it', () => {
    const t = up();
    const response_format = { type: 'json_schema', json_schema: { name: 'r', schema: { type: 'object', properties: { item: { type: 'string' }, days: { type: 'integer' } }, required: ['item', 'days'] } } };
    const doc = { model: 'harbor', messages: [{ role: 'user', content: '30 days. Return the kettle?' }], response_format };
    expect(JSON.parse(answer(t, doc).choices[0].message.content)).toEqual({ item: 'kettle', days: 30 });
    const cut = answer(t, { ...doc, max_tokens: 5 });
    expect(cut.choices[0].finish_reason).toBe('length');
    expect(() => JSON.parse(cut.choices[0].message.content)).toThrow();
    expect(answer(t, ask('slogan', { response_format })).error.message).toContain('opsipelago: scripted replies');
    expect(answer(t, ask('slogan', { response_format: { type: 'json_schema' } })).error.message).toContain("'json_schema' field must be provided");
    expect(answer(t, ask('slogan', { response_format: { type: 'xml' } })).error.code).toBe(400);
  });
  it('varies at temperature 1, not at 0 or with a seed; n gives several answers', () => {
    const t = up();
    const many = (more: object) => new Set(Array.from({ length: 12 }, () => answer(t, ask('a slogan', more)).choices[0].message.content)).size;
    expect(many({})).toBeGreaterThan(1);
    expect(many({ temperature: 0 })).toBe(1);
    expect(many({ temperature: 1, seed: 7 })).toBe(1);
    expect(answer(t, ask('a slogan', { n: 4, temperature: 1.2 })).choices).toHaveLength(4);
    expect(answer(t, ask('a slogan', { n: 2, temperature: 0 })).error.message).toBe('n must be 1 when using greedy sampling, got 2.');
  });
  it("uses the model's generation_config.json unless told not to", () => {
    const files = { [`${M}/generation_config.json`]: '{"temperature": 0, "max_new_tokens": 2}' };
    expect(answer(up(undefined, files), ask('a slogan')).usage.completion_tokens).toBe(2);
    expect(answer(up('--served-model-name harbor --generation-config vllm', files), ask('a slogan')).choices[0].finish_reason).toBe('stop');
  });
  it('refuses what vLLM refuses, with its messages', () => {
    const t = up('--served-model-name harbor --max-model-len 64');
    expect(answer(t, ask('word '.repeat(80))).error).toEqual({ message: "This model's maximum context length is 64 tokens. However, your prompt contains at least 65 input tokens, which exceeds this limit even without any output tokens. Please reduce the length of the input prompt.", type: 'BadRequestError', param: 'input_tokens', code: 400 });
    expect(answer(t, ask('slogan', { max_tokens: 100 })).error.message).toBe('max_tokens=100 cannot be greater than max_model_len=64. Please request fewer output tokens.');
    expect(answer(t, { ...ask('x'), model: 'gone' }).error).toMatchObject({ message: 'The model `gone` does not exist.', type: 'NotFoundError', code: 404 });
    expect(answer(t, ask('x', { temperature: 3 })).error.message).toBe('temperature must be in [0, 2], got 3.');
    expect(answer(t, ask('x', { temperature: 'hot' })).error.param).toBe('body.temperature');
    expect(answer(t, '{"model": ').error.message).toContain('JSON decode error');
    expect(answer(t, { model: 'harbor' }).error.param).toBe('body.messages');
    expect(answer(t, ask('x', { tools: [{ type: 'function' }] })).error.param).toBe('tools');
    expect(t.run("curl -s localhost:8000/v1/chat/completions -d '{}'").out).toContain("Only 'application/json' is allowed");
    expect(t.run('curl -s localhost:8000/v1/chat/completions').out).toContain('Method Not Allowed');
    expect(t.run('curl -s localhost:8000/v1/completions').out).toContain('is not simulated');
    expect(t.run('curl -s localhost:8000/nope').out).toContain('Not Found');
  });
  it('counts tokens and lists its model', () => {
    const t = up('--served-model-name harbor --max-model-len 1K');
    expect(JSON.parse(post(t, { model: 'harbor', prompt: 'How long?', return_token_strs: true }, '/tokenize').out)).toMatchObject({ count: 3, max_model_len: 1024, token_strs: ['How', ' long', '?'] });
    expect(JSON.parse(post(t, { messages: ask('Hi').messages }, '/tokenize').out).count).toBe(9);
    expect(JSON.parse(post(t, {}, '/tokenize').out).error.message).toContain('Field required');
    expect(t.run("curl -s localhost:8000/v1/models | jq -r '.data[0] | .id, .max_model_len'").out).toBe('harbor\n1024\n');
    expect(t.run("curl -s -o /dev/null -w '%{http_code}' localhost:8000/health").out).toBe('200');
    expect(t.run('curl -s localhost:8000/version').out).toBe('{"version":"0.35.0"}');
  });
  it('streams one chunk per token', () => {
    const out = post(up(), ask('return the kettle', { stream: true, stream_options: { include_usage: true } }), undefined, '-sN').out;
    const chunks = out.split('\n\n').filter((l) => l.startsWith('data: {')).map((l) => JSON.parse(l.slice(6)));
    expect(chunks.map((c) => c.choices[0]?.delta.content ?? '').join('')).toBe('You have 14 days.');
    expect(chunks[chunks.length - 1].usage.total_tokens).toBeGreaterThan(0);
    expect(out.trimEnd().endsWith('data: [DONE]')).toBe(true);
  });
  it('takes time for long answers, so a short client timeout gives up', () => {
    const t = up();
    expect(post(t, ask('return the kettle'), undefined, '-s -m 0.2').code).toBe(28);
    expect(Number(post(t, ask('return the kettle'), undefined, "-s -o /dev/null -w '%{time_total}'").out)).toBeGreaterThan(0.2);
  });
  it('wants the API key when it has one', () => {
    const t = up('--served-model-name harbor --api-key lab-key');
    expect(t.run('curl -s localhost:8000/v1/models').out).toBe('{"error":"Unauthorized"}');
    expect(t.run("curl -s -H 'Authorization: Bearer lab-key' localhost:8000/v1/models").out).toContain('"id":"harbor"');
    expect(t.run('curl -s localhost:8000/metrics').out).toContain('vllm:');
  });
  it('counts its traffic on /metrics, which Prometheus can scrape; a restart starts at zero', () => {
    const t = up();
    const r = answer(t, ask('return the kettle'));
    answer(t, ask('return the kettle', { max_tokens: 2 }));
    const m = t.run('curl -s localhost:8000/metrics').out;
    expect(m).toContain(`vllm:prompt_tokens_total{engine="0",model_name="harbor"} ${2 * r.usage.prompt_tokens}.0`);
    expect(m).toContain('vllm:request_success_total{engine="0",finished_reason="length",model_name="harbor"} 1.0');
    expect(m).toContain('vllm:e2e_request_latency_seconds_count{engine="0",model_name="harbor"} 2.0');
    t.run('docker restart llm');
    expect(t.run('curl -s localhost:8000/metrics').out).toContain('vllm:prompt_tokens_total{engine="0",model_name="harbor"} 0.0');
  });
});

describe('vllm serve that does not start', () => {
  const logs = (args: string, image = IMAGE, files: Record<string, string> = {}) => {
    const t = world(files);
    t.run(`docker run -d --name llm -v ${M}:/models/harbor ${image} ${args}`);
    expect(t.run("docker inspect -f '{{.State.Running}}' llm").out.trim()).toBe('false');
    const r = t.run('docker logs llm');
    return r.out + r.err;
  };
  it('says why', () => {
    expect(logs('/models/harbor --max-model-len 9000')).toContain('User-specified max_model_len (9000) is greater than the derived max_model_len (max_position_embeddings=4096');
    expect(logs('/models/harbor --max-len 9')).toContain('vllm serve: error: unrecognized arguments: --max-len');
    expect(logs('/models/harbor --max-model-len big')).toContain('invalid human_readable_int');
    expect(logs('/models/other')).toContain('Invalid repository ID or local directory');
    expect(logs('some/model')).toContain('Hugging Face, which is not simulated');
    expect(logs('')).toContain('name the model folder');
    expect(logs('/models/harbor', IMAGE, { [`${M}/replies.yaml`]: 'replies: 3' })).toContain("needs a list 'replies'");
    expect(logs('/models/harbor', 'vllm/vllm-openai:v0.35.0')).toContain('Failed to infer device type');
  });
  it('has no GPU to give', () => {
    const r = world().run(`docker run --gpus all ${IMAGE} /models/harbor`);
    expect(r.err).toContain('could not select driver "" with capabilities: [[gpu]]');
    expect(r.code).toBe(125);
  });
});

describe('mission checks', () => {
  const url = 'http://localhost:8000';
  const reply = (t: T, body: unknown, more: object) => {
    t.run(`echo '${JSON.stringify(body)}' > /tmp/r.json`);
    return evaluateMl({ type: 'llmReply', url: `${url}/v1/chat/completions`, request: '/tmp/r.json', ...more } as MlCheck, t.state);
  };
  it('llmReply looks at every answer and leaves no trace', () => {
    const t = up();
    const before = t.run('curl -s localhost:8000/metrics').out;
    expect(reply(t, ask('return the kettle'), { text: '14 days', finish: 'stop' })).toBe(true);
    expect(reply(t, ask('return the kettle', { max_tokens: 2 }), { finish: 'stop' })).toBe(false);
    expect(reply(t, ask('a slogan'), { times: 12, distinct: 2 })).toBe(true);
    expect(reply(t, ask('a slogan', { temperature: 0 }), { times: 12, distinct: 2 })).toBe(false);
    const doc = ask('30 days. Return the kettle?');
    expect(reply(t, doc, { json: { days: 30 } })).toBe(false);
    expect(reply(t, { ...doc, response_format: { type: 'json_object' } }, { json: { days: 30 } })).toBe(true);
    expect(reply(t, { ...doc, model: 'x' }, {})).toBe(false);
    expect(t.run('curl -s localhost:8000/metrics').out).toBe(before);
  });
  it('llmServer reads the model, its context and its traffic', () => {
    const t = up('--served-model-name harbor --max-model-len 512');
    const c = (more: object) => evaluateMl({ type: 'llmServer', url, ...more } as MlCheck, t.state);
    expect([c({ model: 'harbor' }), c({ model: 'x' }), c({ minContext: 512 }), c({ minContext: 513 }), c({ answered: 1 })]).toEqual([true, false, true, false, false]);
    answer(t, ask('hi'));
    expect(c({ answered: 1 })).toBe(true);
    t.run('docker stop llm');
    expect(c({})).toBe(false);
  });
});

describe('an embedding model', () => {
  const WORDS = 'same:\n  - [refund, money back, reimburse]\n  - [parcel, package]\n';
  const E = '/srv/models/embed';
  const serve = (words = WORDS) => {
    const t = world({ [`${E}/config.json`]: '{"max_position_embeddings": 64, "hidden_size": 64}\n', [`${E}/words.yaml`]: words });
    t.run(`docker run -d --name embed -p 8000:8000 -v ${E}:/models/embed ${IMAGE} /models/embed --served-model-name embed --runner pooling`);
    return t;
  };
  const vectors = (t: T, input: string[]): number[][] => JSON.parse(post(t, { model: 'embed', input }, '/v1/embeddings').out).data.map((d: { embedding: number[] }) => d.embedding);
  const cos = (a: number[], b: number[]) => a.reduce((n, x, i) => n + x * b[i], 0);

  it('turns texts into vectors of length 1 that are close when the words are', () => {
    const t = serve();
    expect(t.run('docker logs embed 2>&1').out).toContain('opsipelago: embeddings of 64 numbers, computed from the word lists in /models/embed/words.yaml. No neural network runs in this lab.');
    const [q, same, near, far] = vectors(t, ['I want a refund', 'REFUNDS!', 'Can I get my money back?', 'Two blue mugs']);
    expect(q).toHaveLength(64);
    expect(cos(q, q)).toBeCloseTo(1, 5);
    expect(cos(q, same)).toBeGreaterThan(0.75);
    expect(cos(q, near)).toBeGreaterThan(cos(q, far) + 0.3);
    expect(vectors(t, ['I want a refund'])[0]).toEqual(q);
    const r = JSON.parse(post(t, { input: 'refund' }, '/v1/embeddings').out);
    expect(r).toMatchObject({ object: 'list', model: 'embed', data: [{ index: 0, object: 'embedding' }], usage: { prompt_tokens: 2, total_tokens: 2 } });
    expect(r.id).toMatch(/^embd-/);
    const b64 = JSON.parse(post(t, { input: 'I want a refund', encoding_format: 'base64' }, '/v1/embeddings').out).data[0].embedding as string;
    expect(new Float32Array(Uint8Array.from(atob(b64), (c) => c.charCodeAt(0)).buffer)[0]).toBeCloseTo(q[0], 5);
  });

  it('refuses what vLLM refuses, and each kind of model its own work', () => {
    const t = serve();
    const error = (body: unknown, path = '/v1/embeddings') => JSON.parse(post(t, body, path).out).error;
    expect(error({ model: 'embed', input: 'x', dimensions: 16 }).message).toBe("Model 'embed' does not support Matryoshka embeddings; dimensions must be unset (received dimensions=16).");
    expect(error({ model: 'embed', input: 'word '.repeat(80) }).message).toContain("This model's maximum context length is 64 tokens.");
    expect(error({ model: 'other', input: 'x' }).code).toBe(404);
    expect(error({ model: 'embed' }).message).toContain('Field required');
    expect(error({ messages: [{ role: 'user', content: 'x' }] }, '/v1/chat/completions').message).toBe('The model does not support Chat Completions API');
    expect(JSON.parse(post(up(), { model: 'harbor', input: 'x' }, '/v1/embeddings').out).error.message).toBe('The model does not support Embeddings API');
    expect(serve('same: 3\n').run('docker logs embed 2>&1').out).toContain("words.yaml needs a list 'same' of word lists");
  });
});

describe('tool calls', () => {
  const REPLIES = `replies:
  - ask: [parcel]
    say:
      - calls: [{ name: order_status, arguments: { order: HB-1, note: x } }, { name: order_status, arguments: { order: HB-2, note: y } }]
  - ask: [parcel]
    after: [shipped]
    say:
      - { text: "Both parcels are on their way." }
  - ask: [parcel]
    after: [error]
    say:
      - calls: [{ name: order_status, arguments: { order: HB-1 } }]
  - ask: [delete]
    say:
      - calls: [{ name: drop_everything, arguments: {}, unoffered: true }]
`;
  const tool = (name: string) => ({ type: 'function', function: { name, description: 'd', parameters: { type: 'object', properties: { order: { type: 'string' } }, required: ['order'] } } });
  const T = [tool('order_status')];
  const AUTO = '--served-model-name harbor --enable-auto-tool-choice --tool-call-parser hermes';
  const server = (args = AUTO) => up(args, { [`${M}/replies.yaml`]: REPLIES });

  it('needs the two options, as vLLM does', () => {
    const t = server('--served-model-name harbor');
    expect(answer(t, ask('parcel', { tools: T })).error.message).toBe('"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set');
    expect(answer(t, ask('parcel', { tools: T, tool_choice: 'required' })).error.message).toBe('tool_choice="required" requires --tool-call-parser to be set');
    const bad = world({ [`${M}/replies.yaml`]: REPLIES });
    bad.run(`${RUN} /models/harbor --enable-auto-tool-choice`);
    expect(bad.run('docker logs llm').err + bad.run('docker logs llm').out).toContain('--enable-auto-tool-choice requires --tool-call-parser');
  });
  it('asks for tools, then answers from their results', () => {
    const t = server();
    const first = answer(t, ask('Where is my parcel?', { tools: T }));
    const [c] = first.choices;
    expect(c).toMatchObject({ finish_reason: 'tool_calls', message: { role: 'assistant', content: null } });
    expect(c.message.tool_calls.map((x: { function: unknown }) => x.function)).toEqual([{ name: 'order_status', arguments: '{"order": "HB-1", "note": "x"}' }, { name: 'order_status', arguments: '{"order": "HB-2", "note": "y"}' }]);
    expect(c.message.tool_calls[0].id).toMatch(/^chatcmpl-tool-[0-9a-f]{32}$/);
    expect(first.usage.prompt_tokens).toBeGreaterThan(answer(t, ask('Where is my parcel?')).usage?.prompt_tokens ?? 20);
    const next = (result: string) => answer(t, { ...ask('Where is my parcel?', { tools: T }), messages: [{ role: 'user', content: 'Where is my parcel?' }, c.message, { role: 'tool', tool_call_id: 'a', content: result }] }).choices[0];
    expect(next('{"status": "shipped"}')).toMatchObject({ finish_reason: 'stop', message: { content: 'Both parcels are on their way.' } });
    expect(next('{"error": "try later"}').finish_reason).toBe('tool_calls');
  });
  it('knows tool_choice and parallel_tool_calls', () => {
    const t = server();
    const forced = answer(t, ask('parcel', { tools: T, tool_choice: { type: 'function', function: { name: 'order_status' } } })).choices[0];
    expect(forced.message.tool_calls[0].function.arguments).toBe('{"order": "HB-1"}');
    expect(answer(t, ask('parcel', { tools: T, parallel_tool_calls: false })).choices[0].message.tool_calls).toHaveLength(1);
    expect(answer(t, ask('parcel', { tool_choice: 'required' })).error.message).toBe('When using `tool_choice`, `tools` must be set.');
    expect(answer(t, ask('parcel', { tools: T, tool_choice: { type: 'function', function: { name: 'x' } } })).error.message).toContain('does not match any of the specified');
    expect(answer(t, ask('parcel', { tools: [tool('other')] })).error.message).toContain('wants to call order_status');
    expect(answer(t, ask('delete', { tools: T })).choices[0].message.tool_calls[0].function.name).toBe('drop_everything');
  });
});
