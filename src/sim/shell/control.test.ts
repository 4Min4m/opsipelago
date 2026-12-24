import { describe, expect, it } from 'vitest';
import { makeShell } from '../testing';
import { needsMoreInput, parse, ParseError } from './parser';

function syntaxError(input: string): string {
  try {
    parse(input);
  } catch (e) {
    if (e instanceof ParseError) return e.message;
    throw e;
  }
  return 'no error';
}

describe('set -a', () => {
  it('exports what a sourced file assigns, until set +a', () => {
    const t = makeShell();
    t.setup("printf 'CITY=Bremen\\n' > app.env");
    expect(t.run('. ./app.env; env | grep CITY').out).toBe('');
    expect(t.run('set -a; . ./app.env; set +a; LATER=1; env | grep -E "CITY|LATER"').out).toBe('CITY=Bremen\n');
  });
});

describe('if and case', () => {
  it('runs the first branch whose condition succeeds', () => {
    const t = makeShell();
    expect(t.run('if [ -d /etc ]; then echo dir; else echo none; fi').out).toBe('dir\n');
    expect(t.run('if [ -f /nope ]; then echo a; elif [ -f /etc/hostname ]; then echo b; else echo c; fi').out).toBe('b\n');
    expect(t.run('if false; then echo a; fi; echo "code=$?"').out).toBe('code=0\n');
    expect(t.run('if ! grep -q nothing /etc/hostname; then echo missing; fi').out).toBe('missing\n');
    expect(t.run('if true\nthen\n  echo multi\nfi').out).toBe('multi\n');
  });

  it('matches case patterns, alternatives and quoted text', () => {
    const t = makeShell();
    const pick = (v: string) => t.run(`case "${v}" in start|run) echo up;; st*p) echo down;; "*") echo star;; *) echo other;; esac`).out;
    expect(pick('run')).toBe('up\n');
    expect(pick('stop')).toBe('down\n');
    expect(pick('*')).toBe('star\n');
    expect(pick('zzz')).toBe('other\n');
    expect(t.run('case x in\n  (y) echo y ;;\n  x)\n    echo first\n    echo second\nesac').out).toBe('first\nsecond\n');
    expect(t.run('case x in y) echo y;; esac; echo $?').out).toBe('0\n');
  });

  it('reports syntax errors like bash', () => {
    expect(syntaxError('fi')).toBe("bash: syntax error near unexpected token `fi'");
    expect(syntaxError('if true; then fi')).toBe("bash: syntax error near unexpected token `fi'");
    expect(syntaxError('for 1x in a; do :; done')).toBe("bash: `1x': not a valid identifier");
    expect(syntaxError('echo a; done')).toBe("bash: syntax error near unexpected token `done'");
    expect(syntaxError('f() echo hi')).toBe("bash: syntax error near unexpected token `hi'");
    expect(syntaxError('( echo a')).toBe('bash: syntax error: unexpected end of file');
  });

  it('asks for more input until the construct is closed', () => {
    for (const text of ['if true; then', 'for i in 1 2; do', 'while true', 'case x in', 'f() {', 'f() {\necho hi', '( echo a', '[[ -f x &&', 'if true; then echo a; else']) {
      expect(needsMoreInput(text), text).toBe(true);
    }
    for (const text of ['if true; then :; fi', 'f() { :; }', 'echo fi', 'echo }', 'for i in 1; do :; done']) {
      expect(needsMoreInput(text), text).toBe(false);
    }
  });
});

describe('loops', () => {
  it('iterates over words, globs, brace ranges and command output', () => {
    const t = makeShell();
    t.setup('mkdir logs', 'touch logs/a.log logs/b.log logs/c.txt');
    expect(t.run('for f in logs/*.log; do echo "file $f"; done').out).toBe('file logs/a.log\nfile logs/b.log\n');
    expect(t.run('for n in {1..3}; do echo -n "$n "; done').out).toBe('1 2 3 ');
    expect(t.run('for u in $(head -2 /etc/passwd | sed "s/:.*//"); do echo "user $u"; done').out).toMatch(/^user root\nuser /);
    expect(t.run('for x in a "b c"; do echo "<$x>"; done').out).toBe('<a>\n<b c>\n');
    expect(t.run('for x in; do echo never; done; echo $?').out).toBe('0\n');
  });

  it('runs while, until and C-style loops', () => {
    const t = makeShell();
    expect(t.run('i=0; while [ $i -lt 3 ]; do i=$((i + 1)); done; echo $i').out).toBe('3\n');
    expect(t.run('n=5; until ((n <= 2)); do ((n--)); done; echo $n').out).toBe('2\n');
    expect(t.run('for ((i = 0; i < 3; i++)); do echo -n $i; done').out).toBe('012');
    expect(t.run('for ((i = 3; i > 0; i -= 2)) do echo -n $i; done').out).toBe('31');
  });

  it('supports break and continue, with levels', () => {
    const t = makeShell();
    expect(t.run('for i in 1 2 3 4; do [ $i = 2 ] && continue; [ $i = 4 ] && break; echo $i; done').out).toBe('1\n3\n');
    expect(t.run('for a in 1 2; do for b in x y; do [ $b = y ] && continue 2; echo $a$b; done; done').out).toBe('1x\n2x\n');
    expect(t.run('for a in 1 2; do for b in x y; do break 2; done; done; echo out').out).toBe('out\n');
    expect(t.run('break')).toMatchObject({ err: "bash: break: only meaningful in a `for', `while', or `until' loop\n", code: 0 });
  });

  it('reads input line by line', () => {
    const t = makeShell();
    t.run('printf "web 80\\ndb 5432\\n" > ports.txt');
    expect(t.run('while read -r name port; do echo "$name listens on $port"; done < ports.txt').out).toBe('web listens on 80\ndb listens on 5432\n');
    expect(t.run('cat ports.txt | while read line; do echo "[$line]"; done').out).toBe('[web 80]\n[db 5432]\n');
    expect(t.run('grep -c . ports.txt | while read n; do echo "$n lines"; done').out).toBe('2 lines\n');
    expect(t.run('while IFS=: read -r user _ uid rest; do [ "$uid" = 0 ] && echo "$user"; done < /etc/passwd').out).toBe('root\n');
  });

  it('sends the output of a whole loop through pipes and redirects', () => {
    const t = makeShell();
    expect(t.run('for i in 3 1 2; do echo $i; done | sort | head -2').out).toBe('1\n2\n');
    t.run('for i in 1 2; do echo "line $i"; echo "warn $i" >&2; done > out.txt 2> err.txt');
    expect(t.read('/home/student/out.txt')).toBe('line 1\nline 2\n');
    expect(t.read('/home/student/err.txt')).toBe('warn 1\nwarn 2\n');
    expect(t.run('{ echo a; echo b; } | wc -l').out).toBe('2\n');
  });

  it('stops a runaway loop instead of freezing the page', () => {
    const t = makeShell();
    const r = t.run('while true; do :; done; echo after');
    expect(r).toEqual({ out: '', err: 'opsipelago: stopped after 10000 loop iterations (an infinite loop?)\n', code: 130 });
    expect(t.run('echo ok').out).toBe('ok\n');
  });

  it('waits with sleep inside until, using simulated time', () => {
    const t = makeShell();
    const before = t.state.clock;
    expect(t.run('n=0; until [ $n -ge 3 ]; do sleep 5; n=$((n + 1)); done; echo ready').out).toBe('ready\n');
    expect(t.state.clock - before).toBeGreaterThanOrEqual(15000);
  });
});

describe('[[ ]] and (( ))', () => {
  it('tests strings, patterns, regular expressions, numbers and files', () => {
    const t = makeShell();
    const ok = (expr: string) => t.run(`[[ ${expr} ]]`).code === 0;
    t.run('name=web-01.prod; empty=""; n=7');
    expect(ok('$name == web-*')).toBe(true);
    expect(ok('$name == "web-*"')).toBe(false);
    expect(ok('$name != db-*')).toBe(true);
    expect(ok('$name =~ ^web-[0-9]+\\.(prod|staging)$')).toBe(true);
    expect(ok('$name =~ ^db')).toBe(false);
    expect(ok('-z $empty && -n $name')).toBe(true);
    expect(ok('$n -gt 5 && $n -le 7')).toBe(true);
    expect(ok('$n -eq 3 || ( -d /etc && ! -f /etc )')).toBe(true);
    expect(ok('-f /etc/hostname && -r /etc/hostname')).toBe(true);
    expect(ok('-e /nope')).toBe(false);
    expect(ok('abc < abd')).toBe(true);
    expect(ok('$empty')).toBe(false);
    // No word splitting inside [[ ]]: an unquoted variable with spaces is one operand.
    expect(t.run('v="a b"; [[ $v == "a b" ]] && echo same').out).toBe('same\n');
  });

  it('uses the arithmetic value as the exit status of (( ))', () => {
    const t = makeShell();
    expect(t.run('((2 > 1)); echo $?').out).toBe('0\n');
    expect(t.run('((0)); echo $?').out).toBe('1\n');
    expect(t.run('x=4; ((x += 2)); ((x++)); echo $x').out).toBe('7\n');
    expect(t.run('if ((x % 2)); then echo odd; else echo even; fi').out).toBe('odd\n');
    expect(t.run('((1 / 0))')).toMatchObject({ err: 'bash: 1 / 0: division by 0 (error token is "0")\n', code: 1 });
  });
});

describe('functions', () => {
  it('receives arguments, returns a status and keeps locals private', () => {
    const t = makeShell();
    t.run('greet() { local who=${1:-world}; count=$#; echo "hello $who"; return 7; }');
    expect(t.run('greet devops team; echo "$? $count [$who]"').out).toBe('hello devops\n7 2 []\n');
    expect(t.run('greet').out).toBe('hello world\n');
    expect(t.run('type greet').out).toBe('greet is a function\n');
    expect(t.run('unset -f greet; greet').err).toBe('bash: greet: command not found\n');
  });

  it('expands "$@" to one word per argument and supports shift', () => {
    const t = makeShell();
    t.run('show() { for a in "$@"; do echo "<$a>"; done; }');
    expect(t.run('show one "two words" ""').out).toBe('<one>\n<two words>\n<>\n');
    expect(t.run('show').out).toBe('');
    t.run('second() { shift; echo "$1 ($#) $*"; }');
    expect(t.run('second a b c').out).toBe('b (2) b c\n');
  });

  it('accepts the function keyword, recursion and output redirection', () => {
    const t = makeShell();
    t.run('function fact { if (($1 <= 1)); then echo 1; else echo $(($1 * $(fact $(($1 - 1))))); fi; }');
    expect(t.run('fact 5').out).toBe('120\n');
    t.run('log() { echo "[log] $*"; }');
    expect(t.run('log saved > log.txt; cat log.txt').out).toBe('[log] saved\n');
    expect(t.run('log x | tr a-z A-Z').out).toBe('[LOG] X\n');
  });

  it('rejects return and local outside a function', () => {
    const t = makeShell();
    expect(t.run('return 1')).toMatchObject({ err: "bash: return: can only `return' from a function or sourced script\n", code: 1 });
    expect(t.run('local x=1')).toMatchObject({ err: 'bash: local: can only be used in a function\n', code: 1 });
  });
});

describe('scripts', () => {
  const script = ['#!/bin/bash', 'set -euo pipefail', 'name=${1:-nobody}', 'echo "deploying for $name ($# args, $0)"', 'cd /tmp', 'inner=1'].join('\n');

  it('runs with bash FILE, ./FILE and bash -c in a separate process', () => {
    const t = makeShell();
    t.run(`cat > deploy.sh <<'EOF'\n${script}\nEOF`);
    expect(t.run('bash deploy.sh alice x').out).toBe('deploying for alice (2 args, deploy.sh)\n');
    expect(t.run('./deploy.sh')).toMatchObject({ err: 'bash: ./deploy.sh: Permission denied\n', code: 126 });
    t.run('chmod +x deploy.sh');
    expect(t.run('./deploy.sh bob').out).toBe('deploying for bob (1 args, ./deploy.sh)\n');
    // The script's cd and variables stay in the script.
    expect(t.run('pwd; echo "[$inner]"').out).toBe('/home/student\n[]\n');
    expect(t.run('bash -c \'echo "$0 got $1"\' tool arg').out).toBe('tool got arg\n');
    expect(t.run('echo "echo piped" | bash').out).toBe('piped\n');
    expect(t.run('bash missing.sh')).toMatchObject({ err: 'bash: missing.sh: No such file or directory\n', code: 127 });
  });

  it('stops at the first failure under set -e, but not inside conditions', () => {
    const t = makeShell();
    t.run("cat > e.sh <<'EOF'\nset -e\nif false; then echo no; fi\nfalse || echo recovered\n! true\ngrep -q zzz /etc/hostname && echo found\necho before\nls /nope 2>/dev/null\necho after\nEOF");
    expect(t.run('bash e.sh; echo "code=$?"').out).toBe('recovered\nbefore\ncode=2\n');
    t.run("cat > p.sh <<'EOF'\nset -o pipefail\nfalse | true\necho \"pipe=$?\"\nexit 4\necho never\nEOF");
    expect(t.run('bash p.sh; echo "code=$?"').out).toBe('pipe=1\ncode=4\n');
  });

  it('traces with -x, checks syntax with -n and runs EXIT traps', () => {
    const t = makeShell();
    t.run("cat > t.sh <<'EOF'\ntrap 'echo cleanup' EXIT\necho work\nexit 3\nEOF");
    expect(t.run('bash t.sh; echo "code=$?"').out).toBe('work\ncleanup\ncode=3\n');
    expect(t.run('bash -x t.sh').err).toBe("+ trap 'echo cleanup' EXIT\n+ echo work\n+ exit 3\n+ echo cleanup\n");
    t.run("printf 'if true; then\\n' > bad.sh");
    expect(t.run('bash -n bad.sh')).toMatchObject({ err: 'bad.sh: syntax error: unexpected end of file\n', code: 2 });
    expect(t.run('bash -n t.sh')).toEqual({ out: '', err: '', code: 0 });
  });

  it('traces assignments, tests and arithmetic with -x, quoting like bash', () => {
    const t = makeShell();
    t.run(`cat > x.sh <<'EOF'\nn=2\nmsg="a b"\nempty=\nif [[ $msg == a* && -n $n && $msg != \"a b\"? ]]; then (( n > 1 )) && echo "$msg"; fi\nLANG=C printf '%s\\n' "it's"\nEOF`);
    expect(t.run('bash -x x.sh').err).toBe(
      "+ n=2\n+ msg='a b'\n+ empty=''\n+ [[ 'a b' == a* && -n 2 && 'a b' != a\\ b? ]]\n+ (( n > 1 ))\n+ echo 'a b'\n+ LANG=C printf '%s\\n' 'it'\\''s'\n",
    );
  });

  it('sources files into the current shell', () => {
    const t = makeShell();
    t.run("cat > env.sh <<'EOF'\nexport APP_ENV=prod\nhelper() { echo \"helper in $APP_ENV\"; }\nreturn 0\necho never\nEOF");
    expect(t.run('source env.sh && helper').out).toBe('helper in prod\n');
    expect(t.run('. env.sh; env | grep APP_ENV').out).toBe('APP_ENV=prod\n');
    expect(t.run('source nope.sh')).toMatchObject({ err: 'bash: nope.sh: No such file or directory\n', code: 1 });
  });

  it('refuses interpreters that are not simulated', () => {
    const t = makeShell();
    t.run("printf '#!/usr/bin/env python3\\nprint(1)\\n' > x.py; chmod +x x.py");
    expect(t.run('./x.py')).toMatchObject({ err: "opsipelago: ./x.py: the interpreter 'python3' is not simulated (only shell scripts run here)\n", code: 126 });
    expect(t.run('bash').err).toContain("an interactive 'bash' inside the terminal is not simulated");
  });
});

describe('parameter expansion and braces', () => {
  it('supports defaults, lengths, trimming, replacement, case and substrings', () => {
    const t = makeShell();
    t.run('f=/var/log/nginx/access.log.gz; unset missing; empty=""');
    const e = (expr: string) => t.run(`echo "${expr}"`).out.trimEnd();
    expect(e('${f##*/}')).toBe('access.log.gz');
    expect(e('${f%/*}')).toBe('/var/log/nginx');
    expect(e('${f%.*}')).toBe('/var/log/nginx/access.log');
    expect(e('${f%%.*}')).toBe('/var/log/nginx/access');
    expect(e('${f#*/}')).toBe('var/log/nginx/access.log.gz');
    expect(e('${#f}')).toBe('28');
    expect(e('${f/log/LOG}')).toBe('/var/LOG/nginx/access.log.gz');
    expect(e('${f//log/LOG}')).toBe('/var/LOG/nginx/access.LOG.gz');
    expect(e('${f:5:3}')).toBe('log');
    expect(e('${f: -2}')).toBe('gz');
    expect(e('${missing:-fallback} ${empty:-fallback} ${empty-kept}')).toBe('fallback fallback');
    expect(e('${f:+yes}${missing:+no}')).toBe('yes');
    expect(e('${missing:=assigned} $missing')).toBe('assigned assigned');
    expect(e('${f^^}')).toBe(f.toUpperCase());
    expect(t.run('echo ${nope:?must be set}; echo next')).toEqual({ out: '', err: 'bash: nope: must be set\n', code: 1 });
  });

  it('expands braces before everything else', () => {
    const t = makeShell();
    expect(t.run('echo {a,b}-{1,2} file.{txt,md} {3..1} {a..c} {01..10..5}').out).toBe('a-1 a-2 b-1 b-2 file.txt file.md 3 2 1 a b c 01 06\n');
    expect(t.run('echo "{a,b}" {single} ${HOME} {}').out).toBe('{a,b} {single} /home/student {}\n');
    expect(t.run('mkdir -p app/{src,test}/unit && ls app').out).toBe('src  test\n');
  });
});

const f = '/var/log/nginx/access.log.gz';

describe('pipelines run in subshells', () => {
  it('loses variables set inside a piped loop, like bash', () => {
    const t = makeShell();
    t.run('printf "a\\nb\\n" > list.txt');
    expect(t.run('n=0; cat list.txt | while read x; do n=$((n + 1)); done; echo $n').out).toBe('0\n');
    expect(t.run('n=0; while read x; do n=$((n + 1)); done < list.txt; echo $n').out).toBe('2\n');
    expect(t.run('echo hi | read v; echo "[$v]"').out).toBe('[]\n');
    expect(t.run('cd /tmp | true; pwd').out).toBe('/home/student\n');
    // Files and exit statuses still flow.
    expect(t.run('echo data | tee out.txt | wc -l').out).toBe('1\n');
    expect(t.read('/home/student/out.txt')).toBe('data\n');
    expect(t.run('true | false; echo $?').out).toBe('1\n');
    expect(t.run('echo x | exit 3; echo after $?').out).toBe('after 3\n');
  });
});

describe('commands and quotes inside ${...}', () => {
  it('expands the operand only when it is needed', () => {
    const t = makeShell();
    expect(t.run('echo "${X:-$(echo hi)}" ${X:-$(echo a b)} ${X:-`echo t`} ${X:-$((1+2))}').out).toBe('hi a b t 3\n');
    expect(t.run('X=set; echo "${X:-$(touch /tmp/ran)}"; ls /tmp/ran 2> /dev/null; unset X').out).toBe('set\n');
    expect(t.run('p=${X:-$(echo "q }")}; echo "$p"').out).toBe('q }\n');
    expect(t.run('cat <<E\n${X:-$(echo here)}\nE').out).toBe('here\n');
  });
  it('removes the double quotes of an operand', () => {
    const t = makeShell();
    expect(t.run('f=a.txt; s=.txt; echo ${f%"$s"} "${f%"$s"}" "${X:-"q r"}" "${f/"a"/b}"').out).toBe('a a q r b.txt\n');
  });
});
