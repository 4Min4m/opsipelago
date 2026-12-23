/** Validator checks for observability and security missions. */
import { activeAlerts, amAlerts, promQuery } from '../sim/obs';
import { advanceAm, amAlertViews, runningConfig, silences } from '../sim/obs/alertmanager';
import { silenceMatchers, silenceState } from '../sim/obs/alertmanager/engine';
import { matchesAll, routesFor } from '../sim/obs/alertmanager/config';

const labelText = (l: Record<string, string>) => Object.entries(l).map(([k, v]) => `${k}=${v}`).join(', ');
import { allLines, runLogQL } from '../sim/obs/logql';
import { searchTraces } from '../sim/obs/tempo';
import { tracesBetween } from '../sim/obs/traces';
import { reach } from '../sim/machines';
import { sshdEffective } from '../sim/security/hardening';
import { secretFindings } from '../sim/security/gitleaks';
import { Cert, unpem } from '../sim/security/tls';
import { lineages } from '../sim/certbot';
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

export type OpsCheck = Extract<Check, { type: 'promqlMatches' | 'logqlMatches' | 'traceqlMatches' | 'tracesIngested' | 'alertState' | 'amRoute' | 'amAlert' | 'amSilence' | 'amNotified' | 'ruleLoaded' | 'trivyClean' | 'configClean' | 'secretsClean' | 'awsKey' | 'reachable' | 'sshdSetting' | 'certFile' | 'certbotCert' | 'tlsServed' | 'imageSigned' | 'crossplaneReady' }>;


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
    case 'amRoute': {
      const c = runningConfig(state);
      if (!c) return false;
      const got = [...new Set(routesFor(c, check.labels).map((r) => r.receiver))].sort();
      return got.join() === [...check.receivers].sort().join();
    }
    case 'amAlert': {
      const list = amAlertViews(state).filter((a) => a.labels.alertname === check.name && Object.entries(check.labels ?? {}).every(([k, v]) => a.labels[k] === v));
      if (check.state === 'absent') return list.length === 0;
      return list.length > 0 && list.every((a) => (check.state === 'silenced' ? a.silencedBy.length > 0 : check.state === 'inhibited' ? a.inhibitedBy.length > 0 : a.state === check.state));
    }
    case 'amSilence': {
      advanceAm(state);
      const active = silences(state).filter((x) => silenceState(x, state.clock) === 'active');
      const covers = (x: (typeof active)[number], labels: Record<string, string>) => matchesAll(silenceMatchers(x), labels);
      if (check.notMatches?.some((l) => active.some((x) => covers(x, l)))) return false;
      if (!check.matches) return true;
      return active.some((x) => covers(x, check.matches!) && (!check.maxHours || x.endsAt - state.clock <= check.maxHours * 3600_000) && (!check.comment || x.comment.toLowerCase().includes(check.comment.toLowerCase())));
    }
    case 'amNotified': {
      advanceAm(state);
      return (state.obs?.am?.sent ?? []).some((n) => !n.error && n.receiver === check.receiver && (!check.status || n.status === check.status) && (!check.alertname || n.alerts.some((a) => a.labels.alertname === check.alertname && (!check.status || a.status === check.status))));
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
    case 'certbotCert': {
      const lin = lineages(state).find((l) => l.name === check.name);
      if (!lin) return false;
      if (check.domains && [...lin.cert.sans].sort().join(',') !== [...check.domains].sort().join(',')) return false;
      if (lin.cert.notAfter < state.clock + (check.minDays ?? 1) * 86400000) return false;
      if (lin.staging !== (check.staging ?? false)) return false;
      if (check.reloadsNginx) {
        const p = lin.conf.params;
        const mentions = (t: string | undefined) => !!t && /nginx/.test(t) && /(reload|restart|-s\s+reload)/.test(t);
        if (p.installer === 'nginx' || mentions(p.renew_hook)) return true;
        const v = new Vfs(state.fs, { name: 'root', groups: ['root'] });
        const dir = '/etc/letsencrypt/renewal-hooks/deploy';
        if (!v.exists(dir)) return false;
        return v.readdir(dir).some((f) => {
          const node = v.lookup(`${dir}/${f}`);
          return node.type === 'file' && (node.mode & 0o111) !== 0 && mentions(v.readFile(`${dir}/${f}`));
        });
      }
      return true;
    }
    case 'tlsServed': {
      const port = String(check.port ?? 443);
      const proc = state.processes.find((p) => p.tlsPorts?.[port] || (p.tls && p.ports?.includes(Number(port))));
      const served = proc?.tlsPorts?.[port] ? (proc.tlsPorts[port][check.host] ?? proc.tlsPorts[port]['']) : proc?.tls;
      const file = read(state, check.matchesFile);
      const a = served ? unpem<Cert>('cert', served)[0] : undefined;
      const b = file ? unpem<Cert>('cert', file)[0] : undefined;
      return !!a && !!b && a.serial === b.serial;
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
    case 'amRoute':
      return `Alertmanager should route alerts with ${labelText(check.labels)} to ${check.receivers.map((r) => `\`${r}\``).join(' and ')}${check.receivers.length > 1 ? '' : ' only'}`;
    case 'amAlert':
      return check.state === 'absent' ? `Alertmanager should hold no \`${check.name}\` alert${check.labels ? ` with ${labelText(check.labels)}` : ''}` : `Alertmanager's \`${check.name}\` alert${check.labels ? ` (${labelText(check.labels)})` : ''} should be ${check.state}`;
    case 'amSilence':
      return [check.matches && `an active silence should cover ${labelText(check.matches)}${check.maxHours ? ` for at most ${check.maxHours} h` : ''}${check.comment ? ` with \`${check.comment}\` in its comment` : ''}`, check.notMatches?.length && `no active silence should cover ${check.notMatches.map(labelText).join(' or ')}`].filter(Boolean).join('; ');
    case 'amNotified':
      return `receiver \`${check.receiver}\` should get a notification${check.alertname ? ` about \`${check.alertname}\`` : ''}${check.status ? ` (${check.status})` : ''}`;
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
    case 'certbotCert':
      return `certbot should hold the certificate \`${check.name}\`${check.domains ? ` for ${check.domains.join(', ')}` : ''}, ${check.staging ? 'from the staging CA' : "from Let's Encrypt production"}, valid for at least ${check.minDays ?? 1} more days${check.reloadsNginx ? ', with renewals that reload nginx' : ''}`;
    case 'tlsServed':
      return `the web server should present the certificate in \`${check.matchesFile}\` for ${check.host}`;
    case 'certFile':
      return `\`${check.path}\` should hold a certificate valid for at least ${check.minDays ?? 1} more days${check.san ? ` covering ${check.san}` : ''}`;
  }
}
