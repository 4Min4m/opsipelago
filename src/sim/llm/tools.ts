/** Tool calling: what a request offers, the server's own rules about it, and which scripted calls fit. */
import type { LlmServer } from './api';
import { JsonSchema, schemaProblem, shape } from './schema';
import type { Candidate } from './script';

interface Tool {
  type?: string;
  function?: { name?: string; description?: string; parameters?: JsonSchema };
}

export interface Tools {
  list: Tool[];
  /** `auto`, `none`, `required`, or the one tool the model has to call. */
  choice: 'auto' | 'none' | 'required' | { name: string };
  /** `parallel_tool_calls: false`: only the first call counts. */
  parallel: boolean;
}

const USAGE = 'Correct usage: `{"type": "function", "function": {"name": "my_function"}}`';

/** The request's tools, or vLLM's words for what is wrong with them. */
export function toolsOf(b: Record<string, unknown>, s: LlmServer): Tools | { error: string; param?: string } {
  const list = Array.isArray(b.tools) ? (b.tools as Tool[]) : [];
  const parallel = b.parallel_tool_calls !== false;
  for (const [i, t] of list.entries()) {
    if (typeof t?.function?.name !== 'string') return { error: `1 validation error:\n  {'type': 'missing', 'loc': 'body.tools.${i}.function.name', 'msg': 'Field required'}`, param: 'tools' };
    const bad = t.function.parameters ? schemaProblem(t.function.parameters) : null;
    if (bad) return { error: `opsipelago: the parameters of the tool '${t.function.name}' are not a valid JSON schema: ${bad}`, param: 'tools' };
  }
  const c = b.tool_choice ?? (list.length ? 'auto' : 'none');
  if (c === 'none' || (c === 'auto' && !list.length)) return { list, choice: 'none', parallel };
  if (!list.length) return { error: 'When using `tool_choice`, `tools` must be set.', param: 'tool_choice' };
  let choice: Tools['choice'];
  if (c === 'auto' || c === 'required') choice = c;
  else if (typeof c !== 'object') return { error: `Invalid value for \`tool_choice\`: ${String(c)}! Only named tools, "none", "auto" or "required" are supported.`, param: 'tool_choice' };
  else {
    const f = (c as Tool).function;
    if (!f || typeof f !== 'object') return { error: `Invalid value for \`function\`: \`None\` in \`tool_choice\`! ${USAGE}`, param: 'tool_choice.function' };
    if (typeof f.name !== 'string') return { error: `Expected field \`name\` in \`function\` in \`tool_choice\`! ${USAGE}`, param: 'tool_choice.function.name' };
    if (!list.some((t) => t.function!.name === f.name)) return { error: `The tool \`${f.name}\` specified in \`tool_choice\` does not match any of the specified \`tools\``, param: 'tool_choice' };
    choice = { name: f.name };
  }
  if (!s.toolParser) {
    if (choice === 'auto') return { error: '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser to be set' };
    return { error: `tool_choice=${choice === 'required' ? '"required"' : `function "${(choice as { name: string }).name}"`} requires --tool-call-parser to be set` };
  }
  // With a parser but without --enable-auto-tool-choice the server answers "auto" with text only.
  return { list, choice: choice === 'auto' && !s.autoTools ? 'none' : choice, parallel };
}

/** The scripted replies this request allows: calls only of offered tools, and no plain text when a call is required. */
export function offeredCalls(say: Candidate[], t: Tools): Candidate[] {
  const forced = t.choice === 'required' || typeof t.choice === 'object';
  return say.flatMap((c) => {
    if (!c.calls) return forced ? [] : [c];
    if (t.choice === 'none') return [];
    const calls = c.calls.flatMap((x) => {
      const tool = t.list.find((y) => y.function!.name === x.name);
      if (typeof t.choice === 'object' && x.name !== t.choice.name) return [];
      if (!tool) return x.unoffered && !forced ? [x] : [];
      // A forced call is written under the schema's rules; a free one is whatever the model writes.
      const args = forced && tool.function!.parameters ? shape(x.arguments, tool.function!.parameters) : x.arguments;
      return args === undefined ? [] : [{ ...x, arguments: args as Record<string, unknown> }];
    });
    return calls.length ? [{ ...c, calls: t.parallel ? calls : calls.slice(0, 1) }] : [];
  });
}
