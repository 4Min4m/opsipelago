/** `glab api`: a request to the simulated GitLab REST API with the learner's token. */
import { hostOf } from '../forge';
import type { CommandContext } from '../shell/types';
import { gitlabApi } from './gitlab-web/rest';
import { projectId } from './gitlab-web/common';
import { GlabError, localBranch, parse, target } from './glabcore';

/** glab's magic conversion of `--field` values. */
function magic(ctx: CommandContext, v: string): unknown {
  if (v === 'true' || v === 'false') return v === 'true';
  if (v === 'null') return null;
  if (/^-?\d+$/.test(v)) return Number(v);
  if (v.startsWith('@')) {
    if (v === '@-') return ctx.stdin;
    try {
      return ctx.vfs.readFile(ctx.resolve(v.slice(1)));
    } catch {
      throw new GlabError(`ERROR: error parsing "${v}" value: open ${v.slice(1)}: no such file or directory`);
    }
  }
  return v;
}

/** GitLab's error bodies: `{message}` or `{error}`, where a message may be an object or a list. */
function errorOf(body: string): string | null {
  try {
    const d = JSON.parse(body);
    const m = d?.message ?? d?.error;
    return m === undefined ? null : typeof m === 'string' ? m : JSON.stringify(m);
  } catch {
    return null;
  }
}

export function glabApi(ctx: CommandContext, argv: string[]): number {
  const p = parse(argv, ['include', 'silent', 'paginate'], ['method', 'field', 'raw-field', 'header', 'hostname', 'input'], { X: 'method', F: 'field', f: 'raw-field', H: 'header', i: 'include' });
  if (p.args.length !== 1) throw new GlabError(`ERROR: accepts 1 arg(s), received ${p.args.length}`);
  if (p.args[0] === 'graphql') throw new GlabError("opsipelago: GitLab's GraphQL API is real, but not simulated here (the REST API is)");
  if (p.flags.input) throw new GlabError('opsipelago: glab api --input is real, but not simulated here; use -f key=value');
  let path = p.args[0];
  let host = 'gitlab.com';
  if (/:(fullpath|id|group|namespace|repo|branch|user|username)\b/.test(path)) {
    const t = target(ctx, p);
    host = hostOf(t.url);
    const [ns, name] = [t.repo.slug.split('/').slice(0, -1).join('/'), t.repo.slug.split('/').pop()!];
    const values: Record<string, string> = { fullpath: encodeURIComponent(t.repo.slug), id: String(projectId(t.repo.slug)), group: ns.split('/')[0], namespace: ns, repo: name, branch: localBranch(ctx) ?? '', user: 'student', username: 'student' };
    path = path.replace(/:(fullpath|id|username|user|group|namespace|repo|branch)\b/g, (_, k: string) => values[k]);
  }
  const body: Record<string, unknown> = {};
  for (const [flag, convert] of [['raw-field', (v: string) => v], ['field', (v: string) => magic(ctx, v)]] as const) {
    for (const kv of p.multi[flag] ?? []) {
      const i = kv.indexOf('=');
      if (i < 0) throw new GlabError(`ERROR: field ${JSON.stringify(kv)} requires a value separated by an '=' sign.`);
      body[kv.slice(0, i)] = convert(kv.slice(i + 1));
    }
  }
  const hasBody = Object.keys(body).length > 0;
  const method = ((p.flags.method as string | undefined) ?? (hasBody ? 'POST' : 'GET')).toUpperCase();
  let url = `https://${host}/api/v4/${path.replace(/^\/+/, '')}`;
  if (hasBody && method === 'GET') url += (url.includes('?') ? '&' : '?') + new URLSearchParams(Object.entries(body).map(([k, v]) => [k, String(v)])).toString();
  const u = new URL(url);
  const r = gitlabApi(ctx.state, { key: url, host, port: 443, path: u.pathname, method, headers: { 'private-token': 'glab' }, body: hasBody && method !== 'GET' ? JSON.stringify(body) : undefined });
  if (r.kind !== 'response') throw new GlabError(`ERROR: ${r.message}`);
  const { status } = r.res;
  const out = r.res.body ?? '';
  if (p.flags.include) ctx.out(`HTTP/2.0 ${status}\nContent-Type: ${r.res.headers?.['Content-Type']}\n\n`);
  if (!p.flags.silent && out) {
    let shown = out;
    if (/json/.test(r.res.headers?.['Content-Type'] ?? '')) shown = JSON.stringify(JSON.parse(out), null, 2) + '\n';
    ctx.out(shown);
  }
  if (status < 300) return 0;
  const why = errorOf(out);
  ctx.err(why ? `glab: ${why} (HTTP ${status})\n` : `glab: HTTP ${status}\n`);
  return 1;
}
