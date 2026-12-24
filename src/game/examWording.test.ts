import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXAMS } from './exams';
import { BADGES } from './badges';
import { EXAM_DISCLAIMER, EXAM_NOTICE, examTrademark } from '../config/site';

/**
 * Step 110: exams are "exam-style practice", never "real" or "official", and promise nothing. The certifications'
 * own names ("Certified Kubernetes Administrator") are the only allowed use of "certified".
 */
const BANNED = /\b(official|real exams?|certified|guarantee[ds]?|guaranteeing)\b/i;
const CERT_NAMES = /Certified Kubernetes (Administrator|Application Developer|Security Specialist)|Linux Foundation Certified System Administrator/g;
/** Saying what the practice is not is fine: "not real exam questions", "no real exam questions". */
const NEGATED = /\b(not|no) real exam questions\b/gi;
const CERT_ACRONYM_TITLE = /\b(LFCS|CKA|CKAD|CKS|SAA)\b/;

function banned(text: string): string | null {
  const m = text.replace(CERT_NAMES, '').replace(NEGATED, '').match(BANNED);
  return m ? m[0] : null;
}

const root = join(__dirname, '..');
const simFiles = readdirSync(join(root, 'content'), { withFileTypes: true })
  .filter((d) => d.isDirectory())
  .flatMap((d) => {
    const dir = join(root, 'content', d.name, 'exams');
    try {
      return readdirSync(dir).filter((f) => f.endsWith('.yaml')).map((f) => join(dir, f));
    } catch {
      return [];
    }
  });
const uiFiles = ['ExamList.tsx', 'ExamView.tsx', 'ExamSimView.tsx', 'ExamNotice.tsx'].map((f) => join(root, 'ui', 'exam', f));

describe('exam wording', () => {
  it('finds the exam simulators', () => {
    expect(simFiles.length).toBeGreaterThanOrEqual(3);
  });

  it.each(simFiles)('%s uses no banned phrase', (file) => {
    expect(banned(readFileSync(file, 'utf8'))).toBeNull();
  });

  it.each(uiFiles)('%s uses no banned phrase', (file) => {
    expect(banned(readFileSync(file, 'utf8'))).toBeNull();
  });

  it('practice exam definitions use no banned phrase and neutral titles', () => {
    for (const e of EXAMS) {
      expect(banned(`${e.title} ${e.description}`), e.id).toBeNull();
      expect(e.title, e.id).not.toMatch(CERT_ACRONYM_TITLE);
    }
  });

  it('exam simulator titles do not name a certification', () => {
    for (const file of simFiles) {
      const title = /^title:\s*(.+)$/m.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
      expect(title, file).not.toMatch(CERT_ACRONYM_TITLE);
      expect(title, file).not.toMatch(/certified/i);
    }
  });

  it('the exam badge promises nothing', () => {
    for (const b of BADGES) expect(banned(`${b.title} ${b.description}`), b.id).toBeNull();
  });

  it('the notice is the brief text, word for word', () => {
    expect(EXAM_NOTICE).toBe(
      'Exam-style practice written for Opsipelago. These are not real exam questions, and Opsipelago is not affiliated with the certification owner.',
    );
    expect(banned(EXAM_DISCLAIMER)).toBeNull();
  });

  it('every exam names who owns the certification it is modelled on', () => {
    for (const e of EXAMS.filter((x) => !x.interviews)) expect(examTrademark(e.modelledOn), e.id).toMatch(/is a trademark of/);
    // Step 162: the SRE and Platform exams copy no certification, and say what they are modelled on instead.
    for (const e of EXAMS.filter((x) => x.interviews)) {
      expect(examTrademark(e.modelledOn), e.id).toBe('');
      expect(e.modelledOn, e.id).toMatch(/interviews$/);
    }
    for (const file of simFiles) {
      const on = /^modelledOn:\s*(.+)$/m.exec(readFileSync(file, 'utf8'))?.[1] ?? '';
      expect(examTrademark(on), file).toMatch(/is a trademark of (The Linux Foundation|Amazon.com, Inc. or its affiliates|HashiCorp, Inc.|Red Hat, Inc.)/);
    }
  });

  it('the banned-phrase check catches each phrase', () => {
    for (const s of ['the official exam', 'real exam questions', 'as in the real exam', 'Get certified', 'a guaranteed pass']) expect(banned(s)).not.toBeNull();
    expect(banned(EXAM_NOTICE)).toBeNull();
    expect(banned('modelled on the Certified Kubernetes Administrator exam')).toBeNull();
  });
});
