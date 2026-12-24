/** Validator checks for MLOps missions: tracking runs, the model registry, DVC data and pipelines, model servers, LLM servers. */
import { abs, cacheDir, findRoot, hashPath, objectsOf, Project, readDvcFiles, readLock, readStages, remoteDir, trackedOuts, atHead } from '../sim/dvc/repo';
import { httpRequest, parseUrl } from '../sim/net';
import type { SimState } from '../sim/state';
import { findModel, findRun } from '../sim/ml/tracking';
import type { TrackingStore } from '../sim/ml/types';
import { dirname } from '../sim/vfs/path';
import { Vfs } from '../sim/vfs/vfs';
import type { Check } from './types';
import { ML_CHECK_TYPES } from './checkTypes';

export { ML_CHECK_TYPES };

export type MlCheck = Extract<Check, { type: (typeof ML_CHECK_TYPES)[number] }>;

const rootVfs = (s: SimState) => new Vfs(s.fs, { name: 'root', groups: ['root'] });

function storeOf(state: SimState, key: string): TrackingStore | undefined {
  return key.startsWith('/') ? state.ml?.local[key.replace(/\/$/, '')] : state.ml?.servers[key];
}

function projectFor(state: SimState, path: string): Project | null {
  const vfs = rootVfs(state);
  const root = findRoot(vfs, vfs.isDir(path) ? path : dirname(path));
  return root ? { root, vfs, state } : null;
}

function call(state: SimState, url: string, body?: string): string | null {
  const req = parseUrl(url, body === undefined ? 'GET' : 'POST');
  if (!req) return null;
  if (body !== undefined) {
    req.body = body;
    req.headers = { 'content-type': 'application/json' };
  }
  const r = httpRequest(state, req, { silent: true });
  return r.kind === 'response' && r.res.status === 200 ? r.res.body : null;
}

function llmReply(c: Extract<MlCheck, { type: 'llmReply' }>, state: SimState): boolean {
  const texts = new Set<string>();
  try {
    const body = JSON.parse(rootVfs(state).readFile(c.request)) as Record<string, unknown>;
    for (let i = 0; i < (c.times ?? 1); i++) {
      const res = call(state, c.url, JSON.stringify({ ...body, stream: false, stream_options: undefined, seed: body.seed ?? 1000 + i }));
      if (res === null) return false;
      const { choices } = JSON.parse(res) as { choices: { message: { content: string }; finish_reason: string }[] };
      for (const { message, finish_reason } of choices) {
        texts.add(message.content);
        if (c.finish && finish_reason !== c.finish) return false;
        if (c.text !== undefined && !new RegExp(c.text).test(message.content)) return false;
        if (c.json) {
          const got = JSON.parse(message.content) as Record<string, unknown> | null;
          if (!got || Object.entries(c.json).some(([k, v]) => JSON.stringify(got[k]) !== JSON.stringify(v))) return false;
        }
      }
    }
  } catch {
    return false; // no such file, or no valid JSON in the request or in an answer
  }
  return texts.size >= (c.distinct ?? 1);
}

function llmServer(c: Extract<MlCheck, { type: 'llmServer' }>, state: SimState): boolean {
  const res = call(state, `${c.url}/v1/models`);
  if (res === null) return false;
  const m = (JSON.parse(res) as { data?: { id: string; max_model_len: number }[] }).data?.[0];
  if (!m || (c.model !== undefined && m.id !== c.model) || !(m.max_model_len >= (c.minContext ?? 0))) return false;
  if (!c.answered) return true;
  const done = [...(call(state, `${c.url}/metrics`) ?? '').matchAll(/^vllm:request_success_total\{.*\} (\S+)$/gm)].reduce((a, x) => a + Number(x[1]), 0);
  return done >= c.answered;
}

export function evaluateMl(check: MlCheck, state: SimState): boolean {
  switch (check.type) {
    case 'llmReply':
      return llmReply(check, state);
    case 'llmServer':
      return llmServer(check, state);
    case 'mlRun': {
      const s = storeOf(state, check.store);
      if (!s) return false;
      const exp = check.experiment ? s.experiments.find((e) => e.name === check.experiment && e.lifecycle === 'active') : undefined;
      if (check.experiment && !exp) return false;
      const runs = s.runs.filter((r) => {
        if (r.lifecycle === 'deleted') return false;
        if (exp && r.experimentId !== exp.id) return false;
        if (Object.entries(check.tags ?? {}).some(([k, v]) => r.tags[k] !== v)) return false;
        if (check.metric) {
          const v = r.metrics[check.metric];
          if (v === undefined || (check.min !== undefined && v < check.min) || (check.max !== undefined && v > check.max)) return false;
        }
        if (check.best && check.metric) {
          // The run holds the experiment's best value of the metric (highest, or lowest with `lowest`).
          const vals = s.runs.filter((x) => x.lifecycle !== 'deleted' && (!exp || x.experimentId === exp.id)).map((x) => x.metrics[check.metric!]).filter((x) => x !== undefined);
          if (r.metrics[check.metric] !== (check.best === 'lowest' ? Math.min(...vals) : Math.max(...vals))) return false;
        }
        return Object.entries(check.params ?? {}).every(([k, v]) => r.params[k] !== undefined && Number(r.params[k]) === Number(v) || r.params[k] === v);
      });
      if (check.maxRuns !== undefined) return runs.length <= check.maxRuns && runs.length >= (check.minRuns ?? 0);
      return runs.length >= (check.minRuns ?? 1);
    }
    case 'mlModel': {
      const s = storeOf(state, check.store);
      const m = s && findModel(s, check.name);
      if (!s || !m || m.versions.length < (check.minVersions ?? 1)) return false;
      let version = m.versions[m.versions.length - 1];
      if (check.alias) {
        const n = m.aliases[check.alias];
        const v = m.versions.find((x) => x.version === n);
        if (!v || (check.version !== undefined && v.version !== check.version)) return false;
        version = v;
      }
      if (check.metric) {
        const v = findRun(s, version.runId)?.metrics[check.metric];
        if (v === undefined || v < (check.min ?? -Infinity)) return false;
      }
      if (check.description !== undefined && !(m.description ?? '').toLowerCase().includes(check.description.toLowerCase())) return false;
      if (Object.entries(check.modelTags ?? {}).some(([k, v]) => m.tags?.[k] !== v)) return false;
      for (const [n, want] of Object.entries(check.versionTags ?? {})) {
        const v = m.versions.find((x) => x.version === Number(n));
        if (!v || Object.entries(want).some(([k, val]) => v.tags?.[k] !== val)) return false;
      }
      if (check.fromRunParams) {
        // The version (the alias's, else the newest) comes from a run with these params.
        const r = findRun(s, version.runId);
        if (!r || Object.entries(check.fromRunParams).some(([k, v]) => r.params[k] !== v && Number(r.params[k]) !== Number(v))) return false;
      }
      return true;
    }
    case 'dvcTracked': {
      const p = projectFor(state, check.path);
      if (!p) return false;
      const rel = check.path.slice(p.root.length + 1);
      const out = trackedOuts(p).find((o) => o.path === rel);
      const h = hashPath(p, check.path);
      if (!out?.md5 || !h || h.md5 !== out.md5) return false;
      if (check.remote) {
        try {
          if (!objectsOf(p.vfs, remoteDir(p).dir, out.md5)) return false;
        } catch {
          return false;
        }
      }
      if (check.committed) {
        const pointer = readDvcFiles(p).find((f) => f.outs.some((o) => o.path === rel));
        const file = pointer ? pointer.path : 'dvc.lock';
        let now: string | null = null;
        try {
          now = p.vfs.readFile(abs(p, file));
        } catch {
          return false;
        }
        if (atHead(p, file) !== now) return false;
      }
      return objectsOf(p.vfs, cacheDir(p), out.md5) !== null;
    }
    case 'dvcStage': {
      const vfs = rootVfs(state);
      const p: Project = { root: check.dir, vfs, state };
      let stage;
      try {
        stage = readStages(p).find((s) => s.name === check.stage);
      } catch {
        return false;
      }
      if (!stage) return false;
      if (check.upToDate === false) return true;
      const lock = readLock(p)[check.stage];
      if (!lock || lock.cmd !== stage.cmd) return false;
      const same = (path: string, md5?: string) => hashPath(p, abs(p, path))?.md5 === md5;
      return stage.deps.every((d) => same(d, lock.deps?.find((x) => x.path === d)?.md5)) && stage.outs.every((o) => same(o.path, lock.outs?.find((x) => x.path === o.path)?.md5));
    }
    case 'modelDrift': {
      const req = parseUrl(check.url);
      if (!req) return false;
      const r = httpRequest(state, req, { silent: true });
      if (r.kind !== 'response' || r.res.status !== 200) return false;
      const rows = Number(/^model_rows_scored_total (\S+)$/m.exec(r.res.body)?.[1] ?? 0);
      const z = Number(new RegExp(`^model_feature_drift_zscore\\{feature="${check.feature}"\\} (\\S+)$`, 'm').exec(r.res.body)?.[1]);
      return rows > 0 && Number.isFinite(z) && Math.abs(z) <= check.max;
    }
    case 'modelPredicts': {
      const req = parseUrl(check.url, 'POST');
      if (!req) return false;
      req.body = check.body;
      req.headers = { 'content-type': 'application/json' };
      const r = httpRequest(state, req, { silent: true });
      if (r.kind !== 'response' || r.res.status !== 200) return false;
      if (!check.expect) return true;
      try {
        return JSON.stringify((JSON.parse(r.res.body) as { predictions: number[] }).predictions) === JSON.stringify(check.expect);
      } catch {
        return false;
      }
    }
  }
}

export function describeMl(check: MlCheck): string {
  switch (check.type) {
    case 'llmReply':
      return `the request in ${check.request} should get ${check.json ? `JSON with ${JSON.stringify(check.json)}` : 'the expected answer'} from ${check.url}`;
    case 'llmServer':
      return `the LLM server at ${check.url} should${check.model ? ` serve \`${check.model}\`` : ' answer'}${check.minContext ? ` with a context of ${check.minContext} tokens or more` : ''}${check.answered ? ` and have answered ${check.answered} requests` : ''}`;
    case 'mlRun':
      return `${check.minRuns && check.minRuns > 1 ? `${check.minRuns} runs` : 'a run'}${check.experiment ? ` in experiment \`${check.experiment}\`` : ''} should be logged to ${check.store}${check.metric ? ` with ${check.metric}${check.min !== undefined ? ` ≥ ${check.min}` : ''}${check.max !== undefined ? ` ≤ ${check.max}` : ''}` : ''}`;
    case 'mlModel':
      return `registered model \`${check.name}\`${check.alias ? ` should have alias \`${check.alias}\`${check.version ? ` on version ${check.version}` : ''}` : ' should exist'}${check.metric ? ` (${check.metric} ≥ ${check.min})` : ''}`;
    case 'dvcTracked':
      return `\`${check.path}\` should be tracked by DVC${check.remote ? ' and pushed to the remote' : ''}${check.committed ? ', with its pointer committed in Git' : ''}`;
    case 'dvcStage':
      return `stage \`${check.stage}\` in ${check.dir}/dvc.yaml${check.upToDate === false ? ' should exist' : ' should be up to date (dvc repro)'}`;
    case 'modelDrift':
      return `after scoring traffic, \`${check.feature}\` should not drift (|z| ≤ ${check.max} on ${check.url})`;
    case 'modelPredicts':
      return `the model server at ${check.url} should answer predictions${check.expect ? ` ${JSON.stringify(check.expect)}` : ''}`;
  }
}
