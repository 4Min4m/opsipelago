/** Templates: the kind, `oc process`, and `oc new-app --template` / `-f`. */
import { parseAllDocuments } from 'yaml';
import { getObj, infoOf, listObjs, qualified } from '../../kube/cluster';
import { authorize, KubectlError, namespaceOf, parseFlags, type Flags, type KCtx } from '../../kube/cli/common';
import { registerKind } from '../../kube/extensions';
import { clean, kyaml, table } from '../../kube/printers';
import type { J, KObj } from '../../kube/types';
import { createObject } from '../cli/store';
import { kind, meta } from '../kinds';
import { routeController } from '../router';
import { tabbed } from '../tabwriter';
import { processTemplate, TemplateError, type Processed } from './process';

const INFO = kind('Template', 'templates', 'template.openshift.io', true);
export const TEMPLATE_CRDS = [INFO.crd];

const paramsOf = (t: J) => (t.parameters ?? []) as J[];

function counts(t: J): string {
  const ps = paramsOf(t);
  const generated = ps.filter((p) => p.generate).length;
  const blank = ps.filter((p) => !p.generate && !p.value).length;
  return `${ps.length} (${blank ? `${blank} blank` : generated ? `${generated} generated` : 'all set'})`;
}

function brief(t: KObj): string {
  const line = String(t.metadata.annotations?.description ?? '').split('\n')[0];
  return line.length > 80 ? `${line.slice(0, 77).trim()}...` : line;
}

function validate(o: J): string[] {
  const errs: string[] = [];
  const seen = new Set<string>();
  if (o.parameters && !Array.isArray(o.parameters)) return ['parameters: Invalid value: must be a list'];
  paramsOf(o).forEach((p, i) => {
    if (!p?.name) errs.push(`template.parameters[${i}].name: Required value`);
    else if (!/^[a-zA-Z0-9_]+$/.test(p.name)) errs.push(`template.parameters[${i}].name: Invalid value: "${p.name}": does not match ^[a-zA-Z0-9_]+$`);
    else if (seen.has(p.name)) errs.push(`template.parameters[${i}].name: Duplicate value: "${p.name}"`);
    seen.add(p?.name);
  });
  for (const [i, x] of ((o.objects ?? []) as J[]).entries()) if (!x?.kind || !x?.apiVersion) errs.push(`template.objects[${i}]: Required value: kind and apiVersion must be set`);
  return errs;
}

function describe(t: KObj, _ks: unknown, now: number): string {
  let out = meta(t, now) + '\nParameters:\t\n';
  for (const p of paramsOf(t)) {
    out += `    Name:\t${p.name}\n`;
    if (p.displayName) out += `    Display Name:\t${p.displayName}\n`;
    if (p.description) out += `    Description:\t${p.description}\n`;
    out += `    Required:\t${!!p.required}\n`;
    out += p.generate ? `    Generated:\t${p.generate}\n    From:\t${p.from}\n` : `    Value:\t${p.value ?? ''}\n`;
    out += '\n';
  }
  const labels = Object.entries((t.labels ?? {}) as Record<string, string>).map(([k, v]) => `${k}=${v}`).join(',');
  out += `\nObject Labels:\t${labels || '<none>'}\n\nMessage:\t${t.message ? String(t.message) : '<none>'}\n\nObjects:\t\n`;
  for (const o of (t.objects ?? []) as unknown as J[]) out += `    ${`${o.kind}${o.apiVersion?.includes('/') ? `.${o.apiVersion.split('/')[0]}` : ''}`}\t${o.metadata?.name ?? ''}\n`;
  return tabbed(out);
}

export function registerTemplates(): void {
  registerKind({
    info: INFO,
    columns: (objs) => ({ head: ['NAME', 'DESCRIPTION', 'PARAMETERS', 'OBJECTS'], rows: objs.map((o) => ({ obj: o, cells: [o.metadata.name, brief(o), counts(o), String(((o.objects ?? []) as unknown as J[]).length)] })) }),
    validate,
    describe,
  });
}

/** The template in a file (`-` is standard input). */
function fromFile(k: KCtx, path: string): J {
  let text: string;
  try {
    text = path === '-' ? k.ctx.stdin : k.ctx.vfs.readFile(k.ctx.resolve(path));
  } catch {
    throw new KubectlError(`error: the path "${path}" does not exist`);
  }
  const doc = parseAllDocuments(text)[0];
  if (!doc || doc.errors.length) throw new KubectlError(`error: error parsing ${path}: error converting YAML to JSON: yaml: ${doc?.errors[0]?.message.split('\n')[0] ?? 'empty file'}`);
  const t = doc.toJS() as J;
  if (t?.kind !== 'Template') throw new KubectlError(`error: unable to parse "${path}", not a valid Template but ${t?.apiVersion ?? ''}, Kind=${t?.kind ?? ''}`);
  const errs = validate(t);
  if (errs.length) throw new KubectlError(`error: ${errs[0]}`);
  return t;
}

/** A stored template: `NAME`, `PROJECT/NAME` or `PROJECT//NAME`; new-app also looks in `openshift`. */
export function storedTemplate(k: KCtx, name: string, ns: string, everywhere = false): KObj | undefined {
  const [a, b] = name.split(/\/+/);
  const places = b ? [a] : everywhere ? [ns, 'openshift'] : [ns];
  for (const p of places) {
    const t = getObj(k.ks, 'Template', p, b ?? a);
    if (t || p === places[0]) authorize(k, 'get', infoOf('Template'), p, b ?? a);
    if (t) return t;
  }
  return undefined;
}

function values(k: KCtx, f: Flags, pairs: string[]): Record<string, string> {
  const out: Record<string, string> = {};
  const add = (p: string) => {
    const eq = p.indexOf('=');
    if (eq <= 0) throw new KubectlError(`error: invalid parameter assignment in "${p}"`);
    out[p.slice(0, eq)] = p.slice(eq + 1);
  };
  for (const file of f.multi['param-file'] ?? []) {
    let text: string;
    try {
      text = file === '-' ? k.ctx.stdin : k.ctx.vfs.readFile(k.ctx.resolve(file));
    } catch {
      throw new KubectlError(`error: open ${file}: no such file or directory`);
    }
    for (const l of text.split('\n').map((x) => x.trim())) if (l && !l.startsWith('#')) add(l);
  }
  pairs.forEach(add);
  return out;
}

function run(k: KCtx, t: J, given: Record<string, string>, labels: Record<string, string> | undefined, ignore: boolean): Processed {
  const known = paramsOf(t).map((p) => p.name);
  const odd = Object.keys(given).find((n) => !known.includes(n));
  if (odd !== undefined && !ignore) throw new KubectlError(`error: unknown parameter name "${odd}"`);
  try {
    return processTemplate(k.ks, t, given, labels);
  } catch (e) {
    if (e instanceof TemplateError) throw new KubectlError(`error: unable to process template\n  ${e.message}`);
    throw e;
  }
}

const labelsOf = (f: Flags): Record<string, string> | undefined => (f.flags.labels ? Object.fromEntries(String(f.flags.labels).split(',').map((p) => p.split('=') as [string, string])) : undefined);

/** `oc process (TEMPLATE | -f FILE) [-p KEY=VALUE]…` */
export function processCommand(k: KCtx, argv: string[]): number {
  const f = parseFlags('process', argv, {
    bool: ['parameters', 'local', 'raw', 'ignore-unknown-parameters'],
    value: ['f', 'filename', 'p', 'param', 'param-file', 'l', 'labels', 'o', 'output', 't', 'template'],
    alias: { f: 'filename', p: 'param', l: 'labels', o: 'output' },
  });
  const pairs = [...(f.multi.param ?? []), ...f.args.filter((a) => a.includes('='))];
  const names = f.args.filter((a) => !a.includes('='));
  const file = f.flags.filename as string | undefined;
  if (names.length > 1) throw new KubectlError(`error: template name must be specified only once: ${names[1]}`);
  if (!names.length && !file) throw new KubectlError('error: Must pass a filename or name of stored template');
  if (names.length && file) throw new KubectlError('error: You may not specify both a template name and a file');
  if (f.flags.local && !file) throw new KubectlError('error: You may not specify a local template by name; use -f with --local');
  let t: J;
  if (file) t = fromFile(k, file);
  else {
    const found = storedTemplate(k, names[0], namespaceOf(k, f));
    if (!found) throw new KubectlError(`error: template "${names[0].split(/\/+/).pop()}" could not be found`);
    t = clean(found);
  }
  if (f.flags.parameters) {
    k.out(table([['NAME', 'DESCRIPTION', 'GENERATOR', 'VALUE'], ...paramsOf(t).map((p) => [p.name, p.description ?? '', p.generate ?? '', String(p.generate ? p.from ?? '' : p.value ?? '')])]));
    return 0;
  }
  const { objects } = run(k, t, values(k, f, pairs), labelsOf(f), !!f.flags['ignore-unknown-parameters']);
  const out = (f.flags.output as string | undefined) ?? 'json';
  const list = { kind: 'List', apiVersion: 'v1', metadata: {}, items: objects };
  if (out === 'yaml') k.out(kyaml(clean(list)));
  else if (out === 'json') k.out(JSON.stringify(list, null, 4) + '\n');
  else if (out === 'name') k.out(objects.map((o) => `${qualified(o.kind, o.metadata.name)}\n`).join(''));
  else throw new KubectlError(`error: unable to match a printer suitable for the output format "${out}", allowed formats are: json,name,yaml`);
  return 0;
}

/** `oc new-app --template=NAME` or `-f FILE`: work the template out and create what it lists. */
export function appFromTemplate(k: KCtx, f: Flags, name: string | undefined): number {
  const ns = namespaceOf(k, f);
  const file = f.flags.file as string | undefined;
  let t: J;
  let from: string;
  if (file) {
    t = fromFile(k, file);
    from = `"${ns}/${t.metadata?.name ?? ''}" for "${file}"`;
  } else {
    const found = storedTemplate(k, name!, ns, true);
    if (!found) throw new KubectlError(`error: unable to locate any templates loaded in accessible projects with name "${name}"\n\nThe 'oc new-app' command will match arguments to the following types:\n\n  1. Templates in the current project or the 'openshift' project\n\nSee 'oc new-app -h' for examples.`);
    t = found;
    from = `"${found.metadata.namespace}/${found.metadata.name}"`;
  }
  const r = run(k, t, values(k, f, f.multi.param ?? []), labelsOf(f), false);
  if (f.flags.output) {
    const list = { apiVersion: 'v1', items: r.objects, kind: 'List', metadata: {} };
    k.out(f.flags.output === 'yaml' ? kyaml(list) : JSON.stringify(list, null, 4) + '\n');
    return 0;
  }
  const title = t.metadata?.annotations?.['openshift.io/display-name'] ?? t.metadata?.name ?? '';
  const about = t.metadata?.annotations?.description;
  const indent = (s: string) => s.split('\n').map((l) => `     ${l}`).join('\n');
  k.out(`--> Deploying template ${from} to project ${ns}\n\n     ${title}\n     ---------\n${about ? `${indent(String(about))}\n` : ''}\n`);
  if (r.message) k.out(`${indent(r.message)}\n\n`);
  if (r.params.length) {
    k.out(`     * With parameters:\n${r.params.map((p) => `        * ${paramsOf(t).find((x) => x.name === p.name)?.displayName ?? p.name}=${p.value}${p.generated ? ' # generated' : ''}`).join('\n')}\n\n`);
  }
  const dry = !!f.flags['dry-run'];
  k.out(`--> Creating resources${dry ? ' (dry run)' : ''} ...\n`);
  let ok = true;
  for (const o of r.objects) {
    const what = qualified(o.kind, '').replace(/\/$/, '');
    try {
      if (!dry) createObject(k, o, o.metadata?.namespace ?? ns);
      k.out(`    ${what} "${o.metadata?.name}" created${dry ? ' (dry run)' : ''}\n`);
    } catch (e) {
      if (!(e instanceof KubectlError)) throw e;
      ok = false;
      k.err(`    error: ${e.message.replace(/^(error|Error from server \([^)]*\)|Error from server): /, '')}\n`);
    }
  }
  k.out(`--> ${ok ? 'Success' : 'Failed'}${dry && ok ? ' (dry run)' : ''}\n`);
  if (!ok) return 1;
  if (dry) return 0;
  routeController(k.ks, k.now);
  const routes = r.objects.filter((o) => o.kind === 'Route').map((o) => getObj(k.ks, 'Route', ns, o.metadata.name));
  const services = r.objects.filter((o) => o.kind === 'Service');
  for (const x of routes) if (x?.spec.host) k.out(`    Access your application via route '${x.spec.host}' \n`);
  if (services.length && !routes.length) k.out(`    Application is not exposed. You can expose services to the outside world by executing one or more of the commands below:\n${services.map((s) => `     'oc expose service/${s.metadata.name}' \n`).join('')}`);
  k.out("    Run 'oc status' to view your app.\n");
  return 0;
}

/** A real cluster ships about a hundred templates in `openshift`; say that none of them are here. */
export function noSamples(k: KCtx, argv: string[]): void {
  const word = argv.find((a) => !a.startsWith('-')) ?? '';
  if (/^templates?(\.|$)/.test(word) && /(^| )(-n|--namespace)[ =]?openshift( |$)/.test(argv.join(' ')) && !listObjs(k.ks, 'Template', 'openshift').length) k.note('opsipelago: the sample templates a real cluster brings are not simulated; the ones you create are\n');
}
