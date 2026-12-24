import { describe, expect, it } from 'vitest';
import { chat, serving } from '../llm/servingFixture';

describe('GPUs in the cluster', () => {
  it('offers a card only while the device plugin runs on the node', () => {
    const { out } = serving('');
    const count = "kubectl get node gpu1 -o json | jq -r '.status.allocatable[\"nvidia.com/gpu\"]'";
    expect(out(count)).toBe('1\n');
    out('kubectl label node gpu1 nvidia.com/gpu.present-; sleep 40');
    expect(out('kubectl get pods -n kube-system -o wide | grep -c nvidia')).toBe('1\n');
    expect(out(count)).toBe('0\n');
    out('kubectl label node gpu1 nvidia.com/gpu.present=true; sleep 40');
    expect(out(count)).toBe('1\n');
  });

  it('gives each card to one pod and says what is missing', () => {
    const { out } = serving(chat({ replicas: 3 }));
    expect(out('kubectl get pods -n ai | grep -c Pending')).toBe('1\n');
    const node = out('kubectl describe node gpu1');
    expect(node).toMatch(/Allocatable:[\s\S]*nvidia\.com\/gpu: +1/);
    expect(node).toMatch(/Allocated resources:[\s\S]*nvidia\.com\/gpu +1 +1/);
    expect(out('kubectl describe pod -n ai | grep FailedScheduling')).toContain('4 Insufficient nvidia.com/gpu. preemption: 0/5 nodes are available: 4 No preemption victims found for incoming pod, 1 Preemption is not helpful for scheduling.');
  });

  it('shows a label as a column', () => {
    expect(serving('').out('kubectl get nodes -L nvidia.com/gpu.product')).toMatch(/AGE +VERSION +GPU\.PRODUCT\n[\s\S]*gpu1 .* NVIDIA-L4\n/);
  });

  it('keeps pods without a toleration off the GPU nodes', () => {
    const { out } = serving(chat({ tolerate: false }));
    expect(out('kubectl describe pod -n ai | grep FailedScheduling')).toContain('2 node(s) had untolerated taint {nvidia.com/gpu: present}');
  });

  it('refuses fractions, requests without a limit and different amounts', () => {
    const { out } = serving('');
    const pod = (resources: string) => `kubectl apply -f - <<'EOF'\n{"apiVersion": "v1", "kind": "Pod", "metadata": {"name": "p"}, "spec": {"containers": [{"name": "c", "image": "nginx", "resources": ${resources}}]}}\nEOF`;
    expect(out(pod('{"limits": {"nvidia.com/gpu": 0.5}}'))).toContain('must be an integer');
    expect(out(pod('{"requests": {"nvidia.com/gpu": 1}}'))).toContain('Limit must be set for non overcommitable resources');
    expect(out(pod('{"requests": {"nvidia.com/gpu": 1}, "limits": {"nvidia.com/gpu": 2}}'))).toContain('must be equal to nvidia.com/gpu limit of 2');
    expect(out(pod('{"limits": {"nvidia.com/gpu": 1}}'))).toBe('pod/p created\n');
  });

  it('an update with maxSurge waits for a free card, one with maxUnavailable goes on', () => {
    const { out } = serving(chat({ replicas: 2 }) + '---\n');
    out("sleep 200; kubectl patch deploy chat -n ai -p '{\"spec\":{\"strategy\":{\"rollingUpdate\":{\"maxSurge\":1,\"maxUnavailable\":0}}}}'; kubectl set env deploy/chat -n ai A=1; sleep 300");
    expect(out('kubectl get pods -n ai | grep -c Pending')).toBe('1\n');
    expect(out('kubectl get pods -n ai | grep -c 1/1')).toBe('2\n');
    out("kubectl patch deploy chat -n ai -p '{\"spec\":{\"strategy\":{\"rollingUpdate\":{\"maxSurge\":0,\"maxUnavailable\":1}}}}'; sleep 400");
    expect(out('kubectl rollout status deploy/chat -n ai')).toContain('successfully rolled out');
  });

  it('unready old pods stay while the new one of a surge cannot start', () => {
    const { out } = serving(chat({ replicas: 2, args: [] }));
    out("sleep 200; kubectl patch deploy chat -n ai -p '{\"spec\":{\"strategy\":{\"rollingUpdate\":{\"maxSurge\":1,\"maxUnavailable\":0}}}}'; kubectl set env deploy/chat -n ai A=1; sleep 60");
    expect(out('kubectl get pods -n ai --no-headers | wc -l').trim()).toBe('3');
    expect(out('kubectl get pods -n ai | grep -c Pending')).toBe('1\n');
  });
});
