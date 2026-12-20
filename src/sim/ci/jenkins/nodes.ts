/** Jenkins nodes: label expressions, choosing an executor, and the "why is it waiting" texts. */
import type { JenkinsNode, JenkinsState } from './types';

/** The built-in node's name in logs ("Running on Jenkins in …"). */
export const BUILT_IN = 'built-in';

export function displayName(n: JenkinsNode): string {
  return n.name === BUILT_IN ? 'Jenkins' : n.name;
}

/** Labels a node answers to: its own name plus its labels. */
export function nodeLabels(n: JenkinsNode): string[] {
  return [n.name, ...n.labels];
}

/** Does `expr` (`linux && docker`, `!windows`, `a || (b && c)`) match these labels? */
export function labelMatches(expr: string, labels: string[]): boolean {
  const toks = expr.match(/&&|\|\||!|\(|\)|[^\s&|!()]+/g) ?? [];
  let i = 0;
  const or = (): boolean => {
    let v = and();
    while (toks[i] === '||') {
      i++;
      const r = and();
      v = v || r;
    }
    return v;
  };
  const and = (): boolean => {
    let v = not();
    while (toks[i] === '&&') {
      i++;
      const r = not();
      v = v && r;
    }
    return v;
  };
  const not = (): boolean => {
    if (toks[i] === '!') {
      i++;
      return !not();
    }
    if (toks[i] === '(') {
      i++;
      const v = or();
      i++;
      return v;
    }
    const name = toks[i++] ?? '';
    return labels.includes(name);
  };
  return toks.length ? or() : true;
}

/** An online node with executors for this label (undefined label = `agent any`), or why the build waits. */
export function pickNode(j: JenkinsState, label: string | undefined): { node: JenkinsNode } | { why: string } {
  const usable = j.nodes.filter((n) => n.executors > 0 && (label === undefined ? true : labelMatches(label, nodeLabels(n))));
  const online = usable.filter((n) => n.online);
  if (online.length) return { node: online[0] };
  if (label === undefined) return { why: 'Waiting for next available executor' };
  if (!usable.length) return { why: `There are no nodes with the label ‘${label}’` };
  if (usable.length === 1) return { why: `‘${displayName(usable[0])}’ is offline` };
  return { why: `All nodes of label ‘${label}’ are offline` };
}

/** `shop`, or `shop_main` for a multibranch child (Jenkins keeps workspaces of branch jobs apart). */
export function workspacePath(n: JenkinsNode, fullName: string): string {
  return `${n.remoteFS}/workspace/${fullName.replace(/\//g, '_')}`;
}
