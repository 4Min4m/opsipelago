import { describe, expect, it } from 'vitest';
import '../../game/packs/ml';
import { buildInitialState } from '../../game/initialState';
import { makeShell } from '../testing';

const site = (location: string, zone = 'limit_req_zone $http_x_team zone=teams:1m rate=12r/m;') => `${zone}
server {
    listen 8080;
    location / {
        ${location}
    }
    location @slow {
        default_type application/json;
        add_header Retry-After 5 always;
        return 429 '{"error":"slow down"}';
    }
}
`;
const LIMIT = 'limit_req zone=teams burst=2 nodelay; limit_req_status 429; error_page 429 @slow; proxy_pass http://localhost:8000;';

function world(conf: string) {
  const t = makeShell(buildInitialState({ files: { '/etc/nginx/conf.d/gw.conf': conf, '/home/student/site/index.html': 'hello\n' } } as never));
  t.setup('sudo apt-get update -qq > /dev/null 2>&1; docker run -d -p 8000:80 -v /home/student/site:/usr/share/nginx/html nginx:1.27 > /dev/null 2>&1; sudo apt-get install -y -qq nginx > /dev/null 2>&1; true');
  return t;
}
const CODE = "-o /dev/null -w '%{http_code}\\n'";

describe('nginx limit_req', () => {
  it('refuses what is over the burst, counts each key apart, and lets time pass', () => {
    const t = world(site(LIMIT));
    const get = (team: string) => t.run(`curl -s ${CODE} -H 'X-Team: ${team}' localhost:8080/`).out.trim();
    // One every 5 s and two at once more; each command takes a second.
    expect(['a', 'a', 'a', 'a', 'a'].map(get)).toEqual(['200', '200', '200', '429', '429']);
    expect(get('b')).toBe('200');
    // Without the header the key is empty: no limit.
    expect(Array.from({ length: 6 }, () => t.run(`curl -s ${CODE} localhost:8080/`).out.trim())).toEqual(Array(6).fill('200'));
    t.run('sleep 15');
    expect(get('a')).toBe('200');
    expect(t.run('sudo cat /var/log/nginx/access.log').out.match(/" 429 /g)).toHaveLength(2);
    expect(t.run('sudo cat /var/log/nginx/access.log').out).toMatch(/^127\.0\.0\.1 - - \[\d\d\/\w{3}\/\d{4}:[\d:]+ \+0000\] "GET \/ HTTP\/1\.1" 200 6 "-" "curl\/8\.5\.0"\n/);
    expect(t.run('sudo cat /var/log/nginx/error.log').out).toMatch(/\[error\] .* limiting requests, excess: 2\.\d{3} by zone "teams", client: 127\.0\.0\.1/);
  });
  it('answers with the named location, and curl --retry waits as long as it says', () => {
    const t = world(site(LIMIT));
    t.run("for i in 1 2 3; do curl -s -H 'X-Team: a' localhost:8080/ > /dev/null; done");
    const r = t.run("curl -s -i -H 'X-Team: a' localhost:8080/").out;
    expect(r).toContain('HTTP/1.1 429 Too Many Requests');
    expect(r).toContain('Retry-After: 5');
    expect(r).toContain('{"error":"slow down"}');
    const before = t.state.clock;
    const again = t.run("curl -f --retry 3 -o out.txt -H 'X-Team: a' localhost:8080/");
    expect(again.err).toBe('Warning: Problem : HTTP error. Will retry in 5 seconds. 3 retries left.\n');
    expect(again.code).toBe(0);
    expect(t.state.clock - before).toBeGreaterThanOrEqual(6000);
    expect(t.run('cat out.txt').out).toBe('hello\n');
  });
  it('without nodelay queues the burst, and uses 503 by default', () => {
    const t = world(site('limit_req zone=teams burst=1; proxy_pass http://localhost:8000;'));
    const run = () => t.run(`curl -s -o /dev/null -w '%{http_code} %{time_total}' -H 'X-Team: a' localhost:8080/`).out;
    expect(run()).toMatch(/^200 0\.0/);
    expect(run()).toMatch(/^200 4\.0/);
    t.run("curl -s -H 'X-Team: a' localhost:8080/ > /dev/null");
    expect(t.run("for i in 1 2 3; do curl -s -m 1 -o /dev/null -w '%{http_code} ' -H 'X-Team: a' localhost:8080/; done").out).toContain('503');
  });
  it('checks the directives as nginx -t does', () => {
    const test = (location: string, zone?: string) => {
      const t = world(site(LIMIT));
      t.setup(`cat > /tmp/gw.conf <<'EOF'\n${site(location, zone)}EOF`);
      t.run('sudo cp /tmp/gw.conf /etc/nginx/conf.d/gw.conf');
      return t.run('sudo nginx -t').err;
    };
    expect(test('limit_req zone=gone; return 200 ok;')).toContain('[emerg] zero size shared memory zone "gone"');
    expect(test('return 200 ok;', 'limit_req_zone $host zone=a:1m rate=fast;')).toContain('[emerg] invalid rate "rate=fast"');
    expect(test('limit_req zone=teams burst=0; return 200 ok;')).toContain('invalid burst value "burst=0"');
    expect(test('limit_req_status 200; return 200 ok;')).toContain('value must be between 400 and 599');
    expect(test('return 200 ok;', 'limit_req_zone $request_time zone=a:1m rate=1r/s;')).toContain('opsipelago:');
  });
});

describe('curl --retry', () => {
  it('doubles its pause, gives up, and leaves other errors alone', () => {
    const t = world(site("return 503 busy; # ", ''));
    const before = t.state.clock;
    const r = t.run('curl -sS -f --retry 3 localhost:8080/');
    expect(r.code).toBe(22);
    expect(t.state.clock - before).toBeGreaterThanOrEqual(7000);
    const loud = t.run('curl -o /dev/null --retry 2 localhost:8080/').err;
    expect(loud).toContain('Will retry in 1 seconds. 2 retries left.');
    expect(loud).toContain('Will retry in 2 seconds. 1 retries left.');
    expect(t.run('curl -f --retry 3 localhost:9999/').err).not.toContain('retry');
    expect(t.run('curl -f --retry 2 --retry-connrefused localhost:9999/').err).toContain('Problem : connection refused.');
    t.run('curl -s -D headers.txt -o /dev/null localhost:8080/');
    expect(t.run('head -n 1 headers.txt').out).toBe('HTTP/1.1 503 Service Temporarily Unavailable\n');
    expect(t.run('curl --retry x localhost').code).toBe(2);
  });
});

describe('nginx proxy_set_header', () => {
  const world2 = (server: string, location: string) => {
    const t = makeShell(buildInitialState({ files: { '/srv/models/m/config.json': '{"architectures": ["X"], "max_position_embeddings": 512}', '/srv/models/m/replies.yaml': 'replies:\n  - ask: []\n    say: [{text: hi}]\n', '/etc/nginx/conf.d/gw.conf': `server {\n  listen 8080;\n  ${server}\n  location / { ${location} proxy_pass http://127.0.0.1:8000; }\n}\n` } } as never));
    t.setup('docker run -d --name llm -p 8000:8000 -v /srv/models/m:/m vllm/vllm-openai-cpu:v0.35.0-x86_64 /m --api-key secret > /dev/null 2>&1; sudo apt-get update -qq > /dev/null 2>&1; sudo apt-get install -y -qq nginx > /dev/null 2>&1; true');
    return t;
  };
  const code = (t: ReturnType<typeof makeShell>, more = '') => t.run(`curl -s ${CODE} ${more} localhost:8080/v1/models`).out.trim();

  it('adds a header for the upstream, and an empty value removes one', () => {
    expect(code(world2('', ''))).toBe('401');
    expect(code(world2('', 'proxy_set_header Authorization "Bearer secret";'))).toBe('200');
    expect(code(world2('proxy_set_header Authorization "Bearer secret";', ''))).toBe('200');
    expect(code(world2('', 'proxy_set_header Authorization "";'), "-H 'Authorization: Bearer secret'")).toBe('401');
    expect(code(world2('', 'proxy_set_header Authorization "Bearer $http_x_key";'), "-H 'X-Key: secret'")).toBe('200');
  });

  it("a location with a header of its own takes none from the server block", () => {
    expect(code(world2('proxy_set_header Authorization "Bearer secret";', 'proxy_set_header X-Real-IP $remote_addr;'))).toBe('401');
  });

  it('refuses unknown variables', () => {
    const t = world2('', '');
    t.setup("sudo sed -i 's/location/proxy_set_header X-A $nope; location/' /etc/nginx/conf.d/gw.conf");
    expect(t.run('sudo nginx -t').err).toContain('unknown "nope" variable in /etc/nginx/conf.d/gw.conf:4');
  });
});
