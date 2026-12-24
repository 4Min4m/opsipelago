/**
 * "Versions this content follows": what the simulated tools print when asked for their version, plus versions no
 * command prints on a fresh workstation, read from the simulator's code. Used by `npm run accuracy` (the report
 * and `src/content/pages/versions.md`, shown on the Sources page); `versions.test.ts` keeps both true.
 * Load the simulator (`src/sim/index`) first.
 */
import { join } from 'node:path';
import { createShell } from '../../src/sim/core';

export const VERSIONS_PAGE = join(__dirname, '../../src/content/pages/versions.md');

interface Probe {
  tool: string;
  command: string;
  /** How many printed lines with a version number to keep (default 1). */
  lines?: number;
  /** Shown in the report only (no version number to show learners). */
  reportOnly?: boolean;
}

const PROBES: Probe[] = [
  { tool: 'Workstation (Ubuntu-like, own name)', command: 'grep ^NAME /etc/os-release', reportOnly: true },
  { tool: 'Kubernetes and kubectl', command: 'kubectl version' },
  { tool: 'Kustomize', command: 'kustomize version' },
  { tool: 'Helm', command: 'helm version --short' },
  { tool: 'Docker Engine', command: 'docker --version' },
  { tool: 'Git', command: 'git --version' },
  { tool: 'Bash', command: 'bash --version' },
  { tool: 'OpenSSL', command: 'openssl version' },
  { tool: 'jq', command: 'jq --version' },
  { tool: 'Python', command: 'python3 --version' },
  { tool: 'Node.js / npm', command: 'node --version; npm --version', lines: 2 },
  { tool: 'AWS CLI', command: 'aws --version' },
  { tool: 'Terraform', command: 'terraform version' },
  { tool: 'Packer', command: 'packer version' },
  { tool: 'Ansible', command: 'ansible --version' },
  { tool: 'Argo CD CLI', command: 'argocd version --client' },
  { tool: 'Vault', command: 'vault version' },
  { tool: 'Istio (istioctl)', command: 'istioctl version --remote=false' },
  { tool: 'cert-manager (cmctl)', command: 'cmctl version --client' },
  { tool: 'Crossplane CLI', command: 'crossplane --version' },
  { tool: 'Prometheus (promtool)', command: 'promtool --version' },
  { tool: 'Alertmanager (amtool)', command: 'amtool --version' },
  { tool: 'Loki (logcli)', command: 'logcli --version' },
  { tool: 'PostgreSQL (psql)', command: 'psql --version' },
  { tool: 'Kafka', command: 'kafka-topics.sh --version' },
  { tool: 'Redis', command: 'redis-cli --version' },
  { tool: 'Trivy', command: 'trivy --version' },
  { tool: 'Syft', command: 'syft version' },
  { tool: 'Gitleaks', command: 'gitleaks version' },
  { tool: 'GitHub CLI', command: 'gh --version' },
  { tool: 'GitLab CLI', command: 'glab --version' },
  { tool: 'MLflow', command: 'mlflow --version' },
  { tool: 'DVC', command: 'dvc --version' },
];

/** Versions no command prints on a fresh workstation; `version` must appear literally in `file` (tested). */
export const FROM_CODE: { tool: string; version: string; file: string }[] = [
  { tool: 'Terraform AWS provider', version: '5.72.1', file: 'src/sim/terraform/providers.ts' },
  { tool: 'Grafana', version: '11.3.0', file: 'src/sim/grafana/types.ts' },
  { tool: 'Falco', version: '0.39.2', file: 'src/sim/falco/defaults.ts' },
  { tool: 'nginx (Ubuntu package)', version: '1.24.0', file: 'src/sim/web/nginx.ts' },
  { tool: 'Ubuntu (servers reached by ssh)', version: '24.04.1 LTS', file: 'src/sim/machines/ssh.ts' },
  { tool: 'containerd (cluster nodes)', version: '1.7.18', file: 'src/sim/kube/cluster.ts' },
  { tool: 'OpenShift Container Platform (`oc` and the cluster)', version: '4.22.3', file: 'src/sim/openshift/types.ts' },
  { tool: 'Kubernetes inside OpenShift', version: 'v1.35.2', file: 'src/sim/openshift/types.ts' },
  { tool: 'etcd', version: '3.5.15', file: 'src/sim/kube/nodes/tools.ts' },
  { tool: 'ingress-nginx controller', version: 'v1.11.3', file: 'src/sim/kube/cluster.ts' },
  { tool: 'Gateway API (Envoy Gateway)', version: 'v1.2.1', file: 'src/sim/gateway/kinds.ts' },
  { tool: 'Envoy proxy', version: 'v1.32.1', file: 'src/sim/gateway/kinds.ts' },
  { tool: 'Headlamp', version: '0.36.0', file: 'src/sim/headlamp/chart.ts' },
  { tool: 'Chaos Mesh', version: 'v2.7.0', file: 'src/sim/kube/chaos.ts' },
  { tool: 'cosign', version: 'v2.4.1', file: 'src/sim/security/cosign.ts' },
  { tool: 'pgAdmin 4 (server mode)', version: '8.14', file: 'src/sim/pgadmin/types.ts' },
  { tool: 'Kafbat UI (Kafka UI)', version: '1.4.2', file: 'src/sim/kafka/ui/service.ts' },
  { tool: 'vLLM (scripted replies)', version: '0.35.0', file: 'src/sim/llm/api.ts' },
  { tool: 'KEDA', version: '2.20.2', file: 'src/sim/keda/index.ts' },
  { tool: 'NVIDIA device plugin (simulated GPUs)', version: 'v0.20.2', file: 'src/sim/kube/gpu.ts' },
  { tool: 'pgvector', version: '0.6.0', file: 'src/sim/pg/extensions.ts' },
  { tool: 'psycopg (in notebooks; a small part)', version: '3.2.3', file: 'src/py/psycopg.ts' },
  { tool: 'Amazon RDS for PostgreSQL engines', version: '17.2, 16.6, 16.4, 16.3, 15.10', file: 'src/sim/aws/rds.ts' },
  { tool: 'boto3 (in Lambda functions)', version: '1.34.145', file: 'src/sim/aws/lambdart.ts' },
];

export interface VersionRow {
  tool: string;
  command: string;
  /** The printed lines kept (those with a version number, else the first line). */
  prints: string[];
  reportOnly: boolean;
}

export function versionRows(): VersionRow[] {
  const sh = createShell();
  return PROBES.map((p) => {
    const text = sh.run(p.command).output.map((o) => o.text).join('');
    const lines = text.split('\n').map((l) => l.trim()).filter(Boolean);
    const versioned = lines.filter((l) => /\d+\.\d+/.test(l));
    return { tool: p.tool, command: p.command, prints: (versioned.length ? versioned : lines).slice(0, p.lines ?? 1), reportOnly: !!p.reportOnly };
  });
}

/** The first version number in a printed line ("aws-cli/2.22.2 Python/…" → "2.22.2"). */
export function versionIn(line: string): string {
  return /v?\d+\.\d+(\.\d+)?/.exec(line)?.[0] ?? line;
}

/** The table on the Sources page. */
export function versionsPage(): string {
  const rows = [
    ...versionRows()
      .filter((r) => !r.reportOnly)
      .map((r) => [r.tool, [...new Set(r.prints.map(versionIn))].join(' / ')]),
    ...FROM_CODE.map((r) => [r.tool, r.version]),
  ];
  return [
    '<!-- Generated by `npm run accuracy` (scripts/lib/versions.ts) from what the simulator prints; do not edit. -->',
    '',
    '| Tool | Version |',
    '|---|---|',
    ...rows.map(([t, v]) => `| ${t} | ${v} |`),
    '',
  ].join('\n');
}
