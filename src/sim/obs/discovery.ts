/**
 * Prometheus's service discovery on the lab's cluster: `kubernetes_sd_configs` with `role: pod` finds every pod (one
 * target per container port), and `relabel_configs` keeps and labels them. Discovered pods are scraped on each step of the
 * cluster, so what happened during a long `sleep` is there afterwards.
 */
import { listObjs } from '../kube/cluster';
import { isPodReady, podHttp } from '../kube/controllers';
import { podWeb } from '../kube/extensions';
import type { J, KObj } from '../kube/types';
import { parseUrl } from '../net';
import type { SimState } from '../state';

export interface RelabelRule {
  source_labels?: string[];
  separator?: string;
  regex?: string | number;
  target_label?: string;
  replacement?: string;
  action?: string;
}

type Labels = Record<string, string>;
const safe = (s: string) => s.replace(/[^a-zA-Z0-9_]/g, '_');

/** relabel_configs: the new labels, or null when a rule drops the target. */
export function relabel(labels: Labels, rules: RelabelRule[]): Labels | null {
  let out = { ...labels };
  for (const r of rules) {
    const re = new RegExp(`^(?:${r.regex ?? '(.*)'})$`);
    const value = (r.source_labels ?? []).map((l) => out[l] ?? '').join(r.separator ?? ';');
    const action = r.action ?? 'replace';
    if (action === 'keep' && !re.test(value)) return null;
    if (action === 'drop' && re.test(value)) return null;
    if (action === 'labelmap') for (const [k, v] of Object.entries(out)) if (re.test(k)) out[k.replace(re, r.replacement ?? '$1')] = v;
    if (action === 'labeldrop') out = Object.fromEntries(Object.entries(out).filter(([k]) => !re.test(k)));
    if (action === 'replace' && r.target_label && re.test(value)) {
      const v = value.replace(re, (r.replacement ?? '$1').replace(/\$\{(\d+)\}/g, '$$$1'));
      if (v) out[r.target_label] = v;
      else delete out[r.target_label];
    }
  }
  return out;
}

export interface PodTarget {
  labels: Labels;
  address: string;
  scrapeUrl: string;
}

export function discoverPods(state: SimState, job: string, path: string, scheme: string, namespaces: string[] | undefined, rules: RelabelRule[]): PodTarget[] {
  if (!state.kube) return [];
  return listObjs(state.kube, 'Pod').flatMap((p) => {
    if (!p.status?.podIP || (namespaces && !namespaces.includes(p.metadata.namespace!))) return [];
    const meta: Labels = {
      __meta_kubernetes_namespace: p.metadata.namespace!,
      __meta_kubernetes_pod_name: p.metadata.name,
      __meta_kubernetes_pod_ip: p.status.podIP,
      __meta_kubernetes_pod_node_name: p.spec.nodeName ?? '',
      __meta_kubernetes_pod_phase: p.status.phase ?? '',
      __meta_kubernetes_pod_ready: String(isPodReady(p)),
    };
    for (const [k, v] of Object.entries(p.metadata.labels ?? {})) Object.assign(meta, { [`__meta_kubernetes_pod_label_${safe(k)}`]: v, [`__meta_kubernetes_pod_labelpresent_${safe(k)}`]: 'true' });
    for (const [k, v] of Object.entries(p.metadata.annotations ?? {})) Object.assign(meta, { [`__meta_kubernetes_pod_annotation_${safe(k)}`]: v, [`__meta_kubernetes_pod_annotationpresent_${safe(k)}`]: 'true' });
    const ports: J[] = (p.spec.containers ?? []).flatMap((c: J) => (c.ports?.length ? c.ports : [{}]).map((x: J) => ({ ...x, container: c.name })));
    return ports.flatMap((x) => {
      const labels = relabel(
        {
          ...meta,
          __address__: x.containerPort ? `${p.status.podIP}:${x.containerPort}` : p.status.podIP,
          __metrics_path__: path,
          __scheme__: scheme,
          __meta_kubernetes_pod_container_name: x.container,
          ...(x.containerPort ? { __meta_kubernetes_pod_container_port_number: String(x.containerPort) } : {}),
          ...(x.name ? { __meta_kubernetes_pod_container_port_name: x.name } : {}),
          job,
        },
        rules,
      );
      if (!labels) return [];
      const address = labels.__address__;
      const shown = Object.fromEntries(Object.entries({ instance: address, ...labels }).filter(([k]) => !k.startsWith('__')));
      return [{ labels: shown, address, scrapeUrl: `${labels.__scheme__}://${address}${labels.__metrics_path__}` }];
    });
  });
}

/** One scrape of a pod as of `at`: the text it serves, or the error Prometheus shows. */
export function scrapePod(state: SimState, url: string, at: number): { text: string } | { error: string } {
  const req = parseUrl(url);
  const ks = state.kube!;
  const pod: KObj | undefined = req ? listObjs(ks, 'Pod').find((p) => p.status?.podIP === req.host) : undefined;
  if (!req || !pod) return { error: `Get "${url}": context deadline exceeded` };
  const answering = Object.values(ks.runtime[pod.metadata.uid]?.containers ?? {}).some((c) => c.state === 'running' && c.listen.includes(req.port) && at >= c.answersFrom);
  if (!answering) return { error: `Get "${url}": dial tcp ${req.host}:${req.port}: connect: connection refused` };
  const web = podWeb(state, ks, pod, req.port, req, { silent: true });
  if (web) return web.kind === 'error' ? { error: `Get "${url}": ${web.message}` } : web.res.status === 200 ? { text: web.res.body } : { error: `server returned HTTP status ${web.res.status}` };
  const r = podHttp(ks, pod, req.port, req.path, at);
  return r.error ? { error: r.error } : r.status === 200 ? { text: r.body ?? '' } : { error: `server returned HTTP status ${r.status}` };
}
