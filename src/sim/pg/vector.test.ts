import { describe, expect, it } from 'vitest';
import '../../game/packs/platform';
import { buildInitialState } from '../../game/initialState';
import { makeShell } from '../testing';

/** 600 notes with vectors on a circle: the angle grows with the id, so neighbours are known. */
const NOTES = `CREATE EXTENSION vector;
CREATE TABLE notes (id integer PRIMARY KEY, team text, embedding vector(3));
INSERT INTO notes VALUES ${Array.from({ length: 600 }, (_, i) => `(${i + 1}, '${i % 50 === 0 ? 'legal' : 'shop'}', '[${Math.cos(i / 200).toFixed(5)},${Math.sin(i / 200).toFixed(5)},0.1]')`).join(', ')};`;

function world(sql?: string, packages = ['postgresql', 'postgresql-16-pgvector']) {
  const t = makeShell(buildInitialState({ machines: [{ hostname: 'db1', ip: '10.0.2.21', packages }], postgres: [{ host: 'db1', sql: "CREATE ROLE app LOGIN PASSWORD 'app-pw';\nCREATE DATABASE docs OWNER app;" }, ...(sql ? [{ host: 'db1', db: 'docs', sql }] : [])] }));
  t.setup('ssh ubuntu@db1 true 2>/dev/null; true');
  return t;
}
const sql = (t: ReturnType<typeof world>, text: string) => t.run(`ssh ubuntu@db1 "sudo -u postgres psql -At -d docs" <<'EOF'\n${text}\nEOF`);
const table = (t: ReturnType<typeof world>, text: string) => t.run(`ssh ubuntu@db1 "sudo -u postgres psql -d docs" <<'EOF'\n${text}\nEOF`);

describe('the extension', () => {
  it('needs its package, then a superuser, once per database', () => {
    const t = world(undefined, ['postgresql']);
    expect(sql(t, 'CREATE TABLE d (e vector(3));').err).toBe('ERROR:  type "vector" does not exist\n');
    expect(sql(t, 'CREATE EXTENSION vector;').err).toBe('ERROR:  extension "vector" is not available\nDETAIL:  Could not open extension control file "/usr/share/postgresql/16/extension/vector.control": No such file or directory.\nHINT:  The extension must first be installed on the system where PostgreSQL is running.\n');
    const apt = t.run('ssh ubuntu@db1 "sudo apt-get update; sudo apt-get install -y postgresql-16-pgvector"');
    expect(apt.out).toContain('Setting up postgresql-16-pgvector (0.6.0-1)');
    expect(t.run('ssh ubuntu@db1 "PGPASSWORD=app-pw psql -h localhost -U app -d docs -c \'CREATE EXTENSION vector\'"').err).toContain('ERROR:  permission denied to create extension "vector"\nHINT:  Must be superuser to create this extension.');
    expect(sql(t, 'CREATE EXTENSION vector;').out).toBe('CREATE EXTENSION\n');
    expect(sql(t, 'CREATE EXTENSION vector;').err).toBe('ERROR:  extension "vector" already exists\n');
    expect(sql(t, 'CREATE EXTENSION IF NOT EXISTS vector;').err).toBe('NOTICE:  extension "vector" already exists, skipping\n');
    expect(table(t, '\\dx').out).toContain(' vector  | 0.6.0   | public     | vector data type and ivfflat and hnsw access methods');
    expect(sql(t, 'CREATE EXTENSION nonsense;').err).toContain('extension "nonsense" is not available');
  });

  it('cannot be dropped under a column, except with CASCADE', () => {
    const t = world(NOTES);
    expect(sql(t, 'DROP EXTENSION vector;').err).toBe('ERROR:  cannot drop extension vector because other objects depend on it\nDETAIL:  column embedding of table notes depends on type vector\nHINT:  Use DROP ... CASCADE to drop the dependent objects too.\n');
    sql(t, 'DROP EXTENSION vector CASCADE;');
    expect(sql(t, 'SELECT * FROM notes WHERE id = 2;').out).toBe('2|shop\n');
  });
});

describe('the vector type', () => {
  it('stores 4-byte floats, checks lengths and says what pgvector says', () => {
    const t = world('CREATE EXTENSION vector; CREATE TABLE d (id serial, e vector(3));');
    expect(sql(t, "INSERT INTO d (e) VALUES ('[1, 2.50, 0.1234567891]'); SELECT e FROM d;").out).toBe('INSERT 0 1\n[1,2.5,0.12345679]\n');
    const err = (q: string) => sql(t, q).err;
    expect(err("INSERT INTO d (e) VALUES ('[1,2]');")).toBe('ERROR:  expected 3 dimensions, not 2\n');
    expect(err("INSERT INTO d (e) VALUES ('1,2,3');")).toBe('ERROR:  malformed vector literal: "1,2,3"\nDETAIL:  Vector contents must start with "[".\n');
    expect(err("INSERT INTO d (e) VALUES ('[1,2,3');")).toBe('ERROR:  malformed vector literal: "[1,2,3"\nDETAIL:  Unexpected end of input.\n');
    expect(err("INSERT INTO d (e) VALUES ('[1,b,3]');")).toBe('ERROR:  invalid input syntax for type vector: "[1,b,3]"\n');
    expect(err("SELECT '[1,2]'::vector <-> '[1,2,3]'::vector;")).toBe('ERROR:  different vector dimensions 2 and 3\n');
    expect(err('CREATE TABLE x (e vector(0));')).toBe('ERROR:  dimensions for type vector must be at least 1\n');
    expect(err('CREATE TABLE x (e vector(20000));')).toBe('ERROR:  dimensions for type vector cannot exceed 16000\n');
  });

  it('measures distances like the operators and functions of pgvector', () => {
    const t = world('CREATE EXTENSION vector;');
    const v = (q: string) => sql(t, `SELECT ${q};`).out.trim();
    expect(v("'[1,2,3]'::vector <-> '[4,6,3]'")).toBe('5');
    expect(v("'[1,2,3]'::vector <#> '[4,5,6]'")).toBe('-32');
    expect(v("'[1,0]'::vector <=> '[0,1]'")).toBe('1');
    expect(v("'[1,0]'::vector <=> '[2,0]'")).toBe('0');
    expect(v("1 - ('[1,1]'::vector <=> '[1,0]')")).toBe('0.7071067811865475');
    expect(v("round((1 - ('[1,1]'::vector <=> '[1,0]'))::numeric, 3)")).toBe('0.707');
    expect(v("l1_distance('[1,2]', '[3,5]')")).toBe('5');
    expect(v("vector_dims('[1,2]'::vector)")).toBe('2');
    expect(v("'[1,2]'::vector + '[3,4]'::vector")).toBe('[4,6]');
    expect(v('ARRAY[1,2.5]::vector')).toBe('[1,2.5]');
    expect(sql(t, "SELECT round('[1,1]'::vector <=> '[1,0]', 3);").err).toContain('ERROR:  function round(double precision, integer) does not exist');
    expect(sql(t, "SELECT '[1,1]'::vector <=> ARRAY[1.5,0]::double precision[];").err).toContain('ERROR:  operator does not exist: vector <=> double precision[]');
    expect(sql(t, "SELECT '[1,1]'::vector <+> '[1,2]';").err).toContain('operator does not exist: vector <+> unknown');
    expect(v("repeat('ab', 3)")).toBe('ababab');
    // Arithmetic around it is unchanged.
    expect(v('2 + 3 * 4 - 1')).toBe('13');
  });

  it('averages vectors per group', () => {
    const t = world("CREATE EXTENSION vector; CREATE TABLE d (k text, e vector(2)); INSERT INTO d VALUES ('a', '[1,2]'), ('a', '[3,6]'), ('b', '[0,1]');");
    expect(sql(t, 'SELECT k, avg(e) FROM d GROUP BY k ORDER BY k;').out).toBe('a|[2,4]\nb|[0,1]\n');
  });
});

describe('RETURNING', () => {
  it('gives back the rows a write changed, then the tag', () => {
    const t = world('CREATE TABLE d (id serial PRIMARY KEY, k text);');
    expect(table(t, "INSERT INTO d (k) VALUES ('a'), ('b') RETURNING id, upper(k) AS up;").out).toBe(' id | up\n----+----\n  1 | A\n  2 | B\n(2 rows)\n\nINSERT 0 2\n');
    expect(sql(t, "UPDATE d SET k = 'c' WHERE id = 2 RETURNING *;").out).toBe('2|c\nUPDATE 1\n');
    expect(sql(t, 'DELETE FROM d RETURNING id;').out).toBe('1\n2\nDELETE 2\n');
    expect(sql(t, "INSERT INTO d VALUES (1, 'x') ON CONFLICT DO NOTHING;").err).toContain('opsipelago: ON CONFLICT is not simulated');
  });
});

const near = "SELECT id FROM notes ORDER BY embedding <=> '[1,0,0.1]' LIMIT 3;";

describe('HNSW indexes', () => {
  it('sorts the whole table without an index and scans the index with one of the right operator class', () => {
    const t = world(NOTES);
    expect(sql(t, near).out).toBe('1\n2\n3\n');
    const before = table(t, `EXPLAIN ${near}`).out;
    expect(before).toContain('Seq Scan on notes');
    expect(before).toContain("Sort Key: ((embedding <=> '[1,0,0.1]'::vector))");
    sql(t, 'CREATE INDEX ON notes USING hnsw (embedding vector_l2_ops);');
    expect(table(t, `EXPLAIN ${near}`).out).toContain('Seq Scan on notes');
    sql(t, 'CREATE INDEX ON notes USING hnsw (embedding vector_cosine_ops) WITH (m = 16, ef_construction = 64);');
    const plan = table(t, `EXPLAIN ${near}`).out;
    expect(plan).toMatch(/Limit {2}\(cost=.*\n\s+->  Index Scan using notes_embedding_idx1 on notes .*\n\s+Order By: \(embedding <=> '\[1,0,0\.1\]'::vector\)/);
    expect(plan).not.toContain('Sort');
    expect(sql(t, near).out).toBe('1\n2\n3\n');
    // The other operator and a descending order cannot use it.
    expect(table(t, "EXPLAIN SELECT id FROM notes ORDER BY embedding <#> '[1,0,0]' LIMIT 3;").out).toContain('Seq Scan');
    expect(table(t, "EXPLAIN SELECT id, 1 - (embedding <=> '[1,0,0]') AS score FROM notes ORDER BY score DESC LIMIT 3;").out).toContain('Seq Scan');
    // An alias of the distance can.
    expect(table(t, "EXPLAIN SELECT id, embedding <=> '[1,0,0]' AS d FROM notes ORDER BY d LIMIT 3;").out).toContain('Index Scan using notes_embedding_idx1');
  });

  it('filters after the index: a rare team gets fewer rows than it asked for', () => {
    // Large enough for the planner to prefer the index: 3000 rows, one in 50 of the legal team.
    const t = world(NOTES.replace(/VALUES .*;/, `VALUES ${Array.from({ length: 3000 }, (_, i) => `(${i + 1}, '${i % 50 === 0 ? 'legal' : 'shop'}', '[${Math.cos(i / 2000).toFixed(6)},${Math.sin(i / 2000).toFixed(6)},0.1]')`).join(', ')};`));
    const legal = "SELECT id FROM notes WHERE team = 'legal' ORDER BY embedding <=> '[1,0,0.1]' LIMIT 5;";
    expect(sql(t, legal).out.trim().split('\n')).toHaveLength(5);
    sql(t, 'CREATE INDEX ON notes USING hnsw (embedding vector_cosine_ops);');
    const plan = sql(t, `EXPLAIN ANALYZE ${legal}`).out;
    expect(plan).toContain('Index Scan using notes_embedding_idx');
    expect(plan).toContain('Rows Removed by Filter: 39');
    expect(sql(t, legal).out).toBe('1\n');
    expect(sql(t, `SET hnsw.ef_search = 400;\n${legal}`).out).toBe('SET\n1\n51\n101\n151\n201\n');
    expect(sql(t, 'SHOW hnsw.ef_search;').out).toBe('40\n');
    expect(sql(t, 'SET hnsw.ef_search = 1001;').err).toBe('ERROR:  1001 is outside the valid range for parameter "hnsw.ef_search" (1 .. 1000)\n');
  });

  it('refuses what pgvector refuses', () => {
    const t = world('CREATE EXTENSION vector; CREATE TABLE d (id int, body text, free vector, e vector(3), big vector(3000));');
    const err = (rest: string) => sql(t, `CREATE INDEX ON d USING hnsw ${rest};`).err;
    expect(err('(e)')).toBe('ERROR:  data type vector has no default operator class for access method "hnsw"\nHINT:  You must specify an operator class for the index or define a default operator class for the data type.\n');
    expect(err('(e vector_cos_ops)')).toBe('ERROR:  operator class "vector_cos_ops" does not exist for access method "hnsw"\n');
    expect(err('(body vector_l2_ops)')).toBe('ERROR:  operator class "vector_l2_ops" does not accept data type text\n');
    expect(err('(free vector_l2_ops)')).toBe('ERROR:  column does not have dimensions\n');
    expect(err('(big vector_l2_ops)')).toBe('ERROR:  column cannot have more than 2000 dimensions for hnsw index\n');
    expect(err('(e vector_l2_ops) WITH (m = 1)')).toBe('ERROR:  value 1 out of bounds for option "m"\nDETAIL:  Valid values are between "2" and "100".\n');
    expect(err('(e vector_l2_ops) WITH (m = 16, ef_construction = 31)')).toBe('ERROR:  ef_construction must be greater than or equal to 2 * m\n');
    expect(sql(t, 'CREATE INDEX ON d USING ivfflat (e vector_l2_ops);').err).toContain('opsipelago: ivfflat indexes are not simulated');
  });

  it('shows in \\d and survives a dump and restore', () => {
    const t = world(NOTES);
    sql(t, 'CREATE INDEX notes_hnsw ON notes USING hnsw (embedding vector_cosine_ops) WITH (m = 8);');
    const d = table(t, '\\d notes').out;
    expect(d).toContain('embedding | vector(3)');
    expect(d).toContain(`"notes_hnsw" hnsw (embedding vector_cosine_ops) WITH (m='8')`);
    t.run('ssh ubuntu@db1 "sudo -u postgres pg_dump docs > /tmp/docs.sql; sudo -u postgres createdb copy; sudo -u postgres psql -q -d copy -f /tmp/docs.sql"');
    const dump = t.run('ssh ubuntu@db1 cat /tmp/docs.sql').out;
    expect(dump).toContain('CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public;');
    expect(dump).toContain('embedding public.vector(3)');
    const copy = t.run(`ssh ubuntu@db1 "sudo -u postgres psql -d copy -c '\\d notes'"`).out;
    expect(copy).toContain(`hnsw (embedding vector_cosine_ops) WITH (m='8')`);
    expect(t.run(`ssh ubuntu@db1 "sudo -u postgres psql -At -d copy -c 'SELECT count(*) FROM notes'"`).out).toBe('600\n');
  });
});
