import { describe, expect, it } from 'vitest';
import { makeShell } from '../../testing';

function withFile(content = 'alpha one\nbeta two\ngamma three\n') {
  const t = makeShell();
  t.vfs().writeFile('/home/student/f.txt', content);
  return t;
}

describe('sed', () => {
  it('substitutes the first match per line, or all with g', () => {
    const t = makeShell();
    expect(t.run("echo 'a-a-a' | sed 's/a/b/'").out).toBe('b-a-a\n');
    expect(t.run("echo 'a-a-a' | sed 's/a/b/g'").out).toBe('b-b-b\n');
    expect(t.run("echo 'a-a-a' | sed 's/a/b/2'").out).toBe('a-b-a\n');
    expect(t.run("echo 'Hello' | sed 's/hello/bye/I'").out).toBe('bye\n');
  });

  it('appends indented lines, with \\n between them', () => {
    const t = makeShell();
    expect(t.run("echo a | sed '/a/a\\  - b\\n    c'").out).toBe('a\n  - b\n    c\n');
  });

  it('supports other delimiters, & and groups', () => {
    const t = makeShell();
    expect(t.run("echo /usr/bin | sed 's#/usr#/opt#'").out).toBe('/opt/bin\n');
    expect(t.run("echo port=80 | sed 's/[0-9]*$/[&]/'").out).toBe('port=[80]\n');
    expect(t.run("echo 'john smith' | sed 's/\\(\\w*\\) \\(\\w*\\)/\\2 \\1/'").out).toBe('smith john\n');
    expect(t.run("echo 'john smith' | sed -E 's/(\\w+) (\\w+)/\\2, \\1/'").out).toBe('smith, john\n');
    expect(t.run("echo a | sed 's/a/x\\ny/'").out).toBe('x\ny\n');
  });

  it('deletes and prints by address', () => {
    const t = withFile();
    expect(t.run("sed '/beta/d' f.txt").out).toBe('alpha one\ngamma three\n');
    expect(t.run("sed '2d' f.txt").out).toBe('alpha one\ngamma three\n');
    expect(t.run("sed '$d' f.txt").out).toBe('alpha one\nbeta two\n');
    expect(t.run("sed -n '2p' f.txt").out).toBe('beta two\n');
    expect(t.run("sed -n '1,2p' f.txt").out).toBe('alpha one\nbeta two\n');
    expect(t.run("sed -n '/alpha/,/beta/p' f.txt").out).toBe('alpha one\nbeta two\n');
    expect(t.run("sed '/beta/!d' f.txt").out).toBe('beta two\n');
    expect(t.run("sed 2q f.txt").out).toBe('alpha one\nbeta two\n');
    expect(t.run("sed -n 's/one/ONE/p' f.txt").out).toBe('alpha ONE\n');
  });

  it('runs several expressions in order', () => {
    const t = withFile();
    expect(t.run("sed -e 's/alpha/A/' -e '/gamma/d' f.txt").out).toBe('A one\nbeta two\n');
    expect(t.run("sed 's/alpha/A/; s/beta/B/' f.txt").out).toBe('A one\nB two\ngamma three\n');
  });

  it('-i edits files in place (optionally keeping a backup)', () => {
    const t = withFile();
    expect(t.run("sed -i 's/two/2/' f.txt")).toMatchObject({ out: '', code: 0 });
    expect(t.read('/home/student/f.txt')).toBe('alpha one\nbeta 2\ngamma three\n');
    t.setup("sed -i.bak '1d' f.txt");
    expect(t.read('/home/student/f.txt.bak')).toBe('alpha one\nbeta 2\ngamma three\n');
    expect(t.read('/home/student/f.txt')).toBe('beta 2\ngamma three\n');
  });

  it('needs permission to edit root files in place', () => {
    const t = makeShell();
    expect(t.run("sed -i 's/a/b/' /etc/hosts")).toMatchObject({ err: "sed: can't read /etc/hosts: Permission denied\n", code: 2 });
    expect(t.run("sudo sed -i '/ip6/d' /etc/hosts").code).toBe(0);
    expect(t.run('grep -c ip6 /etc/hosts').out).toBe('0\n');
  });

  it('reports errors like GNU sed', () => {
    const t = withFile();
    expect(t.run("sed 's/a/b' f.txt")).toMatchObject({ code: 1 });
    expect(t.run("sed 's/a/b' f.txt").err).toMatch(/^sed: -e expression #1, char \d+: unterminated `s' command\n$/);
    expect(t.run("sed 'k' f.txt").err).toMatch(/unknown command: `k'/);
    expect(t.run("sed p nope.txt")).toMatchObject({ err: "sed: can't read nope.txt: No such file or directory\n", code: 2 });
    expect(t.run('sed').code).toBe(1);
    expect(t.run("sed -i 's/a/b/'").err).toBe('sed: no input files\n');
  });
});

describe('tee', () => {
  it('copies stdin to stdout and files', () => {
    const t = makeShell();
    expect(t.run('echo hi | tee a.txt b.txt').out).toBe('hi\n');
    expect(t.read('/home/student/a.txt')).toBe('hi\n');
    expect(t.read('/home/student/b.txt')).toBe('hi\n');
    t.setup('echo again | tee -a a.txt > /dev/null');
    expect(t.read('/home/student/a.txt')).toBe('hi\nagain\n');
  });

  it('works through sudo for root-owned files', () => {
    const t = makeShell();
    expect(t.run('echo x | tee /etc/motd')).toMatchObject({ err: 'tee: /etc/motd: Permission denied\n', code: 1 });
    expect(t.run('echo "10.0.0.5 db" | sudo tee -a /etc/hosts')).toMatchObject({ out: '10.0.0.5 db\n', code: 0 });
    expect(t.read('/etc/hosts')).toMatch(/10\.0\.0\.5 db\n$/);
  });
});

describe('sed: the rest of GNU sed', () => {
  it('a, i, c in one-liner and classic forms, with addresses and ranges', () => {
    const t = withFile();
    expect(t.run("sed '2a inserted after' f.txt").out).toBe('alpha one\nbeta two\ninserted after\ngamma three\n');
    expect(t.run("sed '/beta/i\\\nabove beta' f.txt").out).toBe('alpha one\nabove beta\nbeta two\ngamma three\n');
    expect(t.run("sed '$a\\  indented' f.txt").out).toBe('alpha one\nbeta two\ngamma three\n  indented\n');
    expect(t.run("sed '1,2c\\replaced' f.txt").out).toBe('replaced\ngamma three\n');
    expect(t.run("sed '/gamma/c gone' f.txt").out).toBe('alpha one\nbeta two\ngone\n');
    expect(t.run("sed -i '/^beta/a\\    listen 443 ssl;' f.txt && cat f.txt").out).toBe('alpha one\nbeta two\n    listen 443 ssl;\ngamma three\n');
  });

  it('r and w read and write files; y, =, and q with an exit code', () => {
    const t = withFile();
    t.vfs().writeFile('/home/student/extra.txt', 'EXTRA\n');
    expect(t.run("sed '1r extra.txt' f.txt").out).toBe('alpha one\nEXTRA\nbeta two\ngamma three\n');
    expect(t.run("sed -n '/two/w out.txt' f.txt; cat out.txt").out).toBe('beta two\n');
    expect(t.run("sed 's/one/ONE/w changes.txt' f.txt > /dev/null; cat changes.txt").out).toBe('alpha ONE\n');
    expect(t.run("echo hello | sed 'y/abcdefghij/ABCDEFGHIJ/'").out).toBe('HEllo\n');
    expect(t.run("sed -n '$=' f.txt").out).toBe('3\n');
    expect(t.run("sed '/beta/q 5' f.txt")).toMatchObject({ out: 'alpha one\nbeta two\n', code: 5 });
    expect(t.run("sed '2Q' f.txt").out).toBe('alpha one\n');
  });

  it('n, N, D, P, hold space and labels: the classic one-liners', () => {
    const t = withFile('1\n2\n3\n4\n5\n');
    expect(t.run("sed ':a;N;$!ba;s/\\n/,/g' f.txt").out).toBe('1,2,3,4,5\n');
    expect(t.run("sed -n 'n;p' f.txt").out).toBe('2\n4\n');
    expect(t.run("sed '1!G;h;$!d' f.txt").out).toBe('5\n4\n3\n2\n1\n');
    expect(t.run("sed '$!N;P;D' f.txt").out).toBe('1\n2\n3\n4\n5\n');
    expect(t.run("sed 'N;s/\\n/ + /' f.txt").out).toBe('1 + 2\n3 + 4\n5\n');
    expect(t.run("sed -n '0~2p' f.txt").out).toBe('2\n4\n');
    expect(t.run("sed -n '2,+1p' f.txt").out).toBe('2\n3\n');
    expect(t.run("sed '0,/[0-9]/s//X/' f.txt").out).toBe('X\n2\n3\n4\n5\n');
    expect(t.run("sed -n '/2/,/4/{/3/!p}' f.txt").out).toBe('2\n4\n');
    expect(t.run("echo 'a b' | sed -E ':x; s/(^| )a/\\1A/; tx'").out).toBe('A b\n');
  });

  it('case conversion, -s and -f, and GNU error messages', () => {
    const t = withFile();
    expect(t.run("echo 'hello world' | sed -E 's/(\\w+)/\\u\\1/g'").out).toBe('Hello World\n');
    expect(t.run("echo 'Hello' | sed 's/.*/\\U&/'").out).toBe('HELLO\n');
    t.vfs().writeFile('/home/student/g.txt', 'x\ny\n');
    expect(t.run("sed -s -n '$p' f.txt g.txt").out).toBe('gamma three\ny\n');
    expect(t.run("sed -n '$p' f.txt g.txt").out).toBe('y\n');
    t.vfs().writeFile('/home/student/fix.sed', 's/alpha/ALPHA/\n/gamma/d\n');
    expect(t.run('sed -f fix.sed f.txt').out).toBe('ALPHA one\nbeta two\n');
    expect(t.run("sed 'b nowhere' f.txt").err).toMatch(/can't find label for jump to `nowhere'/);
    expect(t.run("sed '{p' f.txt").err).toMatch(/unmatched `\{'/);
    expect(t.run("sed 'y/ab/c/' f.txt").err).toMatch(/strings for `y' command are different lengths/);
    expect(t.run("sed 'l' f.txt").err).toMatch(/opsipelago: sed `l' is not simulated/);
    expect(t.run("sed --bogus p f.txt").err).toMatch(/^sed: invalid option -- 'bogus'/);
  });
});
