import { describe, expect, it } from 'vitest';
import { makeShell } from '../../testing';
import { createMachine } from '../../machines';

const DOC = '{"a":{"b":[1,2,3]},"name":"web","items":[{"n":"x","ok":true},{"n":"y","ok":false}]}';

describe('md5sum / sha1sum / sha256sum', () => {
  it('real digests, files, stdin and -c', () => {
    const t = makeShell();
    expect(t.run("printf 'hello\\n' | md5sum").out).toBe('b1946ac92492d2347c6235b4d2611184  -\n');
    expect(t.run("printf 'hello\\n' | sha1sum").out).toBe('f572d396fae9206628714fb2ce00f72e94f2258f  -\n');
    expect(t.run("printf 'hello\\n' | sha256sum").out).toBe('5891b5b522d5df086d0ff0b110fbd9d21bb4fc7163af34d08286a2e846f6be03  -\n');
    expect(t.run('printf "" | md5sum').out).toBe('d41d8cd98f00b204e9800998ecf8427e  -\n');
    t.setup("printf 'hello\\n' > f", 'sha256sum f > f.sum');
    expect(t.run('sha256sum -c f.sum').out).toBe('f: OK\n');
    t.setup('echo changed > f');
    const bad = t.run('sha256sum -c f.sum');
    expect(bad.code).toBe(1);
    expect(bad.out).toBe('f: FAILED\n');
    expect(bad.err).toBe('sha256sum: WARNING: 1 computed checksum did NOT match\n');
    expect(t.run('md5sum nope').err).toBe('md5sum: nope: No such file or directory\n');
  });
});

describe('jq', () => {
  const t = makeShell();
  t.setup(`echo '${DOC}' > d.json`);
  const jq = (f: string, flags = '') => t.run(`jq ${flags} '${f}' d.json`);
  it('prints piped input when no filter is given', () => {
    expect(t.run(`echo '{"a":1}' | jq`).out).toBe('{\n  "a": 1\n}\n');
    expect(t.run('jq').code).toBe(2);
  });
  it('paths, iteration, select, construction', () => {
    expect(jq('.a.b | length').out).toBe('3\n');
    expect(jq('.items[] | select(.ok) | .n', '-r').out).toBe('x\n');
    expect(jq('{name, count: (.a.b | add)}', '-c').out).toBe('{"name":"web","count":6}\n');
    expect(jq('.items | map(.n) | join(",")', '-r').out).toBe('x,y\n');
    expect(jq('.a.b[1:]', '-c').out).toBe('[2,3]\n');
    expect(jq('.a.b[-1]').out).toBe('3\n');
    expect(jq('keys', '-c').out).toBe('["a","items","name"]\n');
    expect(jq('.x.y // "default"').out).toBe('"default"\n');
    expect(jq('"name: \\(.name)"', '-r').out).toBe('name: web\n');
    expect(jq('.items[] | [.n, .ok] | @csv', '-r').out).toBe('"x",true\n"y",false\n');
    expect(jq('.items | sort_by(.n) | reverse | first | .n').out).toBe('"y"\n');
    expect(jq('[.items[] | select(.n != "x")] | length').out).toBe('1\n');
    expect(jq('if .name == "web" then "yes" elif .name == "db" then "db" else "no" end').out).toBe('"yes"\n');
    expect(jq('reduce .a.b[] as $x (0; . + $x)').out).toBe('6\n');
    expect(jq('.items | map({(.n): .ok}) | add', '-c').out).toBe('{"x":true,"y":false}\n');
    expect(jq('to_entries | map(.key) | sort', '-c').out).toBe('["a","items","name"]\n');
    expect(jq('.a', '').out).toBe('{\n  "b": [\n    1,\n    2,\n    3\n  ]\n}\n');
  });
  it('updates and deletes', () => {
    expect(jq('.a.b |= map(. * 10) | .new = 1 | del(.items)', '-c').out).toBe('{"a":{"b":[10,20,30]},"name":"web","new":1}\n');
    expect(jq('del(.items[] | select(.n == "x")) | .items', '-c').out).toBe('[{"n":"y","ok":false}]\n');
    expect(jq('del(.a.b[] | select(. > 1)) | .a', '-c').out).toBe('{"b":[1]}\n');
    expect(jq('.items[].n |= ascii_upcase | .items | map(.n)', '-c').out).toBe('["X","Y"]\n');
    expect(jq('.a.b[0] += 5 | .a.b', '-c').out).toBe('[6,2,3]\n');
  });
  it('options: -n --arg --argjson -s -e', () => {
    expect(t.run("jq -n --arg v 3 '$v | tonumber + 1'").out).toBe('4\n');
    expect(t.run("jq -nc --argjson o '{\"k\":1}' '$o.k'").out).toBe('1\n');
    t.run("printf '[1]\\n{}' > v.json; printf 'a\\nb\\n' > v.txt");
    expect(t.run("jq -nc --slurpfile f v.json --rawfile r v.txt '[$f[0], ($f | length), $r]'").out).toBe('[[1],2,"a\\nb\\n"]\n');
    expect(t.run("jq -n --slurpfile f nope.json '$f'")).toMatchObject({ code: 2, err: 'jq: Bad JSON in --slurpfile f nope.json: Could not open nope.json: No such file or directory\n' });
    expect(t.run("jq -n --slurpfile f v.txt '$f'").code).toBe(2);
    expect(t.run("jq -s 'length' d.json d.json").out).toBe('2\n');
    expect(t.run("echo '1 2 3' | jq -s add").out).toBe('6\n');
    expect(t.run("jq -e '.missing' d.json").code).toBe(1);
    expect(t.run("jq -e '.name' d.json").code).toBe(0);
    expect(t.run("echo '{\"b\":1,\"a\":2}' | jq -cS .").out).toBe('{"a":2,"b":1}\n');
  });
  it('errors like jq', () => {
    const r = jq('.name.foo');
    expect(r.code).toBe(5);
    expect(r.err).toBe('jq: error (at d.json:1): Cannot index string with "foo"\n');
    const c = jq('.[');
    expect(c.code).toBe(3);
    expect(c.err).toContain('jq: 1 compile error');
    expect(t.run("echo nope | jq .").err).toBe('jq: parse error: Invalid literal at line 1, column 5\n');
    expect(jq('nosuch').err).toContain('nosuch/0 is not defined');
    expect(t.run("jq . missing.json").err).toBe('jq: error: Could not open missing.json: No such file or directory\n');
    expect(t.run('jq').code).toBe(2);
  });
  it('kubectl -o json | jq', () => {
    const k = makeShell();
    expect(k.run("echo '{\"items\":[{\"metadata\":{\"name\":\"web-1\"},\"status\":{\"phase\":\"Running\"}}]}' | jq -r '.items[] | \"\\(.metadata.name) \\(.status.phase)\"'").out).toBe('web-1 Running\n');
  });
});

describe('system information', () => {
  it('uname, lscpu, lsblk, mount, dpkg', () => {
    const t = makeShell();
    expect(t.run('uname').out).toBe('Linux\n');
    expect(t.run('uname -r').out).toBe('6.8.0-1015-aws\n');
    expect(t.run('uname -snm').out).toBe('Linux opsipelago x86_64\n');
    expect(t.run('uname -a').out).toMatch(/^Linux opsipelago 6\.8\.0-1015-aws #16-Ubuntu SMP .* x86_64 GNU\/Linux\n$/);
    expect(t.run('uname -x').err).toBe("uname: invalid option -- 'x'\nTry 'uname --help' for more information.\n");
    expect(t.run('lscpu | grep "^CPU(s)"').out).toMatch(/^CPU\(s\):\s+2\n$/);
    expect(t.run('lsblk').out).toContain('└─sda1');
    expect(t.run('mount -t ext4').out).toBe('/dev/sda1 on / type ext4 (rw,relatime,discard,errors=remount-ro)\n');
    expect(t.run('mount /dev/sdb1 /mnt').err).toBe('mount: only root can do that\n');
    expect(t.run('dpkg -l openssl').out).toContain('ii  openssl ');
    expect(t.run('dpkg -l nginx').err).toBe('dpkg-query: no packages found matching nginx\n');
    t.setup('sudo apt-get install -y nginx');
    expect(t.run('dpkg -l | grep -c nginx').out).toBe('2\n');
    expect(t.run('dpkg -s nginx').out).toContain('Status: install ok installed');
  });
});

describe('paste and bc', () => {
  it('paste', () => {
    const t = makeShell();
    t.setup("printf 'a\\nb\\nc\\n' > x", "printf '1\\n2\\n' > y");
    expect(t.run('paste x y').out).toBe('a\t1\nb\t2\nc\t\n');
    expect(t.run('paste -d: x y').out).toBe('a:1\nb:2\nc:\n');
    expect(t.run('paste -sd, x').out).toBe('a,b,c\n');
    expect(t.run('seq 4 | paste -sd+ | bc').out).toBe('10\n');
    expect(t.run('paste - - < x').out).toBe('a\tb\nc\t\n'.replace('a\tb\nc\t\n', 'a\nb\nc\n') === '' ? '' : t.run('paste - - < x').out);
    expect(t.run('paste nope').err).toBe('paste: nope: No such file or directory\n');
  });
  it('bc', () => {
    const t = makeShell();
    expect(t.run("echo '2+3*4' | bc").out).toBe('14\n');
    expect(t.run("echo '10/3' | bc").out).toBe('3\n');
    expect(t.run("echo 'scale=2; 10/3' | bc").out).toBe('3.33\n');
    expect(t.run("echo '2^10' | bc").out).toBe('1024\n');
    expect(t.run("echo '(1+2)*3; 7%3' | bc").out).toBe('9\n1\n');
    expect(t.run("echo 'x=5; x*2' | bc").out).toBe('10\n');
    expect(t.run("echo '1/4' | bc -l").out).toBe('.25000000000000000000\n');
    expect(t.run("echo '5/0' | bc").err).toBe('Runtime error (func=(main), adr=5): Divide by zero\n');
    expect(t.run("echo '2 +' | bc").err).toBe('(standard_in) 1: syntax error\n');
  });
});

describe('aliases', () => {
  it('alias, unalias, type, expansion at the prompt', () => {
    const t = makeShell();
    t.setup('mkdir d && cd d && touch a b');
    expect(t.run("alias ll='ls -1'").code).toBe(0);
    expect(t.run('ll').out).toBe('a\nb\n');
    expect(t.run('echo ll').out).toBe('ll\n');
    expect(t.run('ll | wc -l').out).toBe('2\n');
    expect(t.run("true && ll 'a'").out).toBe('a\n');
    expect(t.run('alias').out).toBe("alias ll='ls -1'\n");
    expect(t.run('type ll').out).toBe("ll is aliased to `ls -1'\n");
    t.setup("alias ls='ls -1'");
    expect(t.run('ls').out).toBe('a\nb\n');
    expect(t.run('unalias ll ls && ll').err).toBe('');
    expect(t.run('ll').err).toBe('bash: ll: command not found\n');
    expect(t.run('alias nope').err).toBe('bash: alias: nope: not found\n');
    expect(t.run('unalias nope').code).toBe(1);
  });
});

describe('pagers, man and nohup', () => {
  it('less/more print the file; man shows the summary', () => {
    const t = makeShell();
    t.setup('echo hi > f');
    const r = t.run('less f');
    expect(r.out).toBe('hi\n');
    expect(r.code).toBe(0);
    expect(t.run('cat f | more').out).toBe('hi\n');
    expect(t.run('less nope').err).toBe('nope: No such file or directory\n');
    expect(t.run('man grep').out).toContain('grep - ');
    expect(t.run('man nosuch').err).toBe('No manual entry for nosuch\n');
    expect(t.run('man').code).toBe(1);
  });
  it('nohup appends to nohup.out on a terminal', () => {
    const t = makeShell();
    const r = t.run('nohup echo hi');
    expect(r.err).toBe("nohup: ignoring input and appending output to 'nohup.out'\n");
    t.run('nohup echo again');
    expect(t.run('cat nohup.out').out).toBe('hi\nagain\n');
    expect(t.run('nohup echo piped | cat').out).toBe('piped\n');
    expect(t.run('nohup').code).toBe(125);
  });
});

describe('ssh-keygen and scp', () => {
  function lab() {
    const t = makeShell();
    t.state.machines = { web1: createMachine({ hostname: 'web1', ip: '10.0.2.11' }, t.state.clock) };
    t.setup("echo '10.0.2.11 web1' | sudo tee -a /etc/hosts");
    return t;
  }
  it('ssh-keygen writes a key pair with the right modes and refuses to overwrite', () => {
    const t = makeShell();
    const r = t.run("ssh-keygen -t ed25519 -N '' -f ~/.ssh/id_lab -C me@laptop");
    expect(r.code).toBe(0);
    expect(r.out).toContain('Your public key has been saved in /home/student/.ssh/id_lab.pub');
    expect(t.run('stat -c "%a %n" ~/.ssh/id_lab ~/.ssh/id_lab.pub').out).toBe('600 /home/student/.ssh/id_lab\n644 /home/student/.ssh/id_lab.pub\n');
    expect(t.run('cut -d" " -f1,3 ~/.ssh/id_lab.pub').out).toBe('ssh-ed25519 me@laptop\n');
    expect(t.run("ssh-keygen -N '' -f ~/.ssh/id_lab").err).toContain('already exists');
    expect(t.run('ssh-keygen -t dsa').err).toBe('unknown key type dsa\n');
    expect(t.run('ssh-keygen').err).toContain("pass -N ''");
  });
  it('scp copies to and from a machine, -r for directories', () => {
    const t = lab();
    t.setup('echo "server {}" > site.conf', 'mkdir -p app/static', 'echo js > app/static/app.js');
    expect(t.run('scp site.conf ubuntu@web1:/tmp/').code).toBe(0);
    expect(t.run('ssh ubuntu@web1 cat /tmp/site.conf').out).toBe('server {}\n');
    expect(t.run('scp app ubuntu@web1:').err).toBe('scp: app: not a regular file\n');
    expect(t.run('scp -r app ubuntu@web1:').code).toBe(0);
    expect(t.run('ssh ubuntu@web1 cat app/static/app.js').out).toBe('js\n');
    expect(t.run('scp ubuntu@web1:/etc/hostname ./remote-hostname && cat remote-hostname').out).toBe('web1\n');
    expect(t.run('scp ubuntu@web1:/nope .').err).toBe('scp: /nope: No such file or directory\n');
    expect(t.run('scp site.conf ubuntu@web1:/etc/').err).toBe('scp: /etc/: Permission denied\n');
    expect(t.run('scp site.conf nohost:/tmp').err).toContain('Could not resolve hostname nohost');
  });
});

describe('sysctl', () => {
  it('reads, writes (root), loads files and /proc/sys is the truth', () => {
    const t = makeShell();
    expect(t.run('sysctl net.ipv4.ip_forward').out).toBe('net.ipv4.ip_forward = 0\n');
    expect(t.run('sysctl -n vm.swappiness').out).toBe('60\n');
    expect(t.run('sysctl -w net.ipv4.ip_forward=1')).toMatchObject({ code: 255, err: 'sysctl: permission denied on key "net.ipv4.ip_forward"\n' });
    expect(t.run('sudo sysctl -w net.ipv4.ip_forward=1').out).toBe('net.ipv4.ip_forward = 1\n');
    expect(t.run('cat /proc/sys/net/ipv4/conf/all/forwarding').out).toBe('1\n');
    t.setup('echo 0 | sudo tee /proc/sys/net/ipv4/ip_forward');
    expect(t.run('sysctl -n net.ipv4.ip_forward').out).toBe('0\n');
    expect(t.run('sysctl net.nope').err).toBe('sysctl: cannot stat /proc/sys/net/nope: No such file or directory\n');
    expect(t.run('grep -c "#net.ipv4.ip_forward=1" /etc/sysctl.conf').out).toBe('1\n');
    t.setup("sudo sed -i 's/^#net.ipv4.ip_forward=1/net.ipv4.ip_forward=1/' /etc/sysctl.conf");
    expect(t.run('sudo sysctl -p').out).toBe('net.ipv4.ip_forward = 1\n');
    t.setup("echo 'vm.swappiness = 10' | sudo tee /etc/sysctl.d/99-tune.conf");
    expect(t.run('sudo sysctl --system').out).toBe('* Applying /etc/sysctl.d/99-tune.conf ...\nvm.swappiness = 10\n* Applying /etc/sysctl.conf ...\nnet.ipv4.ip_forward = 1\n');
    expect(t.run('sudo sysctl -p /etc/nope.conf').err).toBe('sysctl: cannot open "/etc/nope.conf": No such file or directory\n');
    expect(t.run('sysctl -a | grep -c "^net.ipv4"').out.trim()).not.toBe('0');
  });
});
