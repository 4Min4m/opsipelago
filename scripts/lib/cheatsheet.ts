/**
 * Splits a Learn cheatsheet entry (`cmd`) into what can be run in the simulator and what cannot. Cheatsheets mix
 * shell commands with snippets (YAML keys, HCL blocks, PromQL, UI paths), alternatives joined by " · ", and
 * fragments that lean on the entry above ("--region eu-west-1"). Load the simulator (`src/sim/index`) first.
 */
import { buildInitialState } from '../../src/game/initialState';
import '../../src/game/packs/kube';
import { createShell } from '../../src/sim/core';
import { allCommands } from '../../src/sim/registry';
import { BUILTINS } from '../../src/sim/shell/builtins';

export type CheatsheetEntry =
  | { kind: 'shell'; text: string; command: string; runnable: string }
  | { kind: 'snippet'; text: string }
  | { kind: 'unknown'; text: string; command: string };

const KEYWORDS = ['if', 'for', 'while', 'until', 'case', '((', '[[', 'function', 'export', 'source', 'set', 'trap', 'read'];
/** Terraform/Packer HCL block and argument names that begin snippets. */
const HCL = ['variable', 'module', 'backend', 'moved', 'import', 'provisioner', 'count', 'for_each', 'each.key', 'var.env', 'ami_name', 'resource', 'output', 'locals', 'data'];
/** Dockerfile instructions (upper case), PromQL/LogQL functions and words of prose formulas. */
const SNIPPET_WORDS = /^(FROM|COPY|RUN|CMD|ENTRYPOINT|USER|WORKDIR|ENV|ARG|EXPOSE|HEALTHCHECK|CREATE|ALTER|GRANT|SELECT|SET|DROP|EXPLAIN|UPDATE|INSERT|DELETE|sum|rate|up|histogram_quantile|error|burn|www|cdn|upstream|location)$/;

let known: Set<string> | undefined;
function knownCommands(): Set<string> {
  known ??= new Set([...allCommands().map((c) => c.name), ...Object.keys(BUILTINS), ...KEYWORDS]);
  return known;
}

function firstWord(text: string): string {
  const words = text.trim().split(/\s+/);
  while (words.length > 1 && /^[A-Za-z_][A-Za-z0-9_]*=\S*$/.test(words[0])) words.shift();
  return words[0] ?? '';
}

/**
 * The entry as a command line: "…" becomes a word, notation for optional parts goes ("git status (-s)",
 * "dig +short NAME [TYPE]"). Shell syntax stays: "$(cmd)", "(( n > 3 ))", "[[ -f $f ]]".
 */
function runnable(text: string): string {
  return text
    .replace(/…/g, 'x')
    .replace(/\s\((?!\()[^()]*\)/g, '')
    .replace(/\s\[[A-Z_]+\]/g, '');
}

function classify(text: string): CheatsheetEntry {
  const command = firstWord(text);
  if (!command) return { kind: 'snippet', text };
  if (knownCommands().has(command)) return { kind: 'shell', text, command, runnable: runnable(text) };
  if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(command) && text.trim().split(/\s+/).length === 1) return { kind: 'shell', text, command, runnable: text };
  if (
    text.includes('→') ||
    /[:{}[\]()"=\\|$#@*]/.test(command) ||
    /^[0-9./]/.test(command) ||
    HCL.includes(command) ||
    SNIPPET_WORDS.test(command) ||
    /^[a-z]+(\.[a-z-]+)+$/.test(command)
  )
    return { kind: 'snippet', text };
  return { kind: 'unknown', text, command };
}

export function cheatsheetEntries(cmd: string): CheatsheetEntry[] {
  const out: CheatsheetEntry[] = [];
  for (const part of cmd.split(/\s+·\s+/)) {
    // "man ls / ls --help" holds two commands; "systemctl is-active / is-enabled NAME" holds one.
    const halves = part.split(/\s+\/\s+/);
    const split = halves.length > 1 && halves.every((h) => knownCommands().has(firstWord(h)));
    for (const h of split ? halves : [part]) out.push(classify(h));
  }
  return out;
}

/** A fresh machine to try an entry on: `oc` lines get an OpenShift cluster, everything else the plain workstation. */
export const cheatsheetShell = (runnable: string) => createShell(/^(oc|tkn)\b/.test(runnable) ? buildInitialState({ openshift: { login: 'admin' } }) : undefined);
