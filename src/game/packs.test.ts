import { describe, expect, it } from 'vitest';
import { lessons } from '../content';
import { createShell } from '../sim/core';
import { allCommands, PACK_COMMANDS, PACK_IDS, PACK_REQUIRES, withOnlyPacks, withRequired } from '../sim/registry';
import { ALL_CHECK_TYPES, CORE_CHECK_TYPES, PACK_CHECK_TYPES } from './checkTypes';
import { buildInitialState } from './initialState';
import { loadPacks, packsForMission, packsForMissions, packsInText } from './packs';
import { runCheck } from './validators';

const names = () => allCommands().map((c) => c.name);

describe('simulator packs', () => {
  it('declare exactly the commands they register', () => {
    const core = withOnlyPacks([], names);
    for (const id of PACK_IDS) {
      const own = withOnlyPacks([id], names).filter((n) => !core.includes(n) && !PACK_REQUIRES[id].some((r) => withOnlyPacks([r], names).includes(n)));
      expect(own.sort(), id).toEqual([...PACK_COMMANDS[id]].sort());
    }
    expect(core).toContain('ls');
    expect(core).not.toContain('git');
  });

  it('load what they require first', () => {
    expect(withRequired(['kube'])).toEqual(['git', 'docker', 'kube']);
    expect(withRequired(['cloud'])).toEqual(['git', 'cloud']);
    expect(withRequired(['ops'])).toEqual(['git', 'docker', 'kube', 'cloud', 'ops']);
    expect(withRequired(['ml'])).toEqual(['git', 'docker', 'ml']);
    expect(withRequired([])).toEqual([]);
  });

  it('cover every check type exactly once', () => {
    const all = [...CORE_CHECK_TYPES, ...Object.values(PACK_CHECK_TYPES).flat()];
    expect(new Set(all).size).toBe(all.length);
    expect([...all].sort()).toEqual([...ALL_CHECK_TYPES].sort());
  });

  it('finds the packs of a command line', () => {
    expect(packsInText('ls -la | grep x')).toEqual([]);
    expect(packsInText('kubectl get pods && git status')).toEqual(['kube', 'git']);
    expect(packsInText('echo $(terraform output -raw ip)')).toEqual(['cloud']);
    expect(packsInText('cat docker-compose.yml')).toEqual([]);
  });

  it('finds the pack of a program that only runs in a container', () => {
    expect(packsInText('docker run -d vllm/vllm-openai-cpu:v0.35.0-x86_64 /models/x').sort()).toEqual(['docker', 'ml']);
    for (const m of lessons.find((l) => l.id === 'ai-tools')!.missions.filter((x) => x.type !== 'quiz')) expect(packsForMission(m), m.id).toContain('ml');
  });

  it('gives a clear message for a command whose pack is not loaded', () => {
    withOnlyPacks([], () => {
      const r = createShell().run('kubectl get pods');
      expect(r.exitCode).toBe(127);
      expect(r.output[0].text).toBe("opsipelago: 'kubectl' is not loaded yet — type it directly at the prompt (not inside a script) and it will load\n");
      expect(() => runCheck({ type: 'gitClean', path: '.' }, { state: createShell().state, outputs: [] })).toThrow("check 'gitClean' needs the 'git' pack, which is not loaded");
      expect(() => buildInitialState({ kubeManifests: 'kind: Pod' })).toThrow("this mission needs the 'kube' pack, which is not loaded");
    });
  });

  it('loads on request (a no-op once everything is registered)', async () => {
    await loadPacks(['ops']);
    expect(names()).toEqual(expect.arrayContaining(['kubectl', 'terraform', 'promtool']));
  });
});

describe('packs per lesson', () => {
  const needs = Object.fromEntries(lessons.map((l) => [l.id, packsForMissions(l.missions).join(' ')]));

  it('keeps Linux and theory lessons on the core alone', () => {
    for (const id of ['linux-basics', 'files-permissions', 'processes', 'text-processing', 'systemd', 'network-tools', 'performance', 'foundations', 'sre']) {
      expect(needs[id], id).toBe('');
    }
  });

  it('loads only the tool groups a lesson works with', () => {
    expect(needs['docker-basics']).toBe('git docker');
    expect(needs['git-basics']).toBe('git');
    expect(needs['k8s-workloads']).toBe('git docker kube');
    expect(needs['terraform-basics']).toBe('git cloud');
    expect(needs['observability']).toBe('git docker kube cloud ops');
  });

  it('quizzes need nothing', () => {
    const quiz = lessons.flatMap((l) => l.missions).find((m) => m.type === 'quiz')!;
    expect(packsForMission(quiz)).toEqual([]);
  });
});
