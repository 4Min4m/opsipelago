import { describe, expect, it } from 'vitest';
import { serveArgs } from './kube';
import { chat, serving } from './servingFixture';

const logs = 'kubectl logs -n ai deploy/chat';

describe('vLLM in a pod', () => {
  it('finds no device without a GPU limit', () => {
    const { out } = serving(chat({ gpu: false, tolerate: false }));
    out('sleep 30');
    expect(out(logs)).toContain('RuntimeError: Failed to infer device type');
    expect(out('kubectl get pods -n ai')).toMatch(/Error|CrashLoopBackOff/);
  });

  it('answers only once the weights are loaded', () => {
    const { out } = serving(chat());
    out('sleep 60');
    expect(out('kubectl get pods -n ai')).toMatch(/0\/1 +Running/);
    expect(out(logs)).not.toContain('Loading weights took');
    expect(out('curl -s http://172.18.0.3:30800/health; echo $?')).toBe('7\n');
    out('sleep 120');
    expect(out(logs)).toContain('Loading weights took 93.48 seconds');
    expect(out(logs)).toContain('GPU KV cache size: 42,112 tokens, Maximum concurrency for 12,288 tokens per request: 3.43x');
    const ask = `curl -s http://172.18.0.3:30800/v1/chat/completions -H 'Content-Type: application/json' -d '{"model": "chat", "messages": [{"role": "user", "content": "When are you open?"}]}' | jq -r '.choices[0].message.content'`;
    expect(out(ask)).toBe('From ten to six.\n');
    expect(out("curl -s http://172.18.0.3:30800/metrics | grep '^vllm:request_success_total.*stop'")).toMatch(/ 1(\.0)?\n$/);
  });

  it('says how much memory the longest request needs', () => {
    const { out } = serving(chat({ args: [] }));
    out('sleep 130');
    const text = out(logs);
    expect(text).toContain("the model's max seq len (131072), (16 GiB KV cache is needed, which is larger than the available KV cache memory (5.14 GiB). Based on the available memory, the estimated maximum model length is 42112.");
  });

  it('a smaller share of the card leaves no cache, a wrong one is refused', () => {
    const small = serving(chat({ args: ['--gpu-memory-utilization=0.6'] }));
    small.out('sleep 130');
    expect(small.out(logs)).toContain('ValueError: No available memory for the cache blocks.');
    const wrong = serving(chat({ args: ['--gpu-memory-utilization=90%'] }));
    wrong.out('sleep 10');
    expect(wrong.out(logs)).toContain("invalid float value: '90%'");
  });

  it('reads the arguments of a command, a shell line, or another program', () => {
    expect(serveArgs({ args: ['m'] })).toEqual(['m']);
    expect(serveArgs({ command: ['vllm', 'serve', 'm'], args: ['--port', '1'] })).toEqual(['m', '--port', '1']);
    expect(serveArgs({ command: ['/bin/sh', '-c'], args: ['vllm serve m --port 1'] })).toEqual(['m', '--port', '1']);
    expect(serveArgs({ command: ['sleep', '9'] })).toBeNull();
  });
});

describe('the queue', () => {
  const gauge = (out: (c: string) => string, name: string) => Number(out(`curl -s http://172.18.0.3:30800/metrics | grep '^vllm:num_requests_${name}'`).trim().split(' ').pop());

  it('grows while more arrives than one pod can do, and waiting clients give up', () => {
    const { out } = serving(chat(), { llmTraffic: { 'ai/chat': { rps: [{ from: 0, rate: 1 }, { from: 300, rate: 4 }], patience: 60 } } });
    out('sleep 260');
    expect(gauge(out, 'running')).toBe(8);
    expect(gauge(out, 'waiting')).toBe(0);
    out('sleep 60');
    expect(gauge(out, 'running')).toBe(16);
    expect(gauge(out, 'waiting')).toBeGreaterThan(5);
    out('sleep 400');
    // 16 places, 8 seconds each: 2 a second, so 60 seconds of patience are 120 requests.
    expect(gauge(out, 'waiting')).toBe(120);
    expect(out('curl -s http://172.18.0.3:30800/metrics | grep kv_cache_usage | tail -1')).toMatch(/0\.95\n$/);
  });

  it('is the same after one long sleep as after many short ones', () => {
    const spec = { llmTraffic: { 'ai/chat': { rps: [{ from: 0, rate: 2.5 }], patience: 600 } } };
    const a = serving(chat(), spec);
    const b = serving(chat(), spec);
    a.out('sleep 400');
    for (let i = 0; i < 10; i++) b.out('sleep 39');
    expect(Math.abs(gauge(a.out, 'waiting') - gauge(b.out, 'waiting'))).toBeLessThan(8);
  });
});
