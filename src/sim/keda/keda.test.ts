import { describe, expect, it } from 'vitest';
import { chat, PROM, serving } from '../llm/servingFixture';
import { relabel } from '../obs/discovery';

const so = (extra = '', meta = '', target = 'chat') => `kubectl apply -f - <<'EOF'
apiVersion: keda.sh/v1alpha1
kind: ScaledObject
metadata: {name: chat, namespace: ai}
spec:
  scaleTargetRef: {name: ${target}}
  maxReplicaCount: 2
${extra}
  triggers:
    - type: prometheus
      metadata:
        serverAddress: http://prometheus.monitoring:9090
        query: sum(vllm:num_requests_running) + sum(vllm:num_requests_waiting)
        threshold: "12"
${meta}
EOF`;
const world = (rate = 3, config = PROM) => serving(chat(), { keda: true, observability: { services: ['prometheus'], config }, llmTraffic: { 'ai/chat': { rps: [{ from: 0, rate }] } } });

describe('KEDA', () => {
  it('scales on a Prometheus query through its own HPA, and the queue empties', () => {
    const { out } = world();
    out('sleep 300');
    expect(out(so('  minReplicaCount: 1'))).toBe('scaledobject.keda.sh/chat created\n');
    out('sleep 40');
    expect(out('kubectl get so -n ai')).toMatch(/^NAME +SCALETARGETKIND +SCALETARGETNAME +MIN +MAX +READY +ACTIVE +FALLBACK +PAUSED +TRIGGERS +AUTHENTICATIONS +AGE\nchat +apps\/v1\.Deployment +chat +1 +2 +True +True +False +False +prometheus +/);
    expect(out('kubectl describe hpa keda-hpa-chat -n ai')).toMatch(/SuccessfulRescale.*New size: 2; reason: external metric s0-prometheus\(.*\) above target/);
    out('sleep 700');
    expect(out('kubectl get hpa -n ai')).toMatch(/keda-hpa-chat +Deployment\/chat +12\/12 \(avg\) +1 +2 +2 /);
    expect(out('kubectl delete so chat -n ai; sleep 5; kubectl get hpa -n ai')).toContain('No resources found');
  });

  it('refuses a second autoscaler for the same Deployment', () => {
    const { out } = world();
    out('kubectl autoscale deploy chat -n ai --min=1 --max=2 --cpu-percent=70');
    expect(out(so())).toContain(`admission webhook "vscaledobject.kb.io" denied the request: the workload 'chat' of type 'apps/v1.Deployment' is already managed by the hpa 'chat'`);
  });

  it('counts an empty result as 0, unless told otherwise', () => {
    const config = PROM.replace('regex: chat', 'regex: other');
    const quiet = world(3, config);
    quiet.out(so('  minReplicaCount: 1'));
    quiet.out('sleep 40');
    expect(quiet.out('kubectl get so -n ai')).toMatch(/True +False +False +False +prometheus/);
    const strict = world(3, config);
    strict.out(so('  minReplicaCount: 1', '        ignoreNullValues: "false"'));
    strict.out('sleep 40');
    expect(strict.out('kubectl describe so chat -n ai')).toContain("prometheus metrics 'prometheus' target may be lost, the result is empty");
    expect(strict.out('kubectl describe hpa keda-hpa-chat -n ai')).toContain('FailedGetExternalMetric');
  });

  it('goes to zero after the cooldown and says what is wrong with a target', () => {
    const { out } = world(0);
    out(so('  cooldownPeriod: 60'));
    out('sleep 200');
    expect(out('kubectl get deploy chat -n ai')).toMatch(/chat +0\/0/);
    const other = world(0);
    other.out(so('', '', 'nobody'));
    other.out('sleep 5');
    expect(other.out('kubectl describe so chat -n ai')).toContain("ScaledObject doesn't have correct scaleTargetRef specification: Target resource doesn't exist");
  });

  it('wants text in the metadata, and says which triggers are not simulated', () => {
    const { out } = world(0);
    expect(out(so().replace('"12"', '12'))).toContain('must be of type string: "integer"');
    expect(out(so().replace('type: prometheus', 'type: kafka'))).toContain('opsipelago: only the prometheus trigger is simulated');
  });

  it('reports a Prometheus it cannot reach', () => {
    const { out } = world();
    out(so('  minReplicaCount: 1').replace('prometheus.monitoring', 'prom.monitoring'));
    out('sleep 10');
    expect(out('kubectl describe so chat -n ai')).toContain('no such host');
  });
});

describe('Prometheus finds pods', () => {
  it('scrapes them during a sleep and keeps the history of pods that are gone', () => {
    const { out } = world(1);
    out('sleep 300');
    const q = (query: string) => out(`curl -s -G localhost:9090/api/v1/query --data-urlencode 'query=${query}' | jq -r '.data.result[0].value[1]'`).trim();
    expect(q('sum(vllm:num_requests_running)')).toBe('8');
    expect(q('min_over_time(up[4m])')).toBe('0');
    expect(out("curl -s localhost:9090/api/v1/targets | jq -r '.data.activeTargets[0].labels.pod'")).toMatch(/^chat-/);
    out('kubectl scale deploy chat -n ai --replicas=0; sleep 120');
    expect(q('sum(vllm:num_requests_running)')).toBe('null');
    expect(q('sum(max_over_time(vllm:num_requests_running[5m]))')).toBe('8');
  });

  it('applies relabel rules in order', () => {
    const l = { __address__: '10.0.0.1:8000', __meta_kubernetes_pod_label_app: 'chat', __meta_kubernetes_pod_name: 'p' };
    expect(relabel(l, [{ source_labels: ['__meta_kubernetes_pod_label_app'], regex: 'cha', action: 'keep' }])).toBeNull();
    expect(relabel(l, [{ source_labels: ['__meta_kubernetes_pod_label_app'], regex: 'chat', action: 'drop' }])).toBeNull();
    expect(relabel(l, [{ source_labels: ['__address__'], regex: '(.+):\\d+', target_label: '__address__', replacement: '${1}:9100' }])!.__address__).toBe('10.0.0.1:9100');
    expect(relabel(l, [{ action: 'labelmap', regex: '__meta_kubernetes_pod_label_(.+)' }])!.app).toBe('chat');
  });
});
