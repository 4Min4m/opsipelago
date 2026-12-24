/** A small cluster with GPU nodes, NVIDIA's plugin and a model on a volume, for the tests of GPUs, vLLM in pods and KEDA. */
import '../../game/packs/all';
import { buildInitialState } from '../../game/initialState';
import type { InitialStateSpec } from '../../game/types';
import { createShell } from '../index';

export const CONFIG = { architectures: ['ScriptedForCausalLM'], model_type: 'scripted', max_position_embeddings: 131072, num_hidden_layers: 32, num_attention_heads: 32, num_key_value_heads: 8, hidden_size: 4096 };

const BASE = `apiVersion: v1
kind: Namespace
metadata: {name: ai}
---
apiVersion: apps/v1
kind: DaemonSet
metadata: {name: nvidia-device-plugin-daemonset, namespace: kube-system}
spec:
  selector: {matchLabels: {name: nvidia-device-plugin-ds}}
  template:
    metadata: {labels: {name: nvidia-device-plugin-ds}}
    spec:
      nodeSelector: {nvidia.com/gpu.present: "true"}
      tolerations: [{key: nvidia.com/gpu, operator: Exists, effect: NoSchedule}]
      containers: [{name: ctr, image: "nvcr.io/nvidia/k8s-device-plugin:v0.20.2"}]
---
apiVersion: v1
kind: PersistentVolume
metadata: {name: models}
spec: {capacity: {storage: 100Gi}, accessModes: [ReadOnlyMany], storageClassName: "", nfs: {server: nas, path: /models}, claimRef: {name: models, namespace: ai}}
---
apiVersion: v1
kind: PersistentVolumeClaim
metadata: {name: models, namespace: ai}
spec: {accessModes: [ReadOnlyMany], storageClassName: "", volumeName: models, resources: {requests: {storage: 100Gi}}}
---
apiVersion: v1
kind: Service
metadata: {name: chat, namespace: ai}
spec: {type: NodePort, selector: {app: chat}, ports: [{port: 8000, nodePort: 30800}]}
`;

export interface ChatOptions {
  args?: string[];
  gpu?: boolean;
  tolerate?: boolean;
  replicas?: number;
}

export const chat = ({ args = ['--max-model-len=12288'], gpu = true, tolerate = true, replicas = 1 }: ChatOptions = {}) => `---
apiVersion: apps/v1
kind: Deployment
metadata: {name: chat, namespace: ai}
spec:
  replicas: ${replicas}
  selector: {matchLabels: {app: chat}}
  template:
    metadata: {labels: {app: chat}}
    spec:
      tolerations: ${tolerate ? '[{key: nvidia.com/gpu, operator: Exists, effect: NoSchedule}]' : '[]'}
      containers:
        - name: vllm
          image: vllm/vllm-openai:v0.35.0
          args: ${JSON.stringify(['/models/chat', '--served-model-name=chat', ...args])}
          ports: [{containerPort: 8000}]
          resources: {requests: {cpu: "1", memory: 3Gi}${gpu ? ', limits: {nvidia.com/gpu: 1}' : ''}}
          readinessProbe: {httpGet: {path: /health, port: 8000}}
          volumeMounts: [{name: models, mountPath: /models}]
      volumes: [{name: models, persistentVolumeClaim: {claimName: models}}]
`;

export const PROM = `global: {scrape_interval: 15s}
scrape_configs:
  - job_name: vllm
    kubernetes_sd_configs: [{role: pod, namespaces: {names: [ai]}}]
    relabel_configs:
      - {source_labels: [__meta_kubernetes_pod_label_app], regex: chat, action: keep}
      - {source_labels: [__meta_kubernetes_pod_name], target_label: pod}
`;

export function serving(manifests: string, extra: Partial<InitialStateSpec> = {}, nodes = 2) {
  const state = buildInitialState({
    kubeGpus: Array.from({ length: nodes }, (_, i) => ({ node: `gpu${i + 1}`, count: 1, product: 'NVIDIA-L4', memoryGi: 22.5, taint: true, cpu: '8', memory: '32Gi' })),
    kubeVolumes: { models: { chat: { 'config.json': JSON.stringify(CONFIG), 'model.safetensors.index.json': '{"metadata": {"total_size": 16060522496}}', 'replies.yaml': 'replies:\n  - ask: [open]\n    say: [{ text: From ten to six. }]\n' } } },
    kubeManifests: BASE + manifests,
    setupAge: 5,
    ...extra,
  });
  const shell = createShell(state);
  const out = (cmd: string) => {
    const r = shell.run(cmd);
    return r.output.map((c) => c.text).join('');
  };
  return { state, out };
}
