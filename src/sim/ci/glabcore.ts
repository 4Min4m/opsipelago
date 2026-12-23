/** Shared pieces of the simulated `glab`: errors, flag parsing, which project, API error lines. */
import { currentBranch, findRepo } from '../git/repo';
import type { Repo } from '../git/types';
import { findBySlug, forgeRepo, hostOf, repoForCwd } from '../forge';
import type { ForgeRepo } from '../forge/types';
import type { CommandContext } from '../shell/types';

export class GlabError extends Error {}

export interface Parsed {
  flags: Record<string, string | true>;
  multi: Record<string, string[]>;
  args: string[];
}

export function parse(argv: string[], bool: string[], value: string[], alias: Record<string, string> = {}): Parsed {
  const al: Record<string, string> = { R: 'repo', ...alias };
  const out: Parsed = { flags: {}, multi: {}, args: [] };
  const vals = new Set(['repo', ...value]);
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const m = /^--([\w-]+)(?:=(.*))?$/.exec(a) ?? (/^-([A-Za-z])$/.exec(a) ? [a, al[a[1]] ?? a[1]] : null);
    if (m) {
      const name = al[m[1]] ?? m[1];
      if (vals.has(name)) {
        const v = m[2] ?? argv[++i];
        if (v === undefined) throw new GlabError(`flag needs an argument: ${a}`);
        out.flags[name] = v;
        (out.multi[name] ??= []).push(v);
      } else if (bool.includes(name)) out.flags[name] = true;
      else throw new GlabError(`ERROR: unknown flag: ${a}`);
      continue;
    }
    out.args.push(a);
  }
  return out;
}

export function target(ctx: CommandContext, p: Parsed): { url: string; remote: Repo; repo: ForgeRepo } {
  if (typeof p.flags.repo === 'string') {
    const hit = findBySlug(ctx.state, p.flags.repo, 'gitlab');
    if (!hit) throw new GlabError(`ERROR: 404 Project Not Found`);
    return { ...hit, repo: forgeRepo(ctx.state, hit.url) };
  }
  const r = repoForCwd(ctx, 'gitlab');
  if ('error' in r) throw new GlabError(r.error);
  return { ...r, repo: forgeRepo(ctx.state, r.url) };
}

export function localBranch(ctx: CommandContext): string | null {
  const local = findRepo(ctx.state, ctx.vfs, ctx.state.cwd);
  return local ? currentBranch(local) : null;
}

/** How glab reports a refused API call: `POST https://…: 400 {message: …}`. */
export function apiError(url: string, slug: string, method: string, path: string, status: number, message: string): GlabError {
  return new GlabError(`ERROR: ${method} https://${hostOf(url)}/api/v4/projects/${encodeURIComponent(slug)}${path}: ${status} {message: ${message}}`);
}
