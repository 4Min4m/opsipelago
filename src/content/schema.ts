import type { ExamSim } from '../game/examSim';
import type { Capstone } from '../game/capstone';
import type { Guide } from '../game/guide';
import type { InterviewScenario } from '../game/interviewScenario';
import type { Check, Lesson } from '../game/types';
import { findRoadmap, isRoadmapId, RoadmapId } from '../game/roadmaps';
import { CHECK_TYPES } from '../game/validators';
import pyConfig from '../../scripts/pyodide-packages.json';

const PY_PACKAGES: readonly string[] = pyConfig.packages;

/** Collects every problem in a lesson file, so authors see them all at once. */
class Problems {
  list: string[] = [];
  add(where: string, msg: string) {
    this.list.push(`${where}: ${msg}`);
  }
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);
const isStr = (v: unknown): v is string => typeof v === 'string' && v.length > 0;

function checkCheck(c: unknown, where: string, p: Problems): void {
  if (!isObj(c)) return p.add(where, 'check must be an object');
  if (!CHECK_TYPES.includes(c.type as Check['type'])) return p.add(where, `unknown check type '${String(c.type)}'`);
  const needs = (k: string) => {
    if (!isStr(c[k])) p.add(where, `${String(c.type)} needs '${k}'`);
  };
  switch (c.type) {
    case 'fileExists':
    case 'fileMissing':
    case 'fileOwner':
    case 'cwd':
      needs('path');
      break;
    case 'fileContains':
      needs('path');
      if (c.text === undefined && c.regex === undefined && c.equals === undefined) {
        p.add(where, 'fileContains needs text, regex or equals');
      }
      break;
    case 'fileMode':
      needs('path');
      if (!/^[0-7]{3,4}$/.test(String(c.mode))) p.add(where, `fileMode needs an octal string mode, got '${String(c.mode)}'`);
      break;
    case 'varEquals':
      needs('name');
      break;
    case 'processRunning':
    case 'processAbsent':
      needs('match');
      break;
    case 'commandUsed':
      needs('command');
      break;
    case 'outputContains':
      if (c.text === undefined && c.regex === undefined) p.add(where, 'outputContains needs text or regex');
      break;
    case 'containerAbsent':
    case 'containerEnv':
    case 'containerMount':
    case 'containerNetwork':
    case 'containerInspect':
    case 'containerFile':
    case 'containerPort':
      needs('name');
      if (c.type === 'containerEnv') needs('env');
      if (c.type === 'containerMount') needs('target');
      if (c.type === 'containerNetwork') needs('network');
      if (c.type === 'containerInspect') {
        needs('path');
        if (typeof c.equals !== 'string') p.add(where, 'containerInspect needs a string "equals"');
      }
      if (c.type === 'containerFile') needs('path');
      if (c.type === 'containerPort' && typeof c.hostPort !== 'number') p.add(where, 'containerPort needs a numeric hostPort');
      break;
    case 'containerRunning':
      if (!isStr(c.name) && !isStr(c.image)) p.add(where, 'containerRunning needs name or image');
      break;
    case 'imageExists':
    case 'imageInspect':
      needs('ref');
      if (c.type === 'imageInspect') needs('path');
      break;
    case 'volumeExists':
    case 'networkExists':
      needs('name');
      break;
    case 'httpResponds':
      needs('url');
      break;
    case 'portState':
      needs('host');
      if (typeof c.port !== 'number') p.add(where, 'portState needs a numeric port');
      if (!['ok', 'timeout', 'refused'].includes(String(c.state))) p.add(where, 'portState state must be ok, timeout or refused');
      break;
    case 'pyCheck':
      needs('expr');
      break;
    case 'nginxUpstream':
      needs('host');
      needs('name');
      if (!Array.isArray(c.servers)) p.add(where, 'nginxUpstream needs a servers list');
      break;
    case 'dnsAnswer':
      needs('server');
      needs('name');
      break;
    case 'sudoCan':
      needs('user');
      needs('command');
      break;
    case 'commandResult':
      needs('command');
      if (c.exitCode === undefined && c.stdout === undefined && c.stderr === undefined) p.add(where, 'commandResult needs exitCode, stdout or stderr');
      break;
    case 'serviceActive':
    case 'serviceEnabled':
      needs('unit');
      if (c.type === 'serviceActive' && c.state !== undefined && !['active', 'inactive', 'failed'].includes(String(c.state))) {
        p.add(where, `serviceActive state must be active, inactive or failed`);
      }
      break;
    case 'gitRepo':
    case 'gitHead':
    case 'gitClean':
    case 'gitCommit':
    case 'gitFile':
    case 'gitHistory':
    case 'gitTracked':
    case 'gitStash':
    case 'gitBranch':
      needs('path');
      if (c.type === 'gitHead') needs('branch');
      if (c.type === 'gitBranch') needs('name');
      if (c.type === 'gitCommit') needs('pattern');
      if (c.type === 'gitFile' || c.type === 'gitTracked') needs('file');
      if (c.type === 'gitStash' && typeof c.count !== 'number') p.add(where, 'gitStash needs a numeric count');
      break;
    case 'gitRemote':
      needs('url');
      break;
    case 'kubeResource':
      needs('kind');
      needs('name');
      break;
    case 'kubePods':
      needs('selector');
      break;
    case 'kubeRollout':
      needs('name');
      break;
    case 'kubeEndpoints':
    case 'kubeHttp':
      needs('service');
      break;
    case 'ciRun':
    case 'pullRequest':
    case 'gitlabProject':
      needs('repo');
      break;
    case 'branchProtection':
      needs('repo');
      needs('branch');
      break;
    case 'registryImage':
      needs('ref');
      break;
    case 'argoApp':
      needs('name');
      break;
    case 'kubeVolumeFile':
      needs('claim');
      needs('path');
      break;
    case 'kubeIngress':
      needs('host');
      break;
    case 'kubeCanI':
      needs('as');
      needs('verb');
      needs('resource');
      if (typeof c.allowed !== 'boolean') p.add(where, 'kubeCanI needs allowed: true/false');
      break;
    case 'helmRelease':
    case 'kubeSecretEncrypted':
      needs('name');
      break;
    case 'kubeAdmission':
      needs('manifest');
      if (typeof c.allowed !== 'boolean') p.add(where, 'kubeAdmission needs allowed: true/false');
      break;
    case 'imageSigned':
      needs('ref');
      needs('publicKey');
      break;
    case 'mountedFs':
    case 'bootMount':
      needs('target');
      break;
    case 'lvmVolume':
      needs('vg');
      break;
    case 'fsInfo':
      needs('device');
      break;
    case 'diskUsageBelow':
    case 'inodeUsageBelow':
      needs('mount');
      if (typeof c.percent !== 'number' || c.percent <= 0 || c.percent > 100) p.add(where, `${String(c.type)} needs a percent between 1 and 100`);
      break;
    case 'anyOf':
      if (!Array.isArray(c.checks) || !c.checks.length) p.add(where, 'anyOf needs checks');
      else c.checks.forEach((x, i) => checkCheck(x, `${where}.checks[${i}]`, p));
      break;
    case 'not':
      checkCheck(c.check, `${where}.check`, p);
      break;
    case 'onHost':
      needs('host');
      checkCheck(c.check, `${where}.check`, p);
      break;
    case 'onCluster':
      needs('context');
      checkCheck(c.check, `${where}.check`, p);
      break;
    case 'packageInstalled':
      needs('package');
      break;
    case 'awsResource':
      needs('kind');
      break;
    case 'awsHttp':
      needs('name');
      break;
    case 'tfState':
    case 'tfNoChanges':
      needs('dir');
      break;
    case 'promqlMatches':
    case 'logqlMatches':
    case 'traceqlMatches':
      needs('file');
      needs('reference');
      break;
    case 'alertState':
    case 'ruleLoaded':
      needs('name');
      break;
    case 'trivyClean':
      needs('image');
      break;
    case 'configClean':
    case 'secretsClean':
    case 'certFile':
      needs('path');
      break;
    case 'awsKey':
      needs('id');
      break;
    case 'reachable':
      needs('host');
      break;
    case 'sshdSetting':
      needs('key');
      break;
  }
  for (const key of ['regex', 'pattern'] as const) {
    if (typeof c[key] === 'string') {
      try {
        new RegExp(c[key] as string);
      } catch {
        p.add(where, `invalid regex '${String(c[key])}'`);
      }
    }
  }
}

function checkQuestion(q: unknown, where: string, p: Problems): void {
  if (!isObj(q)) return p.add(where, 'question must be an object');
  if (!isStr(q.prompt)) p.add(where, "missing 'prompt'");
  const opts = Array.isArray(q.options) ? q.options : null;
  const inRange = (i: unknown) => typeof i === 'number' && Number.isInteger(i) && !!opts && i >= 0 && i < opts.length;
  switch (q.kind) {
    case 'single':
      if (!opts || opts.length < 2 || !opts.every(isStr)) p.add(where, 'single needs at least 2 string options');
      if (!inRange(q.answer)) p.add(where, "single needs 'answer' = index of the correct option");
      break;
    case 'multi':
      if (!opts || opts.length < 2 || !opts.every(isStr)) p.add(where, 'multi needs at least 2 string options');
      if (!Array.isArray(q.answers) || !q.answers.length || !q.answers.every(inRange)) p.add(where, "multi needs 'answers' = indices of the correct options");
      else if (new Set(q.answers).size !== q.answers.length) p.add(where, 'multi answers must be unique');
      break;
    case 'number':
      if (typeof q.answer !== 'number' || !Number.isFinite(q.answer)) p.add(where, "number needs a numeric 'answer'");
      if (q.tolerance !== undefined && (typeof q.tolerance !== 'number' || q.tolerance < 0)) p.add(where, "'tolerance' must be a non-negative number");
      break;
    case 'order':
      if (!Array.isArray(q.items) || q.items.length < 2 || !q.items.every(isStr)) p.add(where, 'order needs at least 2 items (in the correct order)');
      else if (new Set(q.items).size !== q.items.length) p.add(where, 'order items must be unique');
      break;
    case 'text':
      if (!Array.isArray(q.accept) || !q.accept.length || !q.accept.every(isStr)) p.add(where, "text needs 'accept' (accepted answers)");
      else
        for (const a of q.accept as string[]) {
          const re = /^\/(.*)\/([a-z]*)$/.exec(a);
          if (re) {
            try {
              new RegExp(re[1], re[2]);
            } catch {
              p.add(where, `invalid regex '${a}'`);
            }
          }
        }
      break;
    default:
      p.add(where, `unknown question kind '${String(q.kind)}' (single, multi, number, order, text)`);
  }
}

function checkMission(m: unknown, where: string, p: Problems): void {
  if (!isObj(m)) return p.add(where, 'mission must be an object');
  for (const k of ['id', 'title', 'prompt']) if (!isStr(m[k])) p.add(where, `missing '${k}'`);
  if (!['guided', 'free', 'boss', 'quiz'].includes(String(m.type))) p.add(where, `type must be guided, free, boss or quiz`);
  if (m.type === 'quiz') {
    // Knowledge checks: questions instead of a machine, validator and solution.
    if (!Array.isArray(m.questions) || !m.questions.length) p.add(where, 'quiz needs questions');
    else m.questions.forEach((q, i) => checkQuestion(q, `${where}.questions[${i}]`, p));
    if (typeof m.xp !== 'number' || m.xp <= 0) p.add(where, "'xp' must be a positive number");
    for (const k of ['validator', 'solution', 'initialState']) if (k in m) p.add(where, `quiz missions don't take '${k}'`);
    if (Array.isArray(m.hints) && m.hints.length) p.add(where, 'quiz missions must not have hints');
    m.hints = [];
    m.validator = { checks: [] };
    m.solution = [];
    if (m.par === undefined && Array.isArray(m.questions)) m.par = m.questions.length;
    return;
  }
  if (m.notebook !== undefined) {
    const nb = m.notebook;
    if (!isObj(nb)) p.add(where, "'notebook' must be an object");
    else {
      if (nb.packages !== undefined && (!Array.isArray(nb.packages) || !nb.packages.every((x) => typeof x === 'string' && (PY_PACKAGES as readonly string[]).includes(x)))) {
        p.add(where, `notebook.packages must be a list of: ${PY_PACKAGES.join(', ')}`);
      }
      if (nb.files !== undefined && (!isObj(nb.files) || !Object.values(nb.files).every((v) => typeof v === 'string'))) p.add(where, 'notebook.files must map paths to text');
      if (nb.cells !== undefined && (!Array.isArray(nb.cells) || !nb.cells.every((c) => typeof c === 'string'))) p.add(where, 'notebook.cells must be a list of code strings');
    }
    if (m.initialState !== undefined) p.add(where, "notebook missions don't take 'initialState'");
    const checks = isObj(m.validator) && Array.isArray(m.validator.checks) ? m.validator.checks : [];
    if (checks.some((c) => !isObj(c) || c.type !== 'pyCheck')) p.add(where, 'notebook missions are checked with pyCheck only');
  } else if (isObj(m.validator) && Array.isArray(m.validator.checks) && m.validator.checks.some((c) => isObj(c) && c.type === 'pyCheck')) {
    p.add(where, 'pyCheck only works in notebook missions');
  }
  if (!Array.isArray(m.hints)) p.add(where, "missing 'hints' (use [] for none)");
  else {
    m.hints.forEach((h, i) => {
      if (!isObj(h) || !isStr(h.text) || typeof h.cost !== 'number') p.add(`${where}.hints[${i}]`, 'hint needs text and numeric cost');
    });
    if (m.type !== 'guided' && m.hints.length) p.add(where, `${String(m.type)} missions must not have hints`);
  }
  if (typeof m.xp !== 'number' || m.xp <= 0) p.add(where, "'xp' must be a positive number");
  if (typeof m.par !== 'number' || m.par <= 0) p.add(where, "'par' must be a positive number");
  if (!Array.isArray(m.solution) || !m.solution.length) p.add(where, "missing 'solution' (reference command lines)");
  else m.solution.forEach((line, i) => {
    if (typeof line !== 'string') p.add(`${where}.solution[${i}]`, 'must be a string (quote lines that contain ": ")');
  });
  const v = m.validator;
  if (!isObj(v) || !Array.isArray(v.checks) || !v.checks.length) p.add(where, 'validator needs at least one check');
  else {
    v.checks.forEach((c, i) => checkCheck(c, `${where}.validator.checks[${i}]`, p));
    if (v.guards !== undefined) {
      if (!Array.isArray(v.guards)) p.add(where, 'validator.guards must be a list');
      else v.guards.forEach((c, i) => checkCheck(c, `${where}.validator.guards[${i}]`, p));
    }
  }
}

function checkLearn(l: unknown, missions: unknown, where: string, p: Problems): void {
  if (!isObj(l)) return p.add(where, 'learn must be an object');
  if (!isStr(l.concept)) p.add(where, "missing 'concept'");
  const ex = l.example;
  if (!isObj(ex)) p.add(where, "missing 'example'");
  else {
    if (ex.intro !== undefined && !isStr(ex.intro)) p.add(`${where}.example`, "'intro' must be text");
    if (ex.from !== undefined && !(Array.isArray(missions) && missions.some((m) => isObj(m) && m.id === ex.from && m.type !== 'quiz')))
      p.add(`${where}.example`, `'from' must name a hands-on mission of this lesson (got '${String(ex.from)}')`);
    if (ex.from !== undefined && ex.initialState !== undefined) p.add(`${where}.example`, "use 'from' or 'initialState', not both");
    if (ex.initialState !== undefined && !isObj(ex.initialState)) p.add(`${where}.example`, "'initialState' must be an object");
    if (ex.setup !== undefined && (!Array.isArray(ex.setup) || !ex.setup.every(isStr))) p.add(`${where}.example`, "'setup' must be a list of command lines");
    if (!Array.isArray(ex.steps) || !ex.steps.length) p.add(`${where}.example`, 'an example needs steps');
    else
      ex.steps.forEach((s, i) => {
        if (!isObj(s) || !isStr(s.cmd) || typeof s.output !== 'string') p.add(`${where}.example.steps[${i}]`, "a step needs 'cmd' and 'output' ('' when it prints nothing)");
      });
  }
  if (!Array.isArray(l.cheatsheet) || l.cheatsheet.length < 3) p.add(where, "'cheatsheet' needs at least three entries");
  else l.cheatsheet.forEach((c, i) => (!isObj(c) || !isStr(c.cmd) || !isStr(c.does)) && p.add(`${where}.cheatsheet[${i}]`, "an entry needs 'cmd' and 'does'"));
  if (!Array.isArray(l.mistakes) || l.mistakes.length < 2) p.add(where, "'mistakes' needs at least two entries");
  else l.mistakes.forEach((m, i) => (!isObj(m) || !isStr(m.mistake) || !isStr(m.fix)) && p.add(`${where}.mistakes[${i}]`, "an entry needs 'mistake' and 'fix'"));
}

/** Validate an untrusted parsed lesson of `roadmap`. Throws with every problem listed. */
export function assertLesson(data: unknown, source: string, roadmap: RoadmapId = 'devops'): Lesson {
  const p = new Problems();
  if (!isObj(data)) throw new Error(`${source}: lesson must be an object`);
  for (const k of ['id', 'title', 'theory']) if (!isStr(data[k])) p.add(source, `missing '${k}'`);
  if (!findRoadmap(roadmap).branches.some((b) => b.id === data.branch)) p.add(source, `unknown branch '${String(data.branch)}'`);
  if (!Array.isArray(data.prerequisites)) p.add(source, "missing 'prerequisites' (use [] for none)");
  if (data.sources !== undefined && (!Array.isArray(data.sources) || !data.sources.every(isStr))) p.add(source, "'sources' must be a list of note paths");
  if (data.reading !== undefined) {
    if (!Array.isArray(data.reading)) p.add(source, "'reading' must be a list of {title, url}");
    else data.reading.forEach((r, i) => (!isObj(r) || !isStr(r.title) || !isStr(r.url) || !r.url.startsWith('https://')) && p.add(`${source} reading[${i}]`, "a link needs 'title' and an https 'url'"));
  }
  if (data.learn !== undefined) checkLearn(data.learn, data.missions, `${source} learn`, p);
  if (!Array.isArray(data.missions) || !data.missions.length) p.add(source, 'lesson needs missions');
  else {
    const ids = new Set<string>();
    data.missions.forEach((m, i) => {
      checkMission(m, `${source} missions[${i}]`, p);
      const id = isObj(m) ? String(m.id) : '';
      if (ids.has(id)) p.add(source, `duplicate mission id '${id}'`);
      ids.add(id);
    });
  }
  if (p.list.length) throw new Error('Invalid lesson content:\n  ' + p.list.join('\n  '));
  return { ...(data as unknown as Lesson), roadmap };
}

/** Cross-lesson checks: unique ids and prerequisites that exist. */
/**
 * Lesson ids are unique and prerequisites exist. With `ordered` (a roadmap's course), every
 * prerequisite also comes earlier; the whole library is not one course, so it skips that.
 */
export function assertCatalog(lessons: Lesson[], ordered = true): void {
  const ids = new Set(lessons.map((l) => l.id));
  const problems: string[] = [];
  if (ids.size !== lessons.length) problems.push('duplicate lesson ids');
  const seen = new Set<string>();
  for (const l of lessons) {
    for (const pre of l.prerequisites) {
      if (!ids.has(pre)) problems.push(`${l.id}: unknown prerequisite '${pre}'`);
      else if (ordered && !seen.has(pre)) problems.push(`${l.id}: prerequisite '${pre}' must come earlier in the course`);
    }
    seen.add(l.id);
  }
  if (problems.length) throw new Error('Invalid lesson catalog:\n  ' + problems.join('\n  '));
}


/** Validate an untrusted parsed capstone project. Throws with every problem listed. */
export function assertCapstone(data: unknown, source: string, roadmap: RoadmapId = 'devops'): Capstone {
  const p = new Problems();
  if (!isObj(data)) throw new Error(`${source}: capstone must be an object`);
  for (const k of ['id', 'title', 'summary', 'intro']) if (!isStr(data[k])) p.add(source, `missing '${k}'`);
  if (!isObj(data.initialState)) p.add(source, "missing 'initialState'");
  if (!Array.isArray(data.stages) || data.stages.length < 2) p.add(source, 'a capstone needs at least two stages');
  if (Array.isArray(data.stages)) {
    const ids = new Set<string>();
    data.stages.forEach((st, i) => {
      const where = `${source} stages[${i}]`;
      if (!isObj(st)) return p.add(where, 'stage must be an object');
      for (const k of ['id', 'title', 'prompt']) if (!isStr(st[k])) p.add(where, `missing '${k}'`);
      if (ids.has(String(st.id))) p.add(where, `duplicate stage id '${String(st.id)}'`);
      ids.add(String(st.id));
      if (!Array.isArray(st.hints) || !st.hints.every(isStr)) p.add(where, "'hints' must be a list of strings (use [] for none)");
      if (typeof st.xp !== 'number' || st.xp <= 0) p.add(where, "'xp' must be a positive number");
      if (st.setup !== undefined && (!Array.isArray(st.setup) || !st.setup.every(isStr))) p.add(where, "'setup' must be a list of command lines");
      if (st.postgres !== undefined && (!Array.isArray(st.postgres) || !st.postgres.every((x) => isObj(x) && isStr(x.host) && typeof x.sql === 'string'))) p.add(where, "'postgres' must be a list of { host, db?, sql, sessions? }");
      if (!Array.isArray(st.solution) || !st.solution.length || !st.solution.every((l) => typeof l === 'string')) p.add(where, "missing 'solution' (reference command lines)");
      const v = st.validator;
      if (!isObj(v) || !Array.isArray(v.checks) || !v.checks.length) p.add(where, 'validator needs at least one check');
      else {
        v.checks.forEach((c, k) => checkCheck(c, `${where}.validator.checks[${k}]`, p));
        if (Array.isArray(v.guards)) v.guards.forEach((c, k) => checkCheck(c, `${where}.validator.guards[${k}]`, p));
      }
    });
  }
  if (p.list.length) throw new Error('Invalid capstone content:\n  ' + p.list.join('\n  '));
  return { ...(data as unknown as Capstone), roadmap };
}

export function assertExamSim(data: unknown, source: string, roadmap: RoadmapId = 'devops'): ExamSim {
  const p = new Problems();
  if (!isObj(data)) throw new Error(`${source}: exam simulator must be an object`);
  for (const k of ['id', 'title', 'modelledOn', 'summary', 'intro']) if (!isStr(data[k])) p.add(source, `missing '${k}'`);
  for (const k of ['minutes', 'passPercent', 'xp']) if (typeof data[k] !== 'number' || (data[k] as number) <= 0) p.add(source, `'${k}' must be a positive number`);
  if (!isObj(data.initialState)) p.add(source, "missing 'initialState'");
  if (!Array.isArray(data.tasks) || data.tasks.length < 2) p.add(source, 'an exam simulator needs at least two tasks');
  if (Array.isArray(data.tasks)) {
    const ids = new Set<string>();
    let weights = 0;
    data.tasks.forEach((t, i) => {
      const where = `${source} tasks[${i}]`;
      if (!isObj(t)) return p.add(where, 'task must be an object');
      for (const k of ['id', 'title', 'prompt', 'domain']) if (!isStr(t[k])) p.add(where, `missing '${k}'`);
      if (t.context !== undefined && !isStr(t.context)) p.add(where, "'context' must be a context name");
      if (t.host !== undefined && !isStr(t.host)) p.add(where, "'host' must be a machine name");
      if (t.host !== undefined && t.context !== undefined) p.add(where, "a task names a 'context' or a 'host', not both");
      if (ids.has(String(t.id))) p.add(where, `duplicate task id '${String(t.id)}'`);
      ids.add(String(t.id));
      if (typeof t.weight !== 'number' || t.weight <= 0) p.add(where, "'weight' must be a positive number");
      else weights += t.weight;
      if (t.setup !== undefined && (!Array.isArray(t.setup) || !t.setup.every(isStr))) p.add(where, "'setup' must be a list of command lines");
      if (!Array.isArray(t.solution) || !t.solution.length || !t.solution.every((l) => typeof l === 'string')) p.add(where, "missing 'solution' (reference command lines)");
      const v = t.validator;
      if (!isObj(v) || !Array.isArray(v.checks) || !v.checks.length) p.add(where, 'validator needs at least one check');
      else {
        v.checks.forEach((c, k) => checkCheck(c, `${where}.validator.checks[${k}]`, p));
        if (Array.isArray(v.guards)) v.guards.forEach((c, k) => checkCheck(c, `${where}.validator.guards[${k}]`, p));
      }
    });
    if (Math.abs(weights - 100) > 0.001) p.add(source, `task weights add up to ${weights}, not 100`);
  }
  if (p.list.length) throw new Error('Invalid exam simulator content:\n  ' + p.list.join('\n  '));
  return { ...(data as unknown as ExamSim), roadmap };
}

/** An interview scenario (`<roadmap>/interviews/*.yaml`, step 164; model in `game/interviewScenario.ts`). */
export function assertScenario(data: unknown, source: string, roadmap: RoadmapId = 'devops'): InterviewScenario {
  const p = new Problems();
  if (!isObj(data)) throw new Error(`${source}: interview scenario must be an object`);
  for (const k of ['id', 'title', 'role', 'summary', 'opening', 'prompt', 'debrief']) if (!isStr(data[k])) p.add(source, `missing '${k}'`);
  for (const k of ['minutes', 'xp', 'par']) if (typeof data[k] !== 'number' || (data[k] as number) <= 0) p.add(source, `'${k}' must be a positive number`);
  if (!Array.isArray(data.roadmaps) || !data.roadmaps.length || !data.roadmaps.every(isRoadmapId)) p.add(source, "'roadmaps' must list career paths (src/game/roadmaps.ts)");
  if (!isObj(data.initialState)) p.add(source, "missing 'initialState'");
  if (!Array.isArray(data.solution) || !data.solution.length || !data.solution.every((l) => typeof l === 'string')) p.add(source, "missing 'solution' (reference command lines)");
  const v = data.validator;
  if (!isObj(v) || !Array.isArray(v.checks) || !v.checks.length) p.add(source, 'validator needs at least one check');
  else {
    v.checks.forEach((c, k) => checkCheck(c, `${source} validator.checks[${k}]`, p));
    if (Array.isArray(v.guards)) v.guards.forEach((c, k) => checkCheck(c, `${source} validator.guards[${k}]`, p));
  }
  if (!Array.isArray(data.followUps) || data.followUps.length < 2) p.add(source, 'a scenario needs at least two follow-up questions');
  else data.followUps.forEach((q, i) => {
    checkQuestion(q, `${source} followUps[${i}]`, p);
    if (isObj(q) && !isStr(q.explain)) p.add(`${source} followUps[${i}]`, "missing 'explain' (shown after the answer)");
  });
  if (!Array.isArray(data.rubric) || data.rubric.length < 3 || !data.rubric.every(isStr)) p.add(source, "'rubric' needs at least three points");
  if (p.list.length) throw new Error('Invalid interview scenario:\n  ' + p.list.join('\n  '));
  return { ...(data as unknown as InterviewScenario), roadmap };
}

/** The "Start here" guide of a roadmap (`<roadmap>/guide/start.yaml`); references are checked by `guideProblems`. */
export function assertGuide(data: unknown, source: string, roadmap: RoadmapId = 'devops'): Guide {
  const p = new Problems();
  if (!isObj(data)) throw new Error(`${source}: guide must be an object`);
  for (const k of ['title', 'intro', 'howItWorks']) if (!isStr(data[k])) p.add(source, `missing '${k}'`);
  if (!Array.isArray(data.paths) || !data.paths.length) p.add(source, 'a guide needs at least one path');
  else
    data.paths.forEach((path, i) => {
      const where = `${source} paths[${i}]`;
      if (!isObj(path)) return p.add(where, 'path must be an object');
      for (const k of ['id', 'title', 'icon', 'goal', 'summary']) if (!isStr(path[k])) p.add(where, `missing '${k}'`);
      if (!Array.isArray(path.steps) || path.steps.length < 2) return p.add(where, 'a path needs at least two steps');
      path.steps.forEach((s, k) => {
        const at = `${where}.steps[${k}]`;
        if (!isObj(s)) return p.add(at, 'step must be an object');
        const kinds = ['lesson', 'capstone', 'exam', 'examSim'].filter((x) => x in s);
        if (kinds.length !== 1 || !isStr(s[kinds[0]])) p.add(at, 'a step names exactly one of lesson, capstone, exam or examSim');
        if (s.note !== undefined && !isStr(s.note)) p.add(at, "'note' must be text");
      });
    });
  if (!Array.isArray(data.reading)) p.add(source, "missing 'reading' (one entry per track)");
  else
    data.reading.forEach((r, i) => {
      const where = `${source} reading[${i}]`;
      if (!isObj(r)) return p.add(where, 'reading must be an object');
      for (const k of ['track', 'before']) if (!isStr(r[k])) p.add(where, `missing '${k}'`);
      if (r.notes !== undefined && (!Array.isArray(r.notes) || !r.notes.every(isStr))) p.add(where, "'notes' must be a list of note paths");
      if (!Array.isArray(r.links) || !r.links.length) return p.add(where, 'reading needs at least one link');
      r.links.forEach((l, k) => {
        if (!isObj(l) || !isStr(l.title) || !isStr(l.url)) return p.add(`${where}.links[${k}]`, 'a link needs title and url');
        if (!/^https:\/\//.test(l.url)) p.add(`${where}.links[${k}]`, 'links must be https URLs');
      });
    });
  if (p.list.length) throw new Error('Invalid guide content:\n  ' + p.list.join('\n  '));
  return { ...(data as unknown as Guide), roadmap };
}
