/** Validator checks for observability and security missions. */
import { activeAlerts, amAlerts, promQuery } from '../sim/obs';
import { allLines, runLogQL } from '../sim/obs/logql';
import { searchTraces } from '../sim/obs/tempo';
import { tracesBetween } from '../sim/obs/traces';
import { reach } from '../sim/machines';
import { sshdEffective } from '../sim/security/hardening';
import { secretFindings } from '../sim/security/gitleaks';
import { Cert, unpem } from '../sim/security/tls';
import { configFindings, scanImage } from '../sim/security/trivy';
import { readPublic, resolve as resolveImage } from '../sim/security/cosign';
import { commitTree, findRepo, revList } from '../sim/git/repo';
import type { SimState } from '../sim/state';
import { Vfs } from '../sim/vfs/vfs';
import type { Check } from './types';
import { OPS_CHECK_TYPES } from './checkTypes';

export { OPS_CHECK_TYPES };
import { hostState } from './hosts';
import { getObj, resourceFor } from '../sim/kube/cluster';
import { reconcile } from '../sim/kube/controllers';
import { syncKinds } from '../sim/kube/extensions';

export type OpsCheck = Extract<Check, { type: 'promqlMatches' | 'logqlMatches' | 'traceqlMatches' | 'tracesIngested' | 'alertState' | 'ruleLoaded' | 'trivyClean' | 'configClean' | 'secretsClean' | 'awsKey' | 'reachable' | 'sshdSetting' | 'certFile' | 'imageSigned' | 'crossplaneReady' }>;


const rootVfs = (s: SimState) => new Vfs(s.fs, { name: 'root', groups: ['root'] });
const read = (s: SimState, p: string) => {
  try {
    return rootVfs(s).readFile(p);
  } catch {
    return null;
  }
};

function vectorOf(state: SimState, q: string): Map<string, number> | null {
  try {
    const v = promQuery(state, q);
    if (v.type === 'scalar') return new Map([['{}', v.v]]);
    if (v.type !== 'vector') return null;
    return new Map(v.v.map((s) => [JSON.stringify(Object.entries(s.labels).filter(([k]) => k !== '__name__').sort()), s.value]));
  } catch {
    return null;
  }
}

/** A LogQL answer as comparable keys: lines (time + text) or series (labels → value). */
function logqlAnswer(state: SimState, q: string, since: number): { lines?: Set<string>; vector?: Map<string, number> } | null {
  try {
    const r = runLogQL(state, q, { since, limit: Number.MAX_SAFE_INTEGER, lines: allLines(state) });
    if (r.streams) return { lines: new Set(r.streams.map((s) => `${s.t} ${s.line}`)) };
    return { vector: new Map((r.vector ?? []).map((s) => [JSON.stringify(Object.entries(s.labels).sort()), s.value])) };
  } catch {
    return null;
  }
}

export function evaluateOps(check: OpsCheck, state: SimState): boolean {
  switch (check.type) {
    case 'crossplaneReady': {
      if (!state.kube) return false;
      const ks = reconcile(state);
      syncKinds(ks);
      const res = resourceFor(check.kind);
      if (!res) return false;
      const o = getObj(ks, res.kind, res.namespaced ? (check.namespace ?? 'default') : undefined, check.name);
      if (!o) return false;
      const ready = (o.status?.conditions ?? []).some((c: { type: string; status: string }) => c.type === 'Ready' && c.status === 'True');
      const synced = (o.status?.conditions ?? []).some((c: { type: string; status: string }) => c.type === 'Synced' && c.status === 'True');
      return check.ready === false ? !ready : ready && synced;
    }
    case 'promqlMatches': {
      const text = read(state, check.file);
      if (text === null) return false;
      const q = text.split('\n').filter((l) => !l.trim().startsWith('#')).join(' ').trim();
      if (!q) return false;
      const got = vectorOf(state, q);
      const want = vectorOf(state, check.reference);
      if (!got || !want || got.size !== want.size || !want.size) return false;
      const tol = check.tolerance ?? 0.02;
      for (const [k, v] of want) {
        const g = got.get(k);
        if (g === undefined || Math.abs(g - v) > Math.max(1e-9, Math.abs(v) * tol)) return false;
      }
      return true;
    }
    case 'logqlMatches': {
      const text = read(state, check.file);
      if (text === null) return false;
      const q = text.split('\n').filter((l) => !l.trim().startsWith('#')).join(' ').trim();
      if (!q) return false;
      const since = check.since ?? 3600;
      const got = logqlAnswer(state, q, since);
      const want = logqlAnswer(state, check.reference, since);
      if (!got || !want) return false;
      if (want.lines) return !!got.lines && want.lines.size > 0 && got.lines.size === want.lines.size && [...want.lines].every((l) => got.lines!.has(l));
      if (!got.vector || got.vector.size !== want.vector!.size || !want.vector!.size) return false;
      const tol = check.tolerance ?? 0.02;
      for (const [k, v] of want.vector!) {
        const g = got.vector.get(k);
        if (g === undefined || Math.abs(g - v) > Math.max(1e-9, Math.abs(v) * tol)) return false;
      }
      return true;
    }
    case 'traceqlMatches': {
      const text = read(state, check.file);
      if (text === null) return false;
      const q = text.split('\n').filter((l) => !l.trim().startsWith('#')).join(' ').trim();
      if (!q) return false;
      const ids = (query: string) => {
        try {
          return new Set(searchTraces(state, query, state.clock - (check.since ?? 3600) * 1000, state.clock, 100000).map((m) => m.trace.traceId));
        } catch {
          return undefined;
        }
      };
      const got = ids(q);
      const want = ids(check.reference);
      return !!got && !!want && want.size > 0 && got.size === want.size && [...want].every((id) => got.has(id));
    }
    case 'tracesIngested': {
      let n = 0;
      for (const tr of tracesBetween(state, state.clock - (check.within ?? 60) * 1000, state.clock)) {
        if ((!check.service || tr.spans.some((s) => s.service === check.service)) && ++n >= (check.min ?? 1)) return true;
      }
      return false;
    }
    case 'alertState': {
      const alerts = activeAlerts(state).filter((a) => a.name === check.name && Object.entries(check.labels ?? {}).every(([k, v]) => a.labels[k] === v));
      const want = check.state ?? 'firing';
      if (want === 'silenced') return amAlerts(state).some((a) => a.name === check.name && a.silenced && Object.entries(check.labels ?? {}).every(([k, v]) => a.labels[k] === v) && (!check.comment || !!state.obs?.silences.find((s) => s.id === a.silenced)?.comment.includes(check.comment)));
      if (want === 'inactive') return alerts.length === 0;
      if (want === 'active') return alerts.length > 0;
      return alerts.some((a) => a.state === want);
    }
    case 'ruleLoaded': {
      activeAlerts(state);
      const rules = (state.obs?.loaded?.groups ?? []).flatMap((g) => g.rules);
      const r = rules.find((x) => x.alert === check.name || x.record === check.name);
      if (!r) return false;
      if (check.for && r.for !== check.for) return false;
      return Object.entries(check.labels ?? {}).every(([k, v]) => r.labels?.[k] === v);
    }
    case 'trivyClean': {
      const r = scanImage(state, check.image);
      if (!r) return false;
      const sev = check.severity ?? ['HIGH', 'CRITICAL'];
      return r.targets.every((t) => !t.vulns.some((v) => sev.includes(v.severity)));
    }
    case 'configClean': {
      const sev = check.severity ?? ['HIGH', 'CRITICAL'];
      const res = configFindings(rootVfs(state), check.path);
      if (!res.length) return false;
      return res.every((r) => !r.found.some((m) => sev.includes(m.severity) && (!check.ids || check.ids.includes(m.id))));
    }
    case 'secretsClean': {
      const v = rootVfs(state);
      if (check.history) {
        const repo = findRepo(state, v, check.path);
        if (!repo) return false;
        for (const sha of revList(repo, Object.values(repo.heads))) {
          for (const e of Object.values(commitTree(repo, sha))) if (secretFindings(repo.objects.blobs[e.sha] ?? '').length) return false;
        }
        return true;
      }
      let clean = true;
      v.walk(check.path, (p, n) => {
        if (n.type === 'file' && !p.includes('/.git/') && secretFindings(n.content).length) clean = false;
      });
      return clean;
    }
    case 'awsKey': {
      const k = state.aws?.keys[check.id];
      if (check.exists === false) return !k;
      if (!k) return check.status === 'Inactive' ? false : false;
      return (k.status ?? 'Active') === (check.status ?? 'Active');
    }
    case 'reachable': {
      const m = hostState(state, check.host);
      if (!m?.machine) return false;
      return (reach(state, m, m.machine.ip, check.port) === 'ok') === check.open;
    }
    case 'sshdSetting':
      return (sshdEffective(state)[check.key.toLowerCase()] ?? '').toLowerCase() === String(check.value).toLowerCase();
    case 'imageSigned': {
      let ref = check.ref;
      if (ref.includes('{sha}')) {
        // The head commit of `repo` (`branch`, default main): images a pipeline tags with github.sha.
        const sha = check.repo ? state.git?.remotes[check.repo]?.heads[check.branch ?? 'main'] : undefined;
        if (!sha) return false;
        ref = ref.replace('{sha}', sha);
      }
      const img = resolveImage(state, ref);
      const pub = read(state, check.publicKey);
      const keyId = pub ? readPublic(pub) : undefined;
      if (typeof img === 'string' || !keyId) return false;
      const key = `${img.repo}@sha256:${img.digest}`;
      if (check.attestation) return (state.registry?.attestations?.[key] ?? []).some((e) => e.keyId === keyId && e.type === check.attestation);
      return (state.registry?.signatures?.[key] ?? []).some((e) => e.keyId === keyId);
    }
    case 'certFile': {
      const text = read(state, check.path);
      const c = text ? unpem<Cert>('cert', text)[0] : undefined;
      if (!c) return false;
      if (c.notAfter < state.clock + (check.minDays ?? 1) * 86400000) return false;
      if (check.san && !c.sans.includes(check.san)) return false;
      return true;
    }
  }
}

export function describeOps(check: OpsCheck): string {
  switch (check.type) {
    case 'crossplaneReady':
      return `${check.kind} \`${check.name}\` should be ${check.ready === false ? 'not ready' : 'Synced and Ready'}`;
    case 'promqlMatches':
      return `the query in \`${check.file}\` should return the right series and values`;
    case 'logqlMatches':
      return `the LogQL query in \`${check.file}\` should return the right ${/^\s*\{/.test(check.reference) ? 'lines' : 'series and values'}`;
    case 'traceqlMatches':
      return `the TraceQL query in \`${check.file}\` should find the right traces`;
    case 'tracesIngested':
      return `Tempo should receive ${check.min && check.min > 1 ? `at least ${check.min} ` : ''}new traces${check.service ? ` from \`${check.service}\`` : ''} (in the last ${check.within ?? 60} s)`;
    case 'alertState':
      return `alert \`${check.name}\`${check.labels ? ` (${Object.entries(check.labels).map(([k, v]) => `${k}=${v}`).join(', ')})` : ''} should be ${check.state === 'active' ? 'pending or firing' : check.state ?? 'firing'}`;
    case 'ruleLoaded':
      return `Prometheus should have loaded the rule \`${check.name}\``;
    case 'trivyClean':
      return `\`trivy image ${check.image}\` should find no ${(check.severity ?? ['HIGH', 'CRITICAL']).join('/')} vulnerabilities`;
    case 'configClean':
      return `\`trivy config ${check.path}\` should report no ${(check.severity ?? ['HIGH', 'CRITICAL']).join('/')} misconfigurations`;
    case 'secretsClean':
      return `no secrets should be left in \`${check.path}\`${check.history ? ' (including git history)' : ''}`;
    case 'awsKey':
      return check.exists === false ? `access key \`${check.id}\` should be deleted` : `access key \`${check.id}\` should be ${check.status ?? 'Active'}`;
    case 'reachable':
      return `port ${check.port} on \`${check.host}\` should be ${check.open ? 'reachable' : 'blocked'} from your workstation`;
    case 'sshdSetting':
      return `the running sshd should use \`${check.key} ${check.value}\``;
    case 'imageSigned':
      return `\`${check.ref.replace('{sha}', '<commit>')}\` should be ${check.attestation ? `attested (${check.attestation})` : 'signed'} with the key in \`${check.publicKey}\``;
    case 'certFile':
      return `\`${check.path}\` should hold a certificate valid for at least ${check.minDays ?? 1} more days${check.san ? ` covering ${check.san}` : ''}`;
  }
}
