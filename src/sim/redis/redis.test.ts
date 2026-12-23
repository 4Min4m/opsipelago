import { describe, expect, it } from 'vitest';
import { buildInitialState } from '../../game/initialState';
import '../../game/packs/platform';
import type { InitialStateSpec as InitialState } from '../../game/types';
import { evaluateRedis } from '../../game/redisChecks';
import { makeShell } from '../testing';
import { human } from './memory';
import { parseConf, rewriteConf } from './config';
import { REDIS_CONF } from './package';

type Seed = NonNullable<InitialState['redis']>[number];
/** app1, cache1 (Redis, seeded) and cache2 (Redis); commands run on cache1. */
function lab(seed: Partial<Seed> = {}, spec: Partial<InitialState> = {}) {
  const t = makeShell(
    buildInitialState({
      machines: [
        { hostname: 'app1', ip: '10.0.2.11', files: { '/etc/shop/cache.env': 'CACHE_TTL=0\n' } },
        { hostname: 'cache1', ip: '10.0.2.31', packages: ['redis-server'] },
        { hostname: 'cache2', ip: '10.0.2.32', packages: ['redis-server'] },
      ],
      redis: [{ host: 'cache1', ...seed }],
      ...spec,
    } as InitialState),
  );
  const world = t.shell.state;
  t.run('ssh ubuntu@cache1');
  const m = world.machines!.cache1;
  return { ...t, world, m, r: (cmd: string) => t.run(`redis-cli ${cmd}`).out };
}

describe('redis-cli formats', () => {
  it('prints replies like the real client on a terminal', () => {
    const { r } = lab();
    expect(r('ping')).toBe('PONG\n');
    expect(r('set greeting "hello world"')).toBe('OK\n');
    expect(r('get greeting')).toBe('"hello world"\n');
    expect(r('get nope')).toBe('(nil)\n');
    expect(r('incr n')).toBe('(integer) 1\n');
    expect(r('lrange nope 0 -1')).toBe('(empty array)\n');
    r('rpush l a b c d e f g h i j');
    expect(r('lrange l 0 -1').split('\n').slice(0, 2)).toEqual([' 1) "a"', ' 2) "b"']);
    expect(r('get')).toBe("(error) ERR wrong number of arguments for 'get' command\n");
    expect(r('foo bar baz')).toBe("(error) ERR unknown command 'foo', with args beginning with: 'bar' 'baz' \n");
    expect(r('get l')).toBe('(error) WRONGTYPE Operation against a key holding the wrong kind of value\n');
    expect(r('role')).toBe('1) "master"\n2) (integer) 0\n3) (empty array)\n');
    expect(r('--csv lrange l 0 1')).toBe('"a","b"\n');
  });

  it('prints raw replies into a pipe and over ssh without a terminal', () => {
    const t = lab();
    t.r('set greeting hello');
    expect(t.run('redis-cli get greeting | cat').out).toBe('hello\n');
    expect(t.run('redis-cli foo | cat').out).toBe("ERR unknown command 'foo', with args beginning with: \n\n");
    t.run('exit');
    expect(t.run('ssh ubuntu@cache1 redis-cli get greeting').out).toBe('hello\n');
    expect(t.run('ssh -t ubuntu@cache1 redis-cli get greeting').out).toBe('"hello"\n');
  });

  it('exit codes, stdin and options', () => {
    const t = lab();
    expect(t.run('redis-cli foo').code).toBe(0);
    expect(t.run('redis-cli -e foo').code).toBe(1);
    expect(t.run('redis-cli -p 7099 ping')).toMatchObject({ code: 1, err: 'Could not connect to Redis at 127.0.0.1:7099: Connection refused\n' });
    expect(t.run('redis-cli -h nohost ping').err).toBe('Could not connect to Redis at nohost:6379: Name or service not known\n');
    expect(t.run("printf 'set a 1\\nset b \"x y\"\\nget b\\n' | redis-cli").out).toBe('OK\nOK\n"x y"\n');
    expect(t.run('printf hello | redis-cli -x set c').out).toBe('OK\n');
    expect(t.r('get c')).toBe('"hello"\n');
    expect(t.r('-n 3 dbsize')).toBe('(integer) 0\n');
    expect(t.r('-n 99 ping')).toBe('PONG\n');
    expect(t.run('redis-cli').err).toContain('opsipelago:');
    expect(t.run('redis-cli --bogus').err).toBe("Unrecognized option or bad number of args for: '--bogus'\n");
    expect(t.run('redis-cli --scan --pattern "[ab]" | sort').out).toBe('a\nb\n');
    expect(t.r('--bigkeys')).toContain('Biggest string found \'"c"\' has 5 bytes');
    expect(t.r('subscribe x')).toContain('opsipelago: SUBSCRIBE is not simulated');
  });
});

describe('expiry', () => {
  it('counts down and removes keys', () => {
    const t = lab();
    t.r('set page v ex 60');
    expect(t.r('ttl page')).toBe('(integer) 59\n');
    t.run('sleep 58');
    expect(t.r('ttl page')).toMatch(/\(integer\) -2/);
    expect(t.r('ttl nope')).toBe('(integer) -2\n');
    t.r('set forever v');
    expect(t.r('ttl forever')).toBe('(integer) -1\n');
    t.r('expire forever 100');
    t.r('set forever again');
    expect(t.r('ttl forever')).toBe('(integer) -1\n');
    expect(t.r('info stats')).toContain('expired_keys:1');
    t.r('hset session:1 user ada cart 3');
    expect(t.r('expire session:1 1800')).toBe('(integer) 1\n');
    expect(t.r('hgetall session:1')).toBe('1) "user"\n2) "ada"\n3) "cart"\n4) "3"\n');
    expect(t.r('info keyspace')).toMatch(/# Keyspace\ndb0:keys=2,expires=1,avg_ttl=\d+\n/);
  });
});

describe('memory limit', () => {
  const pages = { prefix: 'page:', count: 300, size: 10_000 };
  it('noeviction refuses writes, reads still work', () => {
    const t = lab({ config: { maxmemory: '2mb' }, bulk: [pages], commands: [] });
    expect(t.r('set x 1')).toBe("(error) OOM command not allowed when used memory > 'maxmemory'.\n");
    expect(t.r('strlen page:1')).toBe('(integer) 10000\n');
    expect(t.r('del page:1')).toBe('(integer) 1\n');
  });
  it('allkeys-lru evicts the least recently used key, with or without a TTL', () => {
    const t = lab({ bulk: [{ prefix: 'config:', count: 1, size: 20, idle: 9999 }, { ...pages, ttl: 3600 }] });
    t.r('config set maxmemory 2mb maxmemory-policy allkeys-lru');
    expect(t.r('exists config:1')).toBe('(integer) 0\n');
    expect(t.r('info stats')).toMatch(/evicted_keys:[1-9]/);
  });
  it('volatile-lru keeps keys without a TTL, and fails when only those are left', () => {
    const t = lab({ bulk: [{ prefix: 'config:', count: 1, size: 20, idle: 9999 }, { ...pages, ttl: 3600 }] });
    t.r('config set maxmemory 2mb maxmemory-policy volatile-lru');
    expect(t.r('exists config:1')).toBe('(integer) 1\n');
    expect(t.r('set x 1')).toBe('OK\n');
    t.r('config set maxmemory 1');
    expect(t.r('set y 1')).toContain('OOM command not allowed');
  });
  it('an application fills the cache as time passes, reading its TTL from its env file', () => {
    const traffic = [{ prefix: 'page:', count: 5000, size: 10_000, perSecond: 5, from: 'app1', file: '/etc/shop/cache.env', var: 'CACHE_TTL' }];
    const t = lab({ traffic });
    t.run('sleep 100');
    const before = Number(/used_memory:(\d+)/.exec(t.r('info memory'))![1]);
    expect(before).toBeGreaterThan(5_000_000);
    expect(evaluateRedis({ type: 'redisKeys', host: 'cache1', pattern: 'page:*', withoutTtl: true, min: 400 }, t.world)).toBe(true);
    t.run('exit');
    t.run('ssh ubuntu@app1 "sudo sed -i s/=0/=60/ /etc/shop/cache.env"');
    t.run('ssh ubuntu@cache1');
    t.run('redis-cli flushall');
    t.run('sleep 200');
    expect(evaluateRedis({ type: 'redisKeys', host: 'cache1', pattern: 'page:*', withoutTtl: true, max: 0 }, t.world)).toBe(true);
    const n = Number(/\d+/.exec(t.r('dbsize'))![0]);
    expect(n).toBeGreaterThan(280);
    expect(n).toBeLessThan(320);
  });
  it('the kernel kills a server that outgrows the machine, and systemd restarts it from the last snapshot', () => {
    const t = lab({ memory: 1024, commands: ['SET keep me'], bulk: [{ prefix: 'page:', count: 500, size: 1_000_000 }] });
    t.run('redis-cli -r 400 -i 0 ping > /dev/null');
    expect(t.run('free -m').out).toMatch(/Mem: +9\d\d/);
    const big = lab({ memory: 1024, commands: ['SET keep me'], traffic: [{ prefix: 'page:', count: 5000, size: 1_000_000, perSecond: 2 }] });
    big.run('sleep 900');
    const j = big.run('journalctl --no-pager').out;
    expect(j).toMatch(/kernel: Out of memory: Killed process \d+ \(redis-server\)/);
    expect(j).toContain('Scheduled restart job, restart counter is at 1.');
    expect(big.r('get keep')).toBe('"me"\n');
  });
});

describe('persistence', () => {
  it('a clean restart saves a snapshot; kill -9 loses what came after the last one', () => {
    const t = lab();
    t.r('set a 1');
    t.run('sudo systemctl restart redis-server');
    expect(t.r('get a')).toBe('"1"\n');
    expect(t.run('sudo ls /var/lib/redis').out).toContain('dump.rdb');
    t.r('set b 2');
    t.run('sudo pkill -9 redis-server');
    t.run('true');
    expect(t.r('mget a b')).toBe('1) "1"\n2) (nil)\n');
    expect(t.run('journalctl -u redis-server --no-pager').out).toContain('Main process exited, code=killed, status=9/KILL');
    expect(t.run('sudo tail -n 40 /var/log/redis/redis-server.log').out).toContain('* Ready to accept connections');
  });
  it('save "" keeps nothing over a restart', () => {
    const t = lab({ config: { save: '' }, commands: ['SET a 1'] });
    expect(evaluateRedis({ type: 'redisKeys', host: 'cache1', pattern: '*', onDisk: true }, t.world)).toBe(false);
    t.run('sudo systemctl restart redis-server');
    expect(t.r('dbsize')).toBe('(integer) 0\n');
  });
  it('save points write a snapshot in the background', () => {
    const t = lab();
    t.r('set a 1');
    t.run('sleep 3600');
    expect(t.run('sudo cat /var/log/redis/redis-server.log').out).toMatch(/\* 1 changes in 3600 seconds\. Saving\.\.\./);
    expect(t.r('info persistence')).toContain('rdb_changes_since_last_save:0');
  });
  it('the append-only file survives kill -9 with every write, expiry times included', () => {
    const t = lab({ config: { save: '' } });
    t.r('set a 1');
    expect(t.r('config set appendonly yes')).toBe('OK\n');
    t.r('set b 2 ex 500');
    t.r('rpush q x y');
    t.r('lpop q');
    t.r('hset h f 1');
    t.r('incr a');
    t.r('expire a 900');
    t.r('-n 2 set other db');
    expect(t.run('sudo cat /var/lib/redis/appendonlydir/appendonly.aof.manifest').out).toBe('file appendonly.aof.1.base.rdb seq 1 type b\nfile appendonly.aof.1.incr.aof seq 1 type i\n');
    // Not in redis.conf yet: a restart would not read the AOF.
    expect(evaluateRedis({ type: 'redisKeys', host: 'cache1', pattern: '*', onDisk: true }, t.world)).toBe(false);
    expect(t.r('config rewrite')).toBe('OK\n');
    expect(evaluateRedis({ type: 'redisKeys', host: 'cache1', pattern: '*', onDisk: true, min: 4 }, t.world)).toBe(true);
    t.run('sudo pkill -9 redis-server');
    t.run('true');
    expect(t.r('mget a b')).toBe('1) "2"\n2) "2"\n');
    expect(t.r('ttl a')).toMatch(/\(integer\) 8\d\d/);
    expect(t.r('lrange q 0 -1')).toBe('1) "y"\n');
    expect(t.r('-n 2 get other')).toBe('"db"\n');
    expect(t.r('bgrewriteaof')).toBe('Background append only file rewriting started\n');
    expect(t.run('sudo ls /var/lib/redis/appendonlydir').out).toContain('appendonly.aof.2.base.rdb');
  });
  it('appendonly in the file and a restart starts empty: there is no AOF yet', () => {
    const t = lab({ commands: ['SET a 1'] });
    t.run("sudo sed -i 's/^appendonly no/appendonly yes/' /etc/redis/redis.conf");
    t.run('sudo systemctl restart redis-server');
    expect(t.r('dbsize')).toBe('(integer) 0\n');
  });
});

describe('configuration', () => {
  it('CONFIG GET, SET and REWRITE', () => {
    const t = lab();
    expect(t.r('config set maxmemory 100mb')).toBe('OK\n');
    expect(t.r('config get maxmemory')).toBe('1) "maxmemory"\n2) "104857600"\n');
    expect(t.r('config set maxmemory-policy lru')).toMatch(/^\(error\) ERR CONFIG SET failed \(possibly related to argument 'maxmemory-policy'\) - argument\(s\) must be one of the following: volatile-lru, /);
    expect(t.r('config set nosuch 1')).toBe("(error) ERR Unknown option or number of arguments for CONFIG SET - 'nosuch'\n");
    expect(t.r('config set dir /tmp')).toBe("(error) ERR CONFIG SET failed (possibly related to argument 'dir') - can't set protected config\n");
    expect(evaluateRedis({ type: 'redisConfig', host: 'cache1', name: 'maxmemory', values: ['100mb'] }, t.world)).toBe(false);
    t.r('config rewrite');
    expect(evaluateRedis({ type: 'redisConfig', host: 'cache1', name: 'maxmemory', values: ['100mb'] }, t.world)).toBe(true);
    expect(t.run('sudo grep ^maxmemory /etc/redis/redis.conf').out).toBe('maxmemory 100mb\n');
    t.run('sudo systemctl restart redis');
    expect(t.r('config get maxmemory')).toContain('104857600');
  });
  it('a mistake in redis.conf stops the start, with the line', () => {
    const t = lab();
    t.run('echo "maxmemory lots" | sudo tee -a /etc/redis/redis.conf');
    expect(t.run('sudo systemctl restart redis-server').code).toBe(1);
    const j = t.run('journalctl -u redis-server --no-pager').out;
    expect(j).toContain('*** FATAL CONFIG FILE ERROR (Redis 7.0.15) ***');
    expect(j).toContain(">>> 'maxmemory lots'");
    expect(t.run('redis-cli ping').err).toContain('Connection refused');
  });
  it('rewriting the shipped file changes nothing but what was set', () => {
    const { config } = parseConf(REDIS_CONF);
    const again = parseConf(rewriteConf(REDIS_CONF, { ...config, maxmemory: '1048576' }));
    expect(again.error).toBeUndefined();
    expect(again.config).toEqual({ ...config, maxmemory: '1048576' });
    expect(human(917128)).toBe('895.63K');
  });
  it('protected mode, bind and passwords', () => {
    const t = lab();
    t.run('exit');
    expect(t.run('redis-cli -h cache1 ping').err).toContain('Connection refused');
    t.run('ssh ubuntu@cache1 "redis-cli config set bind \'0.0.0.0\'"');
    expect(t.run('redis-cli -h cache1 ping').out).toContain('DENIED Redis is running in protected mode');
    t.run('ssh ubuntu@cache1 "redis-cli config set requirepass s3same"');
    expect(t.run('redis-cli -h cache1 ping').out).toBe('(error) NOAUTH Authentication required.\n');
    expect(t.run('redis-cli -h cache1 -a wrong ping').err).toContain('AUTH failed: WRONGPASS');
    const good = t.run('redis-cli -h cache1 -a s3same ping');
    expect(good.out).toBe('PONG\n');
    expect(good.err).toContain("Warning: Using a password with '-a'");
    expect(t.run('REDISCLI_AUTH=s3same redis-cli -h cache1 ping')).toMatchObject({ out: 'PONG\n', err: '' });
  });
});

describe('replication', () => {
  it('a replica copies, refuses writes, survives its master and can be promoted', () => {
    const t = lab({ config: { bind: '0.0.0.0', 'protected-mode': 'no' }, commands: ['SET a 1'] });
    t.run('exit');
    t.run('ssh ubuntu@cache2');
    expect(t.r('replicaof cache1 6379')).toBe('OK\n');
    expect(t.r('get a')).toBe('"1"\n');
    expect(t.r('set b 1')).toBe("(error) READONLY You can't write against a read only replica.\n");
    expect(t.r('info replication')).toContain('master_link_status:up');
    t.run('exit');
    expect(t.run('ssh ubuntu@cache1 redis-cli info replication').out).toMatch(/connected_slaves:1\nslave0:ip=10\.0\.2\.32,port=6379,state=online/);
    t.run('ssh ubuntu@cache1 "redis-cli set b 2; sudo systemctl stop redis-server"');
    t.run('ssh ubuntu@cache2');
    expect(t.r('info replication')).toContain('master_link_status:down');
    expect(t.r('get b')).toBe('"2"\n');
    t.r('replicaof no one');
    expect(t.r('set c 3')).toBe('OK\n');
  });
});
