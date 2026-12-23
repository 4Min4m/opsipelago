/**
 * Config-driven refactoring (step 186): `moved` blocks rename objects in the prior state before planning, and
 * `import` blocks adopt existing objects into it, so the plan shows "has moved to" / "will be imported" and the apply
 * records them.
 */
import { Diag, ModuleCfg, TfError } from './config';
import { Engine, instAddr } from './engine';
import { evaluate } from './eval';
import { PROVIDERS, providerOf } from './providers';
import type { StateFile, StateResource } from './state';

interface Addr {
  module?: string;
  mode: 'managed' | 'data';
  type?: string;
  name?: string;
  key?: number | string;
}

/** Parse module.a.module.b.aws_x.y[0], module.a, aws_x.y["k"]. */
export function parseAddr(s: string): Addr | null {
  const m = /^((?:module\.[\w-]+\.?)*)(?:(data)\.)?(?:([\w-]+)\.([\w-]+)(?:\[(.+)\])?)?$/.exec(s);
  if (!m) return null;
  const module = m[1] ? m[1].replace(/\.$/, '') : undefined;
  if (!m[3] && !module) return null;
  const key = m[5] === undefined ? undefined : /^\d+$/.test(m[5]) ? Number(m[5]) : m[5].replace(/^"|"$/g, '');
  return { module, mode: m[2] ? 'data' : 'managed', type: m[3], name: m[4], key };
}

const addrOf = (r: StateResource, key: number | string | undefined) => instAddr(r.module ? r.module + '.' : '', r.mode, r.type, r.name, key);

function place(state: StateFile, from: StateResource, inst: StateResource['instances'][number], to: { module?: string; type: string; name: string; key?: number | string }) {
  let dest = state.resources.find((r) => r.module === to.module && r.mode === from.mode && r.type === to.type && r.name === to.name);
  if (!dest) {
    dest = { ...(to.module ? { module: to.module } : {}), mode: from.mode, type: to.type, name: to.name, provider: from.provider, instances: [] };
    state.resources.push(dest);
  }
  const copy = { ...inst };
  if (to.key === undefined) delete copy.index_key;
  else copy.index_key = to.key;
  dest.instances.push(copy);
}

/**
 * Move what `from` names in `state` (in place) to `to`: a module call, a whole resource, or one instance. Returns each
 * instance moved; nothing when `from` matches nothing or `to` is taken. Throws when the types differ.
 */
export function moveAddr(state: StateFile, from: string, to: string): { from: string; to: string }[] {
  const done: { from: string; to: string }[] = [];
  const a = parseAddr(from);
  const b = parseAddr(to);
  if (!a || !b) return done;
  const taken = new Set(state.resources.flatMap((r) => r.instances.map((i) => addrOf(r, i.index_key))));
  if (!a.type && !b.type) {
    // A whole module call.
    for (const r of state.resources) {
      if (r.module !== a.module && !r.module?.startsWith(a.module + '.')) continue;
      const newModule = b.module + r.module!.slice(a.module!.length);
      const toAddrs = r.instances.map((i) => instAddr(newModule + '.', r.mode, r.type, r.name, i.index_key));
      if (toAddrs.some((t) => taken.has(t))) continue;
      r.instances.forEach((i, n) => done.push({ from: addrOf(r, i.index_key), to: toAddrs[n] }));
      r.module = newModule;
    }
    return done;
  }
  if (!a.type || !b.type || a.type !== b.type) throw new MoveError(from, to, !!b.type);
  const src = state.resources.find((r) => r.module === a.module && r.mode === a.mode && r.type === a.type && r.name === a.name);
  if (!src) return done;
  for (const i of src.instances.filter((x) => a.key === undefined || x.index_key === a.key)) {
    const key = b.key !== undefined ? b.key : a.key !== undefined ? undefined : i.index_key;
    const target = instAddr(b.module ? b.module + '.' : '', b.mode, b.type, b.name!, key);
    if (taken.has(target)) continue;
    src.instances = src.instances.filter((x) => x !== i);
    place(state, src, i, { module: b.module, type: b.type, name: b.name!, key });
    done.push({ from: addrOf(src, i.index_key), to: target });
  }
  state.resources = state.resources.filter((r) => r.instances.length);
  return done;
}

export class MoveError extends Error {
  constructor(public from: string, public to: string, public toResource: boolean) {
    super(`Cannot move ${from} to ${to}`);
  }
}

/** Apply the root module's `moved` blocks to `state` (in place); returns each instance moved, from → to. */
export function applyMoves(state: StateFile, cfg: ModuleCfg): { from: string; to: string }[] {
  const done: { from: string; to: string }[] = [];
  for (const mv of cfg.moved) {
    try {
      done.push(...moveAddr(state, mv.from, mv.to));
    } catch (e) {
      if (!(e instanceof MoveError)) throw e;
      throw new TfError([{ file: mv.file, pos: mv.block.pos, line: mv.block.line, summary: 'Resource type mismatch', detail: `This statement declares a move from ${mv.from} to ${mv.to}, which is a ${e.toResource ? 'resource of a different type' : 'module'}.` }]);
    }
  }
  return done;
}

/** Adopt the root module's `import` targets that are not in state yet; returns address → imported id. */
export function applyImports(e: Engine, state: StateFile, cfg: ModuleCfg): Map<string, string> {
  const done = new Map<string, string>();
  for (const im of cfg.imports) {
    const a = parseAddr(im.to);
    const where = { file: im.file, pos: im.block.pos, line: im.block.line };
    if (!a?.type || a.module || a.mode !== 'managed') {
      throw new TfError([{ ...where, summary: 'Invalid import address', detail: 'Only managed resources in the root module can be imported here.' }]);
    }
    if (state.resources.some((r) => !r.module && r.mode === 'managed' && r.type === a.type && r.name === a.name && r.instances.some((i) => i.index_key === a.key))) continue;
    const rc = cfg.resources.find((r) => r.mode === 'managed' && r.type === a.type && r.name === a.name);
    if (!rc) {
      throw new TfError([{ ...where, summary: 'Configuration for import target does not exist', detail: `The configuration for the given import target ${im.to} does not exist. All target instances must have an associated configuration to be imported.` }]);
    }
    let id: unknown;
    try {
      id = evaluate(im.id.expr, e.scope(e.root));
    } catch {
      id = null;
    }
    if (typeof id !== 'string' || !id) {
      throw new TfError([{ file: im.file, pos: im.id.pos, line: im.id.line, summary: 'Invalid import id argument', detail: 'The import ID cannot be null or empty, and must be a string known during planning.' } as Diag]);
    }
    const rt = PROVIDERS[providerOf(rc.type)]?.resources[rc.type];
    if (!rt?.importer) throw new TfError([{ ...where, summary: `resource ${rc.type} doesn't support import`, detail: '' }]);
    const attrs = rt.importer(e.provider(providerOf(rc.type)), id);
    if (!attrs) {
      throw new TfError([{ ...where, summary: 'Cannot import non-existent remote object', detail: `While attempting to import an existing object to "${im.to}", the provider detected that no object exists with the given id. Only pre-existing objects can be imported; check that the id is correct and that it is associated with the provider's configured region or endpoint, or use "terraform apply" to create a new remote object for this resource.` }]);
    }
    const full: Record<string, unknown> = {};
    for (const k of Object.keys(rt.schema)) full[k] = attrs[k] ?? null;
    let res = state.resources.find((r) => !r.module && r.mode === 'managed' && r.type === rc.type && r.name === rc.name);
    if (!res) {
      res = { mode: 'managed', type: rc.type, name: rc.name, provider: `provider["registry.terraform.io/${PROVIDERS[providerOf(rc.type)].source}"]`, instances: [] };
      state.resources.push(res);
    }
    res.instances.push({ ...(a.key !== undefined ? { index_key: a.key } : {}), schema_version: 0, attributes: full, sensitive_attributes: [] });
    done.set(instAddr('', 'managed', rc.type, rc.name, a.key), id);
  }
  return done;
}
