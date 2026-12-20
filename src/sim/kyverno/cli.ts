/** The kyverno CLI: `kyverno apply` (policies against resource files, as in a pipeline) and `kyverno version`. */
import { parseAllDocuments, stringify } from 'yaml';
import type { CommandDef, CommandContext } from '../shell/types';
import { VfsError } from '../vfs/types';
import type { J } from '../kube/types';
import { KYVERNO_VERSION, validatePolicy } from './kinds';
import { allRules, evaluatePolicy, ruleApplies, type RuleResult } from './policy';

const HELP = `Kyverno CLI (simulated): apply policies to resources before they reach a cluster.

Usage:
  kyverno apply <policy.yaml|dir>... --resource <resource.yaml|dir> [--resource ...] [--audit-warn]
  kyverno version
`;

function docsIn(ctx: CommandContext, path: string): { docs: J[]; error?: string } {
  const abs = ctx.resolve(path);
  try {
    const files = ctx.vfs.isDir(abs) ? ctx.vfs.readdir(abs).filter((f) => /\.ya?ml$/.test(f)).map((f) => `${abs}/${f}`) : [abs];
    const docs: J[] = [];
    for (const f of files) {
      for (const d of parseAllDocuments(ctx.vfs.readFile(f))) {
        if (d.errors.length) return { docs, error: `failed to parse ${path}: ${d.errors[0].message.split('\n')[0]}` };
        const js = d.toJS();
        if (js) docs.push(...(js.kind === 'List' ? js.items ?? [] : [js]));
      }
    }
    return { docs };
  } catch (e) {
    if (e instanceof VfsError) return { docs: [], error: `open ${path}: no such file or directory` };
    throw e;
  }
}

const CLUSTER_KINDS = ['Namespace', 'Node', 'PersistentVolume', 'StorageClass', 'ClusterRole', 'ClusterRoleBinding', 'ClusterPolicy', 'CustomResourceDefinition', 'IngressClass', 'PriorityClass'];

function apply(ctx: CommandContext, args: string[]): number {
  const policyPaths: string[] = [];
  const resourcePaths: string[] = [];
  let auditWarn = false;
  for (let i = 0; i < args.length; i++) {
    const a = args[i];
    if (a === '--resource' || a === '-r') resourcePaths.push(args[++i] ?? '');
    else if (a.startsWith('--resource=')) resourcePaths.push(a.slice(11));
    else if (a === '--audit-warn') auditWarn = true;
    else if (a === '--cluster' || a === '-c' || a === '--policy-report' || a.startsWith('--values-file') || a === '-f') {
      ctx.err(`opsipelago: kyverno apply ${a} is not simulated (apply policies to resource files with --resource)\n`);
      return 1;
    } else if (a.startsWith('-')) {
      ctx.err(`Error: unknown flag: ${a}\n`);
      return 1;
    } else policyPaths.push(a);
  }
  if (!policyPaths.length) {
    ctx.err('Error: requires at least 1 arg(s), only received 0\n');
    return 1;
  }
  if (!resourcePaths.length) {
    ctx.err('Error: resource file(s) or cluster required\n');
    return 1;
  }
  const policies: J[] = [];
  for (const p of policyPaths) {
    const r = docsIn(ctx, p);
    if (r.error) {
      ctx.err(`Error: failed to load policies (${r.error})\n`);
      return 1;
    }
    for (const d of r.docs) {
      if (d.kind !== 'ClusterPolicy' && d.kind !== 'Policy') continue;
      const errs = validatePolicy(d);
      if (errs.length) {
        ctx.err(`Error: policy ${d.metadata?.name ?? ''} is invalid: ${errs[0]}\n`);
        return 1;
      }
      policies.push(d);
    }
  }
  const resources: J[] = [];
  for (const p of resourcePaths) {
    const r = docsIn(ctx, p);
    if (r.error) {
      ctx.err(`Error: failed to load resources (${r.error})\n`);
      return 1;
    }
    for (const d of r.docs) {
      if (!d.kind || !d.metadata?.name) continue;
      if (!CLUSTER_KINDS.includes(d.kind)) d.metadata.namespace ??= 'default';
      resources.push(d);
    }
  }
  const ruleCount = policies.reduce((n, p) => n + allRules(p).length, 0);
  ctx.out(`\nApplying ${ruleCount} policy rule(s) to ${resources.length} resource(s)...\n`);
  const totals = { pass: 0, fail: 0, warn: 0, error: 0, skip: 0 };
  let mutated = false;
  for (const p of policies) {
    for (const res of resources) {
      if (!allRules(p).some((r) => ruleApplies(r, res, { operation: 'CREATE' }))) continue;
      const results = evaluatePolicy(p, res, { operation: 'CREATE', host: ctx.state.context?.host ?? ctx.state });
      const patched = [...results].reverse().find((r) => r.patched)?.patched;
      if (patched) {
        mutated = true;
        ctx.out(`\nmutate policy ${p.metadata.name} applied to ${res.metadata.namespace ?? ''}/${res.kind}/${res.metadata.name}:\n${stringify(patched)}---\n`);
      }
      const failed: RuleResult[] = [];
      for (const r of results) {
        if (r.result === 'fail' && !r.enforce && auditWarn) totals.warn++;
        else totals[r.result]++;
        if (r.result === 'fail' && (r.enforce || !auditWarn)) failed.push(r);
        if (r.result === 'error') failed.push(r);
      }
      if (failed.length) {
        ctx.out(`\npolicy ${p.metadata.name} -> resource ${res.metadata.namespace ?? ''}/${res.kind}/${res.metadata.name} failed: \n`);
        failed.forEach((r, i) => ctx.out(`${i + 1}. ${r.rule}: ${r.message} \n`));
      }
    }
  }
  if (mutated) ctx.out('\nMutation has been applied successfully.\n');
  ctx.out(`\npass: ${totals.pass}, fail: ${totals.fail}, warn: ${totals.warn}, error: ${totals.error}, skip: ${totals.skip} \n`);
  return totals.fail || totals.error ? 1 : 0;
}

export const kyverno: CommandDef = {
  name: 'kyverno',
  summary: 'Kyverno CLI: apply policies to resource files',
  run(ctx) {
    const [sub, ...rest] = ctx.args;
    if (!sub || sub === '--help' || sub === '-h' || sub === 'help') {
      ctx.out(HELP);
      return sub ? 0 : 1;
    }
    if (sub === 'version') {
      ctx.out(`Version: ${KYVERNO_VERSION.slice(1)}\n`);
      return 0;
    }
    if (sub === 'apply') return apply(ctx, rest);
    if (['test', 'jp', 'create', 'oci', 'docs', 'fix'].includes(sub)) {
      ctx.err(`opsipelago: kyverno ${sub} is not simulated (kyverno apply and kyverno version are)\n`);
      return 1;
    }
    ctx.err(`Error: unknown command "${sub}" for "kyverno"\nRun 'kyverno --help' for usage.\n`);
    return 1;
  },
};
