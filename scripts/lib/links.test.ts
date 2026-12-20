import { describe, expect, it } from 'vitest';
import { byHost, classify } from './links.mjs';
import { medianRun } from './lighthouse';

describe('link checker (step 160)', () => {
  it('fails only links that are clearly dead', () => {
    expect(classify(null)).toBe('ok');
    expect(classify(404)).toBe('dead');
    expect(classify(410)).toBe('dead');
    expect(classify('ENOTFOUND')).toBe('dead');
    expect(classify(403)).toBe('unverified');
    expect(classify(429)).toBe('unverified');
    expect(classify('ETIMEDOUT')).toBe('unverified');
  });
  it('groups links by host', () => {
    expect(byHost(['https://a.org/1', 'https://b.org/1', 'https://a.org/2'])).toEqual([['https://a.org/1', 'https://a.org/2'], ['https://b.org/1']]);
  });
});

describe('Lighthouse median run (step 160)', () => {
  it('keeps the run with the median performance score and lists every run', () => {
    const run = (p: number) => ({ path: '/', scores: { performance: p }, failing: [] });
    const m = medianRun([run(89), run(97), run(93)]);
    expect(m.scores.performance).toBe(93);
    expect(m.runs).toEqual([89, 97, 93]);
  });
});
