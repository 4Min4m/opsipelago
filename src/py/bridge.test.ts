import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { beforeAll, describe, expect, it } from 'vitest';
import '../game/packs/ml';
import '../game/packs/platform';
import { NotebookSession } from '../game/notebook';
import type { Mission } from '../game/types';
import { PyNamespace, python, setPyodideLoader, type Pyodide } from './runtime';

const dir = resolve('public/pyodide');
const available = existsSync(resolve(dir, 'pyodide.asm.wasm'));
if (!available && process.env.REQUIRE_PYODIDE) throw new Error('public/pyodide is missing: run `node scripts/fetch-pyodide.mjs` first');
const LIMIT = 60_000;

const M = '/srv/models';
const mission = (over: Partial<Mission> = {}): Mission => ({
  id: 'bridge-test',
  title: 'Bridge',
  type: 'guided',
  prompt: '',
  hints: [],
  notebook: { packages: ['requests'] },
  initialState: {
    machines: [{ hostname: 'db1', ip: '10.0.2.21', packages: ['postgresql', 'postgresql-16-pgvector'] }],
    postgres: [
      { host: 'db1', sql: "CREATE ROLE app LOGIN PASSWORD 'app-pw';\nCREATE DATABASE shop OWNER app;" },
      { host: 'db1', db: 'shop', sql: "CREATE EXTENSION vector; CREATE TABLE tickets (id serial PRIMARY KEY, body text NOT NULL, price numeric(6,2), opened timestamptz, embedding vector(64)); ALTER TABLE tickets OWNER TO app; ALTER SEQUENCE tickets_id_seq OWNER TO app; INSERT INTO tickets (body, price) VALUES ('The lid is cracked', 12.5), ('It''s late', NULL);" },
    ],
    files: {
      [`${M}/chat/config.json`]: '{"max_position_embeddings": 4096}\n',
      [`${M}/chat/replies.yaml`]: 'replies:\n  - ask: [lid]\n    say:\n      - { text: "damaged", p: 1, data: { reason: damaged } }\n  - ask: [long story]\n    say:\n      - { text: "' + 'Once there was a kettle that never boiled. '.repeat(20) + '", p: 1 }\n',
      [`${M}/embed/config.json`]: '{"max_position_embeddings": 512, "hidden_size": 64}\n',
      [`${M}/embed/words.yaml`]: 'same:\n  - [refund, money back, reimburse]\n  - [parcel, package, delivery]\n',
    },
    setup: [
      'ssh ubuntu@db1 "echo \\"listen_addresses = \'*\'\\" | sudo tee -a /etc/postgresql/16/main/postgresql.conf > /dev/null; echo \\"host shop app 10.0.0.0/8 scram-sha-256\\" | sudo tee -a /etc/postgresql/16/main/pg_hba.conf > /dev/null; sudo systemctl restart postgresql"',
      ...['chat 8000', 'embed 8001'].map((x) => x.split(' ')).map(([n, p]) => `docker run -d --name ${n} -p ${p}:8000 -v ${M}/${n}:/models/${n} vllm/vllm-openai-cpu:v0.35.0-x86_64 /models/${n} --served-model-name ${n} > /dev/null 2>&1`),
    ],
  },
  validator: { checks: [{ type: 'pyCheck', expr: 'done' }, { type: 'pgQuery', host: 'db1', db: 'shop', sql: 'SELECT count(*) FROM tickets', expect: '3' }] },
  xp: 10,
  par: 3,
  solution: [],
  explain: '',
  ...over,
});
const DSN = "host=db1 dbname=shop user=app password=app-pw";

describe.skipIf(!available)('a notebook with a machine behind it', () => {
  let s: NotebookSession;
  const run = async (code: string) => (await s.run(code)).result;
  const value = async (code: string) => {
    const r = await run(code);
    expect(r.error, code).toBeUndefined();
    return r.value;
  };
  beforeAll(async () => {
    setPyodideLoader(async () => {
      const { loadPyodide } = (await import('pyodide')) as unknown as { loadPyodide(o: { indexURL: string }): Promise<Pyodide> };
      return loadPyodide({ indexURL: dir + '/' });
    });
    s = await NotebookSession.create(mission());
    await run('import requests, psycopg, time, json\nfrom psycopg.rows import dict_row');
  }, 120_000);

  it('requests reaches the simulated servers', async () => {
    expect(await value("r = requests.post('http://localhost:8000/v1/chat/completions', json={'model': 'chat', 'messages': [{'role': 'user', 'content': 'The lid is broken'}]}, timeout=30)\nr.status_code, r.ok, r.reason, r.json()['choices'][0]['message']['content']")).toBe("(200, True, 'OK', 'damaged')");
    expect(await value("r = requests.post('http://localhost:8000/v1/chat/completions', json={'model': 'gpt', 'messages': [{'role': 'user', 'content': 'x'}]})\nr.status_code, r.json()['error']['message']")).toContain("(404, 'The model `gpt` does not exist.')");
    expect((await run('r.raise_for_status()')).error).toContain('requests.exceptions.HTTPError: 404 Client Error: Not Found for url: http://localhost:8000/v1/chat/completions');
    expect(await value("import urllib.request\njson.load(urllib.request.urlopen('http://localhost:8000/v1/models'))['data'][0]['id']")).toBe("'chat'");
  }, LIMIT);

  it('fails with the exceptions and texts of requests', async () => {
    expect((await run("requests.get('http://localhost:9999/x')")).error).toMatch(/requests\.exceptions\.ConnectionError: HTTPConnectionPool\(host='localhost', port=9999\): Max retries exceeded with url: \/x \(Caused by NewConnectionError\('<urllib3\.connection\.HTTPConnection object at 0x[0-9a-f]+>: Failed to establish a new connection: \[Errno 111\] Connection refused'\)\)/);
    expect((await run("requests.get('http://nowhere.example/')")).error).toContain("Failed to resolve 'nowhere.example' ([Errno -2] Name or service not known)");
    expect((await run("requests.post('http://localhost:8000/v1/chat/completions', json={'model': 'chat', 'messages': [{'role': 'user', 'content': 'lid ' * 900}]}, timeout=1)")).error).toContain("requests.exceptions.ReadTimeout: HTTPConnectionPool(host='localhost', port=8000): Read timed out. (read timeout=1)");
    expect((await run("requests.get('https://nowhere.example/')")).error).toContain("requests.exceptions.ConnectionError: HTTPSConnectionPool(host='nowhere.example', port=443)");
  }, LIMIT);

  it('lives in simulated time', async () => {
    expect(await value('t = time.time(); time.sleep(90); round(time.time() - t)')).toBe('90');
    expect(Number(await value("t = time.perf_counter(); requests.post('http://localhost:8000/v1/chat/completions', json={'model': 'chat', 'messages': [{'role': 'user', 'content': 'lid ' * 400}]}); time.perf_counter() - t"))).toBeGreaterThan(0.5);
  }, LIMIT);

  it('psycopg connects by the rules of the server, with its messages', async () => {
    expect(await value(`conn = psycopg.connect("${DSN}")\nconn.info.user, conn.closed`)).toBe("('app', False)");
    expect((await run(`psycopg.connect("${DSN}".replace("app-pw", "nope"))`)).error).toContain('psycopg.OperationalError: connection failed: connection to server at "db1" (10.0.2.21), port 5432 failed: FATAL:  password authentication failed for user "app"');
    expect((await run('psycopg.connect("host=db9 user=app")')).error).toContain('could not translate host name "db9" to address: Name or service not known');
    expect(await value("psycopg.connect('postgresql://app:app-pw@db1:5432/shop').execute('SELECT 1').fetchone()")).toBe('(1,)');
  }, LIMIT);

  it('binds parameters, converts values and keeps transactions', async () => {
    expect(await value('cur = conn.cursor()\ncur.execute("SELECT id, body, price FROM tickets ORDER BY id")\ncur.fetchall()')).toBe('[(1, \'The lid is cracked\', Decimal(\'12.50\')), (2, "It\'s late", None)]');
    expect(await value(`conn.cursor(row_factory=dict_row).execute("SELECT id FROM tickets WHERE body = %s", ("It's late",)).fetchone()`)).toBe("{'id': 2}");
    expect((await run('conn.execute("SELECT * FROM tickts")')).error).toContain('psycopg.errors.UndefinedTable: relation "tickts" does not exist');
    expect((await run('conn.execute("SELECT 1")')).error).toContain('psycopg.errors.InFailedSqlTransaction: current transaction is aborted, commands ignored until end of transaction block');
    await run('conn.rollback()');
    expect((await run('conn.execute("SELECT %s, %s", (1,))')).error).toContain('psycopg.ProgrammingError: the query has 2 placeholders but 1 parameters were passed');
    expect((await run('conn.execute("SELECT %s", ({"a": 1},))')).error).toContain("cannot adapt type 'dict' using placeholder '%s' (format: AUTO)");
    expect(await value('cur = conn.execute("INSERT INTO tickets (body) VALUES (%s) RETURNING id", ("temporary",))\ncur.fetchone(), cur.rowcount')).toBe('((3,), 1)');
    await run('conn.rollback()');
    // Not committed: another connection does not see it, and closing takes it back.
    await run('conn.execute("INSERT INTO tickets (body) VALUES (%(b)s)", {"b": "draft"})');
    await run('conn.close()');
    expect(await value(`with psycopg.connect("${DSN}") as c:\n    n = c.execute("SELECT count(*) FROM tickets").fetchone()[0]\nn, c.closed`)).toBe('(2, True)');
    expect((await run(`with psycopg.connect("${DSN}") as c:\n    c.execute("INSERT INTO tickets (id, body) VALUES (1, 'again')")`)).error).toMatch(/psycopg\.errors\.UniqueViolation: duplicate key value violates unique constraint "tickets_pkey"\nDETAIL: {2}Key \(id\)=\(1\) already exists\./);
    expect(await value(`c = psycopg.connect("${DSN}", autocommit=True)\ntry:\n    with c.transaction():\n        c.execute("DELETE FROM tickets")\n        raise RuntimeError\nexcept RuntimeError:\n    pass\nc.execute("SELECT count(*) FROM tickets").fetchone()`)).toBe('(2,)');
  }, LIMIT);

  it('searches by meaning: embeddings from the server, distances from pgvector', async () => {
    await run("def embed(*texts):\n    r = requests.post('http://localhost:8001/v1/embeddings', json={'model': 'embed', 'input': list(texts)})\n    r.raise_for_status()\n    return [d['embedding'] for d in r.json()['data']]");
    expect(await value(`len(embed('hello')[0])`)).toBe('64');
    const ranked = await value(
      "for t in ['Can I get my money back?', 'My parcel is lost', 'Two mugs, please']:\n    c.execute('INSERT INTO tickets (body, embedding) VALUES (%s, %s::vector)', (t, embed(t)[0]))\nc.execute('SELECT body FROM tickets WHERE embedding IS NOT NULL ORDER BY embedding <=> %s::vector LIMIT 1', (embed('I want a refund')[0],)).fetchone()",
    );
    expect(ranked).toBe("('Can I get my money back?',)");
    expect((await run("c.execute('SELECT 1 FROM tickets ORDER BY embedding <=> %s', (embed('x')[0],))")).error).toContain('psycopg.errors.UndefinedFunction: operator does not exist: vector <=> double precision[]');
  }, LIMIT);

  it('reads a streamed answer piece by piece, each at its time', async () => {
    await run(`import requests, time, json
URL = "http://localhost:8000/v1/chat/completions"
body = {"model": "chat", "messages": [{"role": "user", "content": "a long story"}]}`);
    // The whole answer takes longer than a second; the first piece does not.
    expect((await run('requests.post(URL, json=body, timeout=1)')).error).toContain('ReadTimeout');
    await run(`t0 = time.time()
times, text = [], ""
with requests.post(URL, json={**body, "stream": True}, stream=True, timeout=1) as r:
    for line in r.iter_lines():
        if line.startswith(b"data: ") and line != b"data: [DONE]":
            times.append(time.time() - t0)
            text += json.loads(line[6:])["choices"][0]["delta"]["content"]`);
    expect(await value('len(text) > 100, times[0] < 0.5, times[-1] > 5, times == sorted(times), len(set(times)) > 50')).toBe('(True, True, True, True, True)');
    expect(await value('requests.post(URL, json={**body, "stream": True}, timeout=1).text.endswith("data: [DONE]\\n\\n")')).toBe('True');
  });
  it('checks the notebook and the machine together', async () => {
    expect(s.status).toBe('active');
    expect(s.check().results.map((r) => r.passed)).toEqual([false, false]);
    await run("c.execute('DELETE FROM tickets WHERE embedding IS NOT NULL')\nc.execute(\"INSERT INTO tickets (body) VALUES ('third')\")");
    expect(s.check().results.map((r) => r.passed)).toEqual([false, true]);
    expect((await s.run('done = True')).events).toEqual([{ type: 'passed' }]);
  }, LIMIT);

  it('leaves a notebook without a machine without a network', async () => {
    const ns = new PyNamespace(await python(['requests']));
    expect(ns.run("import requests\nrequests.get('http://localhost:8000/health')").error).toContain('opsipelago: this notebook has no network and no servers');
    expect(ns.run('import psycopg\npsycopg.connect("host=db1")').error).toContain('opsipelago: this notebook has no network and no servers');
    expect(ns.run('import time\ntime.time() > 1.6e9').value).toBe('True');
  }, LIMIT);
});
