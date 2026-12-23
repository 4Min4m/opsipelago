import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { campaignQuery, withoutCampaign, countingAllowed, countPath, eventPath, hitUrl, referrerOrigin } from './counter';
import { EVENTS } from './counterEvents';

function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = join(dir, f);
    return statSync(p).isDirectory() ? sourceFiles(p) : /\.tsx?$/.test(f) && !/\.test\.tsx?$/.test(f) ? [p] : [];
  });
}

describe('usage counter', () => {
  it('counts routes without mission numbers or ids beyond the lesson', () => {
    expect(countPath('/')).toBe('/');
    expect(countPath('/paths/sre')).toBe('/paths/sre');
    expect(countPath('/lessons/linux-basics/2')).toBe('/lessons/linux-basics');
    expect(countPath('/exams/cka')).toBe('/exams/cka');
    expect(countPath('/projects')).toBe('/projects');
    expect(countPath('/review/find-the-todo')).toBe('/review/find-the-todo');
  });

  it('only counts in production, with a URL, without opt-out or Do Not Track', () => {
    const base = { prod: true, url: 'https://x.goatcounter.com/count', optedOut: false, dnt: false };
    expect(countingAllowed(base)).toBe(true);
    expect(countingAllowed({ ...base, prod: false })).toBe(false);
    expect(countingAllowed({ ...base, url: '' })).toBe(false);
    expect(countingAllowed({ ...base, optedOut: true })).toBe(false);
    expect(countingAllowed({ ...base, dnt: true })).toBe(false);
  });
});

describe('events (step 134)', () => {
  it("are the brief's list", () => {
    expect(Object.keys(EVENTS)).toEqual([
      'first-visit-notice-dismissed',
      'path-selected',
      'mission-started',
      'mission-completed',
      'boss-won',
      'exam-started',
      'exam-finished',
      'card-created',
      'card-shared',
      'progress-exported',
      'progress-imported',
      'progress-transferred',
      'mistake-reported',
      'theme-changed',
    ]);
  });

  it('every event is sent from somewhere in the app', () => {
    const src = sourceFiles(join(__dirname, 'ui')).map((f) => readFileSync(f, 'utf8')).join('\n');
    for (const name of Object.keys(EVENTS)) expect(src, name).toMatch(new RegExp(`countEvent\\(\\s*'${name}'|event(?:=| = )['"]${name}['"]`));
  });

  it('a name carries only a plain id after the colon, never free text', () => {
    expect(eventPath('exam-started', 'cka')).toBe('exam-started:cka');
    expect(eventPath('mission-completed', 'milestone-10')).toBe('mission-completed:milestone-10');
    expect(eventPath('boss-won')).toBe('boss-won');
    expect(eventPath('card-shared', 'my name@example')).toBe('card-shared');
    expect(eventPath('card-shared', 'Hello World')).toBe('card-shared');
    expect(eventPath('path-selected', 'x'.repeat(80))).toBe('path-selected');
    // GoatCounter: an event name cannot start with "/".
    for (const name of Object.keys(EVENTS)) expect(name.startsWith('/')).toBe(false);
  });

  it('drops the campaign tags from an address and keeps the rest', () => {
    expect(withoutCampaign('?utm_campaign=launch&ref=linkedin&utm_medium=social')).toBe('');
    expect(withoutCampaign('?x=1&utm_source=reddit')).toBe('?x=1');
    expect(withoutCampaign('')).toBe('');
  });

  it('keeps only the campaign tags of an address', () => {
    expect(campaignQuery('?utm_campaign=launch&utm_source=mastodon&email=a%40b.c&ref=x')).toBe('?utm_campaign=launch&utm_source=mastodon&ref=x');
    expect(campaignQuery('?campaign=spring&src=newsletter&source=blog')).toBe('?campaign=spring&src=newsletter&source=blog');
    expect(campaignQuery('?q=secret')).toBe('');
    expect(campaignQuery('')).toBe('');
  });

  it('sends the referring site without its path, and nothing for our own pages', () => {
    expect(referrerOrigin('https://news.example.org/item?id=1', 'https://opsipelago.test')).toBe('https://news.example.org');
    expect(referrerOrigin('https://opsipelago.test/lessons', 'https://opsipelago.test')).toBe('');
    expect(referrerOrigin('', 'https://opsipelago.test')).toBe('');
    expect(referrerOrigin('android-app://com.x/', 'https://opsipelago.test')).toBe('');
  });

  it("builds GoatCounter's /count URL with its documented parameters", () => {
    const url = new URL(hitUrl('https://x.goatcounter.com/count', { p: 'exam-started:cka', t: 'A practice exam', e: true, b: 153 }, 'abcde'));
    expect(url.origin + url.pathname).toBe('https://x.goatcounter.com/count');
    expect(Object.fromEntries(url.searchParams)).toEqual({ p: 'exam-started:cka', t: 'A practice exam', e: 'true', b: '153', rnd: 'abcde' });
    const page = new URL(hitUrl('https://x.goatcounter.com/count', { p: '/lessons/x', t: 'T', r: '', q: '?utm_campaign=a', e: false }, 'r'));
    expect(Object.fromEntries(page.searchParams)).toEqual({ p: '/lessons/x', t: 'T', q: '?utm_campaign=a', rnd: 'r' });
  });
});
