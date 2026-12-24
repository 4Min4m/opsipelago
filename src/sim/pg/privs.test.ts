import { describe, expect, it } from 'vitest';
import '../../game/packs/platform';
import { buildInitialState } from '../../game/initialState';
import { makeShell } from '../testing';

function world() {
  const t = makeShell(
    buildInitialState({
      machines: [{ hostname: 'db1', ip: '10.0.2.21', packages: ['postgresql'] }],
      postgres: [
        { host: 'db1', sql: 'CREATE ROLE staff; CREATE ROLE anna LOGIN; CREATE DATABASE shop;' },
        { host: 'db1', db: 'shop', sql: "CREATE TABLE orders (number text, status text);\nINSERT INTO orders VALUES ('HK-1', 'sent');\nGRANT SELECT, UPDATE ON orders TO staff;" },
      ],
    }),
  );
  t.setup('ssh ubuntu@db1 true 2>/dev/null; true');
  return t;
}
const sql = (s: string, as = '') => `ssh ubuntu@db1 "sudo -u postgres psql shop -At ${as ? `-c 'SET ROLE ${as}'` : ''} -c \\"${s}\\""`;

describe('roles and privileges', () => {
  it('a member has the rights of its group until the membership ends', () => {
    const t = world();
    t.setup('ssh ubuntu@db1 "sudo useradd -m anna"');
    const asAnna = (s: string) => t.run(`ssh ubuntu@db1 "sudo -u anna psql shop -At -c \\"${s}\\""`);
    expect(asAnna('SELECT status FROM orders').err).toBe('ERROR:  permission denied for table orders\n');
    expect(t.run(sql('GRANT staff TO anna')).out).toBe('GRANT ROLE\n');
    expect(asAnna('SELECT status FROM orders').out).toBe('sent\n');
    expect(asAnna('DELETE FROM orders').err).toBe('ERROR:  permission denied for table orders\n');
    expect(t.run(sql('GRANT staff TO anna')).err).toBe('NOTICE:  role "anna" has already been granted membership in role "staff" by role "postgres"\n');
    expect(t.run(sql('GRANT anna TO staff')).err).toBe('ERROR:  role "anna" is a member of role "staff"\n');
    expect(t.run('ssh ubuntu@db1 "sudo -u postgres psql -c \'\\drg\'"').out).toContain(' anna      | staff     | INHERIT, SET | postgres');
    expect(t.run(sql('REVOKE staff FROM anna')).out).toBe('REVOKE ROLE\n');
    expect(asAnna('SELECT status FROM orders').err).toBe('ERROR:  permission denied for table orders\n');
  });

  it('\\dp prints the privileges, and a role that still has some cannot be dropped', () => {
    const t = world();
    expect(t.run('ssh ubuntu@db1 "sudo -u postgres psql shop -c \'\\dp\'"').out).toBe(
      '                                 Access privileges\n Schema |  Name  | Type  |     Access privileges     | Column privileges | Policies\n--------+--------+-------+---------------------------+-------------------+----------\n public | orders | table | postgres=arwdDxt/postgres+|                   |\n        |        |       | staff=rw/postgres         |                   |\n(1 row)\n\n',
    );
    expect(t.run(sql('DROP ROLE staff')).err).toBe('ERROR:  role "staff" cannot be dropped because some objects depend on it\nDETAIL:  privileges for table orders\n');
    expect(t.run(sql('REVOKE ALL ON orders FROM staff')).out).toBe('REVOKE\n');
    expect(t.run(sql('DROP ROLE staff')).out).toBe('DROP ROLE\n');
  });

  it('says what is not simulated instead of blaming the SQL', () => {
    const t = world();
    expect(t.run(sql('CREATE VIEW v AS SELECT 1')).err).toContain('CREATE VIEW is not simulated');
    expect(t.run(sql('GRANT SELECT (number) ON orders TO staff')).err).toContain('privileges on single columns are not simulated');
    expect(t.run(sql('GRANT pg_read_all_data TO staff')).err).toContain('pg_read_all_data is not simulated');
  });
});

describe('psql variables', () => {
  const run = (stdin: string, flags = '') => world().run(`ssh ubuntu@db1 "sudo -u postgres psql shop -At ${flags}" <<'EOF'\n${stdin}\nEOF`);

  it("puts -v values in as text, name or plain, and leaves casts and quoted text alone", () => {
    expect(run("SELECT status FROM orders WHERE number = :'n';", '-v n=HK-1').out).toBe('sent\n');
    expect(run('SELECT :"c" FROM orders LIMIT :l;', '-v c=status -v l=1').out).toBe('sent\n');
    expect(run("SELECT ':n', '7'::integer;", '-v n=HK-1').out).toBe(':n|7\n');
    expect(run("\\set n HK-1\nSELECT status FROM orders WHERE number = :'n';").out).toBe('sent\n');
  });

  it('a quoted variable cannot leave its quotes', () => {
    const t = world();
    expect(t.run(`ssh ubuntu@db1 "sudo -u postgres psql shop -At -v \\"n=x' OR '1'='1\\"" <<< "SELECT status FROM orders WHERE number = :'n'"`).out).toBe('');
  });
});
