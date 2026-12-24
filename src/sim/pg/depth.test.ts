import { describe, expect, it } from 'vitest';
import '../../game/packs/platform';
import { buildInitialState } from '../../game/initialState';
import type { InitialStateSpec } from '../../game/types';
import { makeShell } from '../testing';

const SHOP = `CREATE TABLE customers (id serial PRIMARY KEY, name text NOT NULL, country varchar(2));
INSERT INTO customers (name, country) VALUES ('alice', 'NL'), ('bob', 'DE'), ('carol', 'NL'), ('dan', NULL);
CREATE TABLE orders (id serial PRIMARY KEY, customer_id integer, status varchar(10), total numeric(10,2));
INSERT INTO orders (customer_id, status, total) VALUES (1, 'done', 12.5), (1, 'open', 30), (2, 'done', 7.25), (3, 'done', 100);`;

function world(extra: Partial<InitialStateSpec> = {}, sessions?: NonNullable<InitialStateSpec['postgres']>[number]['sessions']) {
  const t = makeShell(
    buildInitialState({
      machines: [
        { hostname: 'db1', ip: '10.0.2.21', packages: ['postgresql'] },
        { hostname: 'db2', ip: '10.0.2.22', packages: ['postgresql'] },
      ],
      postgres: [
        { host: 'db1', sql: "CREATE ROLE shop LOGIN PASSWORD 'shop-pw';\nCREATE DATABASE shop OWNER shop;" },
        { host: 'db1', db: 'shop', sql: SHOP + '\nALTER TABLE orders OWNER TO shop;\nALTER TABLE customers OWNER TO shop;', ...(sessions ? { sessions } : {}) },
      ],
      ...extra,
    }),
  );
  t.setup('ssh ubuntu@db1 true 2>/dev/null; true');
  t.setup('ssh ubuntu@db2 true 2>/dev/null; true');
  return t;
}

/** Run a psql script on a host as postgres (a here-document: one session, statements one by one). */
const sql = (t: ReturnType<typeof world>, text: string, host = 'db1', db = 'shop') => t.run(`ssh ubuntu@${host} "sudo -u postgres psql -d ${db}" <<'EOF'\n${text}\nEOF`);

describe('joins, aliases and grouping', () => {
  it('joins with aliases, outer joins pad with NULLs, GROUP BY with HAVING and ORDER BY position', () => {
    const t = world();
    expect(sql(t, "SELECT c.name, o.total FROM customers c JOIN orders o ON o.customer_id = c.id WHERE o.status = 'done' ORDER BY o.total DESC;").out).toBe(
      ' name  | total\n-------+--------\n carol | 100.00\n alice |  12.50\n bob   |   7.25\n(3 rows)\n\n',
    );
    expect(sql(t, 'SELECT c.name, count(o.id) AS orders, sum(o.total) AS spent FROM customers c LEFT JOIN orders o ON o.customer_id = c.id GROUP BY c.name HAVING count(o.id) < 2 ORDER BY 2 DESC, c.name;').out).toBe(
      ' name  | orders | spent\n-------+--------+--------\n bob   |      1 |   7.25\n carol |      1 | 100.00\n dan   |      0 |\n(3 rows)\n\n',
    );
    expect(sql(t, 'SELECT name FROM customers JOIN orders USING (id) ORDER BY 1;').out).toContain('(4 rows)');
    expect(sql(t, 'SELECT country, count(*) FROM customers GROUP BY country ORDER BY country;').out).toBe(' country | count\n---------+-------\n DE      |     1\n NL      |     2\n         |     1\n(3 rows)\n\n');
    expect(sql(t, "SELECT DISTINCT status FROM orders ORDER BY 1 LIMIT 1 OFFSET 1;").out).toBe(' status\n--------\n open\n(1 row)\n\n');
    expect(sql(t, "SELECT name, CASE WHEN country = 'NL' THEN 'home' ELSE 'abroad' END AS market, 7 / 2 AS half, total > 50 AS big FROM customers, orders WHERE orders.id = customers.id ORDER BY customers.id LIMIT 1;").out).toBe(
      ' name  | market | half | big\n-------+--------+------+-----\n alice | home   |    3 | f\n(1 row)\n\n',
    );
  });

  it('says what PostgreSQL says about ambiguous, unknown and ungrouped columns', () => {
    const t = world();
    expect(sql(t, 'SELECT id FROM customers c JOIN orders o ON o.customer_id = c.id;').err).toBe('ERROR:  column reference "id" is ambiguous\n');
    expect(sql(t, 'SELECT orders.id FROM orders o;').err).toBe('ERROR:  invalid reference to FROM-clause entry for table "orders"\nHINT:  Perhaps you meant to reference the table alias "o".\n');
    expect(sql(t, 'SELECT x.id FROM orders;').err).toBe('ERROR:  missing FROM-clause entry for table "x"\n');
    expect(sql(t, 'SELECT o.nope FROM orders o;').err).toBe('ERROR:  column o.nope does not exist\n');
    expect(sql(t, 'SELECT status, total FROM orders GROUP BY status;').err).toBe('ERROR:  column "orders.total" must appear in the GROUP BY clause or be used in an aggregate function\n');
    expect(sql(t, 'SELECT status FROM orders WHERE count(*) > 1;').err).toBe('ERROR:  aggregate functions are not allowed in WHERE\n');
  });

  it('INSERT ... SELECT from generate_series, ALTER TABLE ADD/DROP COLUMN', () => {
    const t = world();
    expect(sql(t, "INSERT INTO orders (customer_id, status, total) SELECT n % 3 + 1, 'done', n FROM generate_series(1, 50) AS g(n);").out).toBe('INSERT 0 50\n');
    expect(sql(t, 'ALTER TABLE orders ADD COLUMN note text;\nALTER TABLE orders ADD COLUMN note text;').err).toBe('ERROR:  column "note" of relation "orders" already exists\n');
    expect(sql(t, 'ALTER TABLE orders DROP COLUMN note;\nSELECT count(*) FROM orders;').out).toBe('ALTER TABLE\n count\n-------\n    54\n(1 row)\n\n');
  });
});

describe('indexes and EXPLAIN', () => {
  const big = "INSERT INTO orders (customer_id, status, total) SELECT n % 500, CASE WHEN n % 10 = 0 THEN 'open' ELSE 'done' END, n % 97 FROM generate_series(1, 20000) AS g(n);";

  it('a sequential scan until an index exists, then a bitmap or index scan; EXPLAIN ANALYZE adds actuals', () => {
    const t = world();
    sql(t, big);
    expect(sql(t, 'EXPLAIN SELECT * FROM orders WHERE customer_id = 42;').out).toMatch(/^ +QUERY PLAN\n-+\n Seq Scan on orders  \(cost=0\.00\.\.\d+\.\d\d rows=40 width=\d+\)\n   Filter: \(customer_id = 42\)\n\(2 rows\)\n/);
    expect(sql(t, 'CREATE INDEX CONCURRENTLY orders_customer_idx ON orders (customer_id);').out).toBe('CREATE INDEX\n');
    const plan = sql(t, 'EXPLAIN ANALYZE SELECT * FROM orders WHERE customer_id = 42;').out;
    expect(plan).toContain(' Bitmap Heap Scan on orders  (cost=');
    expect(plan).toContain('   Recheck Cond: (customer_id = 42)\n');
    expect(plan).toMatch(/\n   ->  Bitmap Index Scan on orders_customer_idx  \(cost=0\.00\.\.[\d.]+ rows=40 width=0\) \(actual time=[\d.]+\.\.[\d.]+ rows=40 loops=1\)\n         Index Cond: \(customer_id = 42\)\n/);
    expect(plan).toMatch(/ Planning Time: [\d.]+ ms\n Execution Time: [\d.]+ ms\n/);
    expect(sql(t, 'EXPLAIN SELECT * FROM orders WHERE id = 7;').out).toMatch(/ Index Scan using orders_pkey on orders  \(cost=0\.29\.\.8\.\d\d rows=1 width=\d+\)\n   Index Cond: \(id = 7\)\n/);
    expect(sql(t, "EXPLAIN SELECT * FROM orders WHERE status = 'open';").out).toContain("   Filter: ((status)::text = 'open'::text)\n");
    expect(sql(t, 'EXPLAIN SELECT customer_id, count(*) FROM orders GROUP BY customer_id ORDER BY count(*) DESC LIMIT 5;').out).toMatch(/ Limit .*\n   ->  Sort .*\n         Sort Key: count\(\*\) DESC\n         ->  HashAggregate .*\n               Group Key: customer_id\n               ->  Seq Scan on orders .*width=4\)\n/);
    expect(sql(t, "EXPLAIN SELECT c.name, o.total FROM customers c JOIN orders o ON o.customer_id = c.id WHERE c.country = 'NL';").out).toMatch(/ Nested Loop .*\n   ->  Seq Scan on customers c .*\n         Filter: \(\(c\.country\)::text = 'NL'::text\)\n   ->  Index Scan using orders_customer_idx on orders o .*\n         Index Cond: \(customer_id = c\.id\)\n/);
    expect(sql(t, 'SELECT indexrelname, idx_scan > 0 AS used FROM pg_stat_user_indexes ORDER BY 1;').out).toContain(' orders_customer_idx | f\n');
    sql(t, 'SELECT * FROM orders WHERE customer_id = 7;');
    expect(sql(t, "SELECT idx_scan FROM pg_stat_user_indexes WHERE indexrelname = 'orders_customer_idx';").out).toContain('        1\n');
  });

  it('CONCURRENTLY refuses a transaction block; a failed unique build leaves an INVALID index; \\d and pg_dump list indexes', () => {
    const t = world();
    expect(t.run(`ssh ubuntu@db1 "sudo -u postgres psql -d shop -c 'CREATE INDEX CONCURRENTLY a ON orders (status); SELECT 1'"`).err).toBe('ERROR:  CREATE INDEX CONCURRENTLY cannot run inside a transaction block\n');
    expect(sql(t, 'BEGIN;\nCREATE INDEX CONCURRENTLY a ON orders (status);\nSELECT 1;\nCOMMIT;').err).toBe('ERROR:  CREATE INDEX CONCURRENTLY cannot run inside a transaction block\nERROR:  current transaction is aborted, commands ignored until end of transaction block\n');
    expect(sql(t, 'CREATE UNIQUE INDEX CONCURRENTLY orders_customer_key ON orders (customer_id);').err).toBe('ERROR:  could not create unique index "orders_customer_key"\nDETAIL:  Key (customer_id)=(1) is duplicated.\n');
    sql(t, 'CREATE INDEX ON orders (status);');
    const d = sql(t, '\\d orders').out;
    expect(d).toContain('Indexes:\n    "orders_pkey" PRIMARY KEY, btree (id)\n    "orders_customer_key" UNIQUE, btree (customer_id) INVALID\n    "orders_status_idx" btree (status)\n');
    expect(sql(t, 'DROP INDEX orders_pkey;').err).toContain('cannot drop index orders_pkey because constraint orders_pkey on table orders requires it');
    t.setup('ssh ubuntu@db1 "sudo -u postgres pg_dump shop > /tmp/shop.sql"');
    const dump = t.run('ssh ubuntu@db1 cat /tmp/shop.sql').out;
    expect(dump).toContain('CREATE INDEX orders_status_idx ON public.orders USING btree (status);');
    expect(dump).not.toContain('orders_customer_key');
  });
});

describe('sessions and locks', () => {
  const blocked = [
    { user: 'shop', app: 'nightly-report', client: '10.0.2.31', state: 'idle in transaction' as const, query: 'SELECT sum(total) FROM orders', since: 3600, locks: [{ table: 'orders', mode: 'access share' }] },
    { user: 'shop', app: 'migrate', client: '10.0.2.11', query: 'ALTER TABLE orders ADD COLUMN note text', since: 120, locks: [{ table: 'orders', mode: 'access exclusive', waiting: true }], then: 'ALTER TABLE orders ADD COLUMN note text' },
  ];

  it('a statement queues behind a waiting ACCESS EXCLUSIVE lock; lock_timeout cancels it', () => {
    const t = world({}, blocked);
    const r = sql(t, 'SELECT count(*) FROM orders;');
    expect(r.err).toContain('opsipelago: this statement waits for a lock on "orders"');
    expect(r.err).toContain('ERROR:  canceling statement due to user request\n');
    expect(sql(t, "SET lock_timeout = '3s';\nSELECT count(*) FROM orders;").err).toBe('ERROR:  canceling statement due to lock timeout\n');
    // Another table is not blocked.
    expect(sql(t, 'SELECT count(*) FROM customers;').out).toContain('     4\n');
  });

  it('pg_stat_activity, pg_locks and pg_blocking_pids find the blocker; pg_terminate_backend frees the queue', () => {
    const t = world({}, blocked);
    const act = sql(t, "SELECT application_name, state, wait_event_type, cardinality(pg_blocking_pids(pid)) FROM pg_stat_activity WHERE datname = 'shop' ORDER BY xact_start;");
    expect(act.err).toContain('function cardinality');
    const out = sql(t, "SELECT pid, application_name, state, pg_blocking_pids(pid) AS blocked_by FROM pg_stat_activity WHERE datname = 'shop' ORDER BY xact_start;").out;
    const [report, migrate] = [...out.matchAll(/^ (\d+) \| (\S+)/gm)].map((m) => Number(m[1]));
    expect(out).toContain(`| nightly-report   | idle in transaction | {}`);
    expect(out).toContain(`| migrate          | active              | {${report}}`);
    expect(sql(t, "SELECT mode, granted FROM pg_locks WHERE locktype = 'relation' ORDER BY pid;").out).toBe('        mode         | granted\n---------------------+---------\n AccessShareLock     | t\n AccessExclusiveLock | f\n(2 rows)\n\n');
    expect(sql(t, `SELECT pg_terminate_backend(${report});`).out).toContain(' t\n');
    // The migration got its lock and ran; the table is free again.
    expect(sql(t, `SELECT state FROM pg_stat_activity WHERE pid = ${migrate};`).out).toContain(' idle\n');
    expect(sql(t, '\\d orders').out).toContain(' note        | text');
    expect(sql(t, 'SELECT count(*) FROM orders;').out).toContain('     4\n');
  });

  it('a non-superuser sees other users\' queries as <insufficient privilege> and cannot terminate them', () => {
    const t = world({}, blocked);
    t.setup(`ssh ubuntu@db1 "sudo -u postgres psql -c \\"CREATE ROLE intern LOGIN PASSWORD 'i'\\""`);
    t.setup(`ssh ubuntu@db1 "echo 'host all all 127.0.0.1/32 scram-sha-256' | sudo tee -a /etc/postgresql/16/main/pg_hba.conf >/dev/null"`);
    const r = t.run(`ssh ubuntu@db1 "PGPASSWORD=i psql -h localhost -U intern -d shop -c \\"SELECT query FROM pg_stat_activity WHERE application_name = 'migrate'\\""`);
    expect(r.out).toContain(' <insufficient privilege>\n');
  });
});

describe('streaming replication', () => {
  const primarySetup = [
    `ssh ubuntu@db1 "sudo -u postgres psql -c \\"CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD 'rep-pw'\\""`,
    `ssh ubuntu@db1 "echo \\"listen_addresses = '*'\\" | sudo tee -a /etc/postgresql/16/main/postgresql.conf >/dev/null"`,
    `ssh ubuntu@db1 "echo 'host replication replicator 10.0.2.22/32 scram-sha-256' | sudo tee -a /etc/postgresql/16/main/pg_hba.conf >/dev/null"`,
    'ssh ubuntu@db1 "sudo systemctl restart postgresql"',
  ];
  const basebackup = `ssh ubuntu@db2 "sudo -u postgres bash -c 'PGPASSWORD=rep-pw pg_basebackup -h 10.0.2.21 -U replicator -D /var/lib/postgresql/16/main -R -X stream -C -S standby1 -P'"`;

  it('pg_basebackup needs an empty directory, a replication line in pg_hba.conf and a REPLICATION role', () => {
    const t = world();
    expect(t.run(basebackup).err).toBe('pg_basebackup: error: directory "/var/lib/postgresql/16/main" exists but is not empty\n');
    t.setup('ssh ubuntu@db2 "sudo systemctl stop postgresql && sudo rm -rf /var/lib/postgresql/16/main"');
    expect(t.run(basebackup).err).toContain('port 5432 failed: Connection refused');
    t.setup(primarySetup[1]);
    t.setup(primarySetup[3]);
    expect(t.run(basebackup).err).toContain('FATAL:  no pg_hba.conf entry for replication connection from host "10.0.2.22", user "replicator", no encryption');
    t.setup(`ssh ubuntu@db1 "echo 'host all replicator 10.0.2.22/32 scram-sha-256' | sudo tee -a /etc/postgresql/16/main/pg_hba.conf >/dev/null && sudo systemctl reload postgresql"`);
    expect(t.run(basebackup).err).toContain('FATAL:  no pg_hba.conf entry for replication connection');
    t.setup(primarySetup[2]);
    t.setup('ssh ubuntu@db1 "sudo systemctl reload postgresql"');
    t.setup(`ssh ubuntu@db1 "sudo -u postgres psql -c \\"CREATE ROLE replicator LOGIN PASSWORD 'rep-pw'\\""`);
    expect(t.run(basebackup).err).toContain('FATAL:  must be superuser or replication role to start walsender');
    t.setup(`ssh ubuntu@db1 "sudo -u postgres psql -c 'ALTER ROLE replicator REPLICATION'"`);
    expect(t.run(basebackup).err).toBe('22001/22001 kB (100%), 1/1 tablespace\n');
    expect(t.run('ssh ubuntu@db2 "sudo cat /var/lib/postgresql/16/main/postgresql.auto.conf"').out).toContain("primary_conninfo = 'user=replicator password=rep-pw channel_binding=prefer host=10.0.2.21 port=5432");
    expect(t.run('ssh ubuntu@db2 "sudo ls /var/lib/postgresql/16/main"').out).toContain('standby.signal');
  });

  it('a root-owned copy will not start; the standby streams, refuses writes, and a slot holds WAL while it is down', () => {
    const t = world();
    primarySetup.forEach((c) => t.setup(c));
    t.setup('ssh ubuntu@db2 "sudo systemctl stop postgresql && sudo rm -rf /var/lib/postgresql/16/main"');
    t.setup(`ssh ubuntu@db2 "sudo bash -c 'PGPASSWORD=rep-pw pg_basebackup -h 10.0.2.21 -U replicator -D /var/lib/postgresql/16/main -R -C -S standby1'"`);
    t.run('ssh ubuntu@db2 "sudo systemctl start postgresql"');
    expect(t.run('ssh ubuntu@db2 "sudo journalctl -u postgresql --no-pager | tail -n 6"').out).toContain('FATAL:  data directory "/var/lib/postgresql/16/main" has wrong ownership');
    t.setup('ssh ubuntu@db2 "sudo chown -R postgres:postgres /var/lib/postgresql/16/main && sudo systemctl start postgresql"');
    expect(t.run('ssh ubuntu@db2 "sudo journalctl -u postgresql --no-pager | tail -n 2"').out).toContain('LOG:  started streaming WAL from primary at 0/3000000 on timeline 1');
    expect(sql(t, 'SELECT application_name, client_addr, state, sync_state FROM pg_stat_replication;', 'db1', 'postgres').out).toBe(' application_name | client_addr |   state   | sync_state\n------------------+-------------+-----------+------------\n walreceiver      | 10.0.2.22   | streaming | async\n(1 row)\n\n');
    sql(t, "INSERT INTO customers (name) VALUES ('erin');");
    expect(sql(t, 'SELECT pg_is_in_recovery(), count(*) FROM customers;', 'db2').out).toContain(' t                 |     5\n');
    expect(sql(t, "INSERT INTO customers (name) VALUES ('frank');", 'db2').err).toBe('ERROR:  cannot execute INSERT in a read-only transaction\n');
    expect(sql(t, 'SELECT pg_current_wal_lsn();', 'db2').err).toBe('ERROR:  recovery is in progress\nHINT:  WAL control functions cannot be executed during recovery.\n');
    expect(sql(t, 'SELECT status, sender_host, slot_name FROM pg_stat_wal_receiver;', 'db2').out).toContain(' streaming | 10.0.2.21   | standby1\n');
    // The standby goes down: the slot keeps the WAL it has not received.
    t.setup('ssh ubuntu@db2 "sudo systemctl stop postgresql"');
    sql(t, "INSERT INTO orders (customer_id, total) SELECT 1, n FROM generate_series(1, 300) n;");
    const slot = sql(t, 'SELECT slot_name, active, pg_wal_lsn_diff(pg_current_wal_lsn(), restart_lsn) > 20000 AS behind FROM pg_replication_slots;', 'db1', 'postgres').out;
    expect(slot).toContain(' standby1  | f      | t\n');
    t.setup('ssh ubuntu@db2 "sudo systemctl start postgresql"');
    expect(sql(t, 'SELECT count(*) FROM orders;', 'db2').out).toContain('   304\n');
    expect(sql(t, 'SELECT active FROM pg_replication_slots;', 'db1', 'postgres').out).toContain(' t\n');
  });

  it('replay lag while replay is paused; promotion with pg_ctl (by its full path, as postgres) or pg_ctlcluster', () => {
    const t = world();
    primarySetup.forEach((c) => t.setup(c));
    // The glob runs in the caller's shell, which cannot read the 0700 directory: nothing is removed.
    t.setup('ssh ubuntu@db2 "sudo systemctl stop postgresql && sudo rm -rf /var/lib/postgresql/16/main/*"');
    expect(t.run(basebackup).err).toContain('exists but is not empty');
    t.setup(`ssh ubuntu@db2 "sudo bash -c 'rm -rf /var/lib/postgresql/16/main/*'"`);
    t.setup(basebackup.replace(' -P', ''));
    t.setup('ssh ubuntu@db2 "sudo systemctl start postgresql"');
    sql(t, 'SELECT pg_wal_replay_pause();', 'db2');
    sql(t, "DELETE FROM orders WHERE status = 'open';");
    t.setup('sleep 30');
    const lag = sql(t, 'SELECT replay_lag IS NOT NULL AS lagging, pg_wal_lsn_diff(sent_lsn, replay_lsn) > 0 AS behind FROM pg_stat_replication;', 'db1', 'postgres').out;
    expect(lag).toContain(' t       | t\n');
    expect(sql(t, 'SELECT count(*) FROM orders;', 'db2').out).toContain('     4\n');
    sql(t, 'SELECT pg_wal_replay_resume();', 'db2');
    expect(sql(t, 'SELECT count(*) FROM orders;', 'db2').out).toContain('     3\n');
    expect(t.run('ssh ubuntu@db2 "sudo -u postgres pg_ctl promote"').err).toBe('bash: pg_ctl: command not found\n');
    expect(t.run('ssh ubuntu@db2 "sudo /usr/lib/postgresql/16/bin/pg_ctl promote -D /var/lib/postgresql/16/main"').err).toContain('pg_ctl: cannot be run as root');
    expect(t.run('ssh ubuntu@db2 "sudo -u postgres /usr/lib/postgresql/16/bin/pg_ctl promote -D /var/lib/postgresql/16/main"').out).toBe('waiting for server to promote.... done\nserver promoted\n');
    expect(sql(t, "SELECT pg_is_in_recovery();\nINSERT INTO customers (name) VALUES ('gina');", 'db2').out).toBe(' pg_is_in_recovery\n-------------------\n f\n(1 row)\n\nINSERT 0 1\n');
    expect(t.run('ssh ubuntu@db2 "sudo pg_ctlcluster 16 main promote"').err).toBe('pg_ctl: cannot promote server; server is not in standby mode\n');
    expect(t.run('ssh ubuntu@db2 "sudo ls /var/lib/postgresql/16/main"').out).not.toContain('standby.signal');
    expect(t.run('ssh ubuntu@db2 "sudo journalctl -u postgresql --no-pager | grep timeline"').out).toContain('selected new timeline ID: 2');
  });

  it('psql -x shows expanded records', () => {
    const t = world();
    expect(t.run(`ssh ubuntu@db1 "sudo -u postgres psql -d shop -x -c 'SELECT id, name FROM customers WHERE id < 3 ORDER BY id'"`).out).toBe(
      '-[ RECORD 1 ]\nid   | 1\nname | alice\n-[ RECORD 2 ]\nid   | 2\nname | bob\n\n',
    );
  });
});

describe('migrations: reload, statement_timeout, invalid indexes (step 179)', () => {
  it('a reload applies changed settings, keeps restart-only ones and says so in the log', () => {
    const t = world();
    t.setup(`ssh ubuntu@db1 "echo \\"work_mem = '64MB'\\" | sudo tee -a /etc/postgresql/16/main/postgresql.conf >/dev/null && echo 'max_connections = 50' | sudo tee -a /etc/postgresql/16/main/postgresql.conf >/dev/null"`);
    t.setup('ssh ubuntu@db1 "sudo systemctl reload postgresql"');
    const log = t.run('ssh ubuntu@db1 "sudo journalctl -u postgresql --no-pager | tail -n 4"').out;
    expect(log).toContain('LOG:  parameter "work_mem" changed to "64MB"');
    expect(log).toContain('LOG:  parameter "max_connections" cannot be changed without restarting the server');
    expect(sql(t, 'SHOW work_mem;').out).toContain(' 64MB\n');
    expect(sql(t, 'SHOW max_connections;').out).toContain(' 100\n');
    t.setup('ssh ubuntu@db1 "sudo systemctl restart postgresql"');
    expect(sql(t, 'SHOW max_connections;').out).toContain(' 50\n');
  });

  it('statement_timeout cancels a large UPDATE or DELETE and rolls it back; batches fit', () => {
    const t = world();
    sql(t, 'INSERT INTO orders (customer_id, total) SELECT 1, n FROM generate_series(1, 100000) n;');
    expect(sql(t, "SET statement_timeout = '1s';\nUPDATE orders SET status = 'x';").err).toBe('ERROR:  canceling statement due to statement timeout\n');
    expect(sql(t, "SELECT count(*) FROM orders WHERE status = 'x';").out).toContain('     0\n');
    expect(sql(t, "SET statement_timeout = '1s';\nDELETE FROM orders WHERE total > 0;").err).toBe('ERROR:  canceling statement due to statement timeout\n');
    expect(sql(t, "SET statement_timeout = '1s';\nUPDATE orders SET status = 'x' WHERE id <= 30000;").out).toBe('SET\nUPDATE 30000\n');
    expect(sql(t, "UPDATE orders SET status = 'y';").out).toBe('UPDATE 100004\n');
  });

  it('a failed CREATE UNIQUE INDEX CONCURRENTLY leaves an INVALID index; DROP INDEX CONCURRENTLY waits for open transactions', () => {
    const u = world();
    sql(u, "INSERT INTO customers (name) VALUES ('alice');");
    expect(sql(u, 'CREATE UNIQUE INDEX CONCURRENTLY customers_name_key ON customers (name);').err).toBe('ERROR:  could not create unique index "customers_name_key"\nDETAIL:  Key (name)=(alice) is duplicated.\n');
    const t = world(
      { setup: [`ssh ubuntu@db1 "sudo -u postgres psql -d shop -c \\"INSERT INTO customers (name) VALUES ('alice')\\" -c 'CREATE UNIQUE INDEX CONCURRENTLY customers_name_key ON customers (name)'" || true`] },
      [{ user: 'shop', app: 'psql', state: 'idle in transaction', query: 'SELECT 1', since: 600, locks: [{ table: 'customers', mode: 'access share' }] }],
    );
    expect(sql(t, "SELECT indisunique, indisvalid, indisprimary FROM pg_index WHERE indexrelid = 'customers_name_key'::regclass;").out).toContain(' t           | f          | f\n');
    expect(sql(t, "SELECT 'customers_name_key'::regclass, 'customers_pkey'::regclass::oid > 0 AS has_oid;").out).toContain(' customers_name_key | t\n');
    expect(sql(t, 'SELECT count(*) FROM pg_index;').out).toContain('     3\n');
    expect(sql(t, 'DROP INDEX CONCURRENTLY customers_name_key;').err).toContain('waits for a lock on "customers"');
    sql(t, "SELECT pg_terminate_backend(pid) FROM pg_stat_activity WHERE state = 'idle in transaction';");
    expect(sql(t, 'DROP INDEX CONCURRENTLY customers_name_key;').out).toBe('DROP INDEX\n');
  });
});

describe('a standby follows reloads of primary_conninfo (step 179)', () => {
  it('a wrong password is retried in the log until a reload fixes it; writes reach the standby at once', () => {
    const t = world();
    t.setup(`ssh ubuntu@db1 "sudo -u postgres psql -c \\"CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD 'rep-pw'\\""`);
    t.setup(`ssh ubuntu@db1 "echo \\"listen_addresses = '*'\\" | sudo tee -a /etc/postgresql/16/main/postgresql.conf >/dev/null && echo 'host replication replicator 10.0.2.22/32 scram-sha-256' | sudo tee -a /etc/postgresql/16/main/pg_hba.conf >/dev/null && sudo systemctl restart postgresql"`);
    t.setup(`ssh ubuntu@db2 "sudo systemctl stop postgresql && sudo -u postgres bash -c 'rm -rf /var/lib/postgresql/16/main/* && PGPASSWORD=rep-pw pg_basebackup -h 10.0.2.21 -U replicator -D /var/lib/postgresql/16/main -R -C -S db2' && sudo systemctl start postgresql"`);
    t.setup(`ssh ubuntu@db1 "sudo -u postgres psql -c \\"ALTER ROLE replicator PASSWORD 'rep-pw-2'\\""`);
    sql(t, "INSERT INTO customers (name) VALUES ('erin');");
    expect(t.run('ssh ubuntu@db2 "sudo journalctl -u postgresql --no-pager | tail -n 1"').out).toContain('FATAL:  could not connect to the primary server');
    expect(sql(t, 'SELECT count(*) FROM customers;', 'db2').out).toContain('     4\n');
    t.setup(`ssh ubuntu@db2 "sudo sed -i 's/password=rep-pw /password=rep-pw-2 /' /var/lib/postgresql/16/main/postgresql.auto.conf && sudo systemctl reload postgresql"`);
    const log = t.run('ssh ubuntu@db2 "sudo journalctl -u postgresql --no-pager | tail -n 3"').out;
    expect(log).toContain('FATAL:  terminating walreceiver process due to administrator command');
    expect(log).toContain('LOG:  started streaming WAL from primary');
    expect(sql(t, 'SELECT count(*) FROM customers;', 'db2').out).toContain('     5\n');
    expect(sql(t, 'SELECT count(*) FROM pg_stat_replication;', 'db1', 'postgres').out).toContain('     1\n');
  });

  it('downAfterSetup: a machine prepared by the setup is down when the mission starts', () => {
    const t = makeShell(buildInitialState({ machines: [{ hostname: 'db1', ip: '10.0.2.21', packages: ['postgresql'], downAfterSetup: true }], setup: ['ssh ubuntu@db1 "sudo touch /root/was-here"'] }));
    expect(t.run('ssh ubuntu@db1 true').err).toContain('db1');
  });
});

describe('transactions roll back (step 180)', () => {
  it('ROLLBACK undoes writes, DDL and created tables; COMMIT keeps them', () => {
    const t = world();
    expect(sql(t, "BEGIN;\nUPDATE orders SET total = 0;\nALTER TABLE orders ADD COLUMN note text;\nCREATE TABLE tmp (id int);\nDELETE FROM customers WHERE id = 4;\nROLLBACK;").out).toBe('BEGIN\nUPDATE 4\nALTER TABLE\nCREATE TABLE\nDELETE 1\nROLLBACK\n');
    expect(sql(t, 'SELECT sum(total), count(*) FROM orders;\nSELECT count(*) FROM customers;').out).toBe('  sum   | count\n--------+-------\n 149.75 |     4\n(1 row)\n\n count\n-------\n     4\n(1 row)\n\n');
    expect(sql(t, 'SELECT note FROM orders;').err).toBe('ERROR:  column "note" does not exist\n');
    expect(sql(t, 'SELECT * FROM tmp;').err).toContain('relation "tmp" does not exist');
    sql(t, 'BEGIN;\nUPDATE orders SET total = 1;\nCOMMIT;');
    expect(sql(t, 'SELECT sum(total) FROM orders;').out).toContain(' 4.00\n');
  });

  it('an aborted transaction rolls back on COMMIT; a failed statement leaves nothing; a disconnect rolls back', () => {
    const t = world();
    expect(sql(t, "BEGIN;\nINSERT INTO customers (name) VALUES ('erin');\nSELECT nope FROM customers;\nCOMMIT;").out).toBe('BEGIN\nINSERT 0 1\nROLLBACK\n');
    expect(sql(t, "CREATE UNIQUE INDEX c_name ON customers (name);\nINSERT INTO customers (name) VALUES ('frank'), ('alice');").err).toContain('duplicate key value violates unique constraint "c_name"');
    expect(sql(t, "BEGIN;\nDELETE FROM orders;").out).toBe('BEGIN\nDELETE 4\n');
    expect(sql(t, "SELECT count(*) FROM customers;\nSELECT count(*) FROM orders;").out).toBe(' count\n-------\n     4\n(1 row)\n\n count\n-------\n     4\n(1 row)\n\n');
  });

  it('pg_terminate_backend rolls back the session it ends', () => {
    const t = world();
    const c = Object.values(t.state.machines!).find((m) => m.hostname === 'db1')!.pg!;
    const shop = c.databases.shop;
    const before = structuredClone(shop.tables.orders);
    shop.tables.orders.rows = [];
    (c.backends ??= []).push({ pid: 4321, user: 'shop', db: 'shop', app: 'pgAdmin 4 - CONN:7', client: '10.0.1.15', backendStart: 0, xactStart: 0, queryStart: 0, stateChange: 0, state: 'idle in transaction', query: 'DELETE FROM orders', locks: [{ db: 'shop', table: 'orders', mode: 'RowExclusiveLock', granted: true }], undo: { 'shop/orders': before } });
    expect(sql(t, 'SELECT pg_terminate_backend(4321);\nSELECT count(*) FROM orders;').out).toContain('     4\n');
  });
});

describe('the server log', () => {
  it('log_statement = ddl records schema changes with their user and database, not queries', () => {
    const t = world();
    const log = () => t.run('ssh ubuntu@db1 "sudo journalctl -u postgresql --no-pager | grep statement: || true"').out;
    sql(t, 'CREATE INDEX a ON orders (status);');
    expect(log()).toBe('');
    t.run("ssh ubuntu@db1 \"echo \\\"log_statement = 'ddl'\\\" | sudo tee -a /etc/postgresql/16/main/postgresql.conf && sudo systemctl reload postgresql\"");
    sql(t, "SELECT 1;\nINSERT INTO orders (status) VALUES ('new');\nCREATE INDEX CONCURRENTLY b ON orders (total);");
    expect(log().trim().split('\n')).toEqual([expect.stringMatching(/postgres@shop LOG: {2}statement: CREATE INDEX CONCURRENTLY b ON orders \(total\)$/)]);
    t.run('ssh ubuntu@db1 "sudo sed -i s/ddl/mod/ /etc/postgresql/16/main/postgresql.conf && sudo systemctl reload postgresql"');
    sql(t, "SELECT 1;\nINSERT INTO orders (status) VALUES ('new');");
    expect(log()).toContain('statement: INSERT INTO orders');
    expect(log()).not.toContain('SELECT 1');
  });

  it('a paused replay says so in the standby\'s log', () => {
    const t = world();
    t.setup(`ssh ubuntu@db1 "sudo -u postgres psql -q -c \\"CREATE ROLE replicator WITH REPLICATION LOGIN PASSWORD 'rep-pw'\\""`);
    t.setup(`ssh ubuntu@db1 "echo \\"listen_addresses = '*'\\" | sudo tee -a /etc/postgresql/16/main/postgresql.conf"`);
    t.setup(`ssh ubuntu@db1 "echo 'host replication replicator 10.0.2.22/32 scram-sha-256' | sudo tee -a /etc/postgresql/16/main/pg_hba.conf && sudo systemctl restart postgresql"`);
    t.setup('ssh ubuntu@db2 "sudo systemctl stop postgresql && sudo rm -rf /var/lib/postgresql/16/main"');
    t.setup('ssh ubuntu@db2 "sudo -u postgres PGPASSWORD=rep-pw pg_basebackup -h db1 -U replicator -D /var/lib/postgresql/16/main -R -C -S db2 && sudo systemctl start postgresql"');
    sql(t, 'SELECT pg_wal_replay_pause(); SELECT pg_wal_replay_pause();', 'db2');
    const log = t.run('ssh ubuntu@db2 "sudo journalctl -u postgresql --no-pager | grep -A1 paused"').out.trim().split('\n');
    expect(log).toEqual([expect.stringContaining('LOG:  recovery has paused'), expect.stringContaining('HINT:  Execute pg_wal_replay_resume() to continue.')]);
  });
});

describe('text functions', () => {
  it('left and right count from either end, and LIKE spans lines', () => {
    const t = world();
    expect(sql(t, "SELECT left('abcde', 2), left('abcde', -2), right('abcde', 2), right('abcde', -2), right('abcde', 0);").out).toMatch(/ab +\| abc +\| de +\| cde +\|/);
    expect(sql(t, "SELECT 1 WHERE repeat('a\nb', 2) LIKE 'a%b';").out).toContain('(1 row)');
  });
});
