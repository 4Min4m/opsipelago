/** INFO: the server's own report, section by section, in the layout of Redis 7.0.15. */
import type { SimState } from '../state';
import { masterOf, replicasOf } from './host';
import { human } from './memory';
import { aofBytes } from './persist';
import { BASE_MEMORY, usedMemory } from './store';
import type { RedisServer } from './types';

/** Resident memory in bytes: the data, allocator overhead and the program itself. */
export const residentMemory = (s: RedisServer): number => Math.round((usedMemory(s) * 1.03) / 4096) * 4096 + 6_434_816;

const totalMemory = (m: SimState) => (m.perf?.memTotalKb ?? 4_028_520) * 1024;

type Lines = [string, string | number][];

function memory(m: SimState, s: RedisServer): Lines {
  const used = usedMemory(s);
  const peak = Math.max(s.peak, used);
  const rss = residentMemory(s);
  const keys = Object.values(s.dbs).reduce((n, d) => n + Object.keys(d).length, 0);
  const overhead = BASE_MEMORY - 40_000 + keys * 40;
  const max = Number(s.config.maxmemory);
  const data = Math.max(0, used - overhead);
  return [
    ['used_memory', used], ['used_memory_human', human(used)],
    ['used_memory_rss', rss], ['used_memory_rss_human', human(rss)],
    ['used_memory_peak', peak], ['used_memory_peak_human', human(peak)], ['used_memory_peak_perc', `${((used / peak) * 100).toFixed(2)}%`],
    ['used_memory_overhead', overhead], ['used_memory_startup', BASE_MEMORY - 65_392], ['used_memory_dataset', data],
    ['used_memory_dataset_perc', `${((data / (used - BASE_MEMORY + 65_392)) * 100).toFixed(2)}%`],
    ['allocator_allocated', used + 813_656], ['allocator_active', used + 950_000], ['allocator_resident', rss - 1_912_832],
    ['total_system_memory', totalMemory(m)], ['total_system_memory_human', human(totalMemory(m))],
    ['used_memory_lua', 32768], ['used_memory_vm_eval', 32768], ['used_memory_lua_human', '32.00K'], ['used_memory_scripts_eval', 0],
    ['number_of_cached_scripts', 0], ['number_of_functions', 0], ['number_of_libraries', 0],
    ['maxmemory', max], ['maxmemory_human', human(max)], ['maxmemory_policy', s.config['maxmemory-policy']],
    ['mem_fragmentation_ratio', (rss / used).toFixed(2)], ['mem_fragmentation_bytes', rss - used], ['mem_not_counted_for_evict', 0],
    ['mem_replication_backlog', replicasOf(m).length ? 1_048_592 : 0], ['mem_aof_buffer', 0], ['mem_allocator', 'jemalloc-5.3.0'],
    ['active_defrag_running', 0], ['lazyfree_pending_objects', 0], ['lazyfreed_objects', 0],
  ];
}

function replication(m: SimState, s: RedisServer): Lines {
  const out: Lines = [];
  const master = masterOf(s);
  if (master) {
    const up = s.repl.link === 'up';
    out.push(['role', 'slave'], ['master_host', master.host], ['master_port', master.port], ['master_link_status', up ? 'up' : 'down'], ['master_last_io_seconds_ago', up ? 1 : -1], ['master_sync_in_progress', 0]);
    if (!up) out.push(['master_link_down_since_seconds', s.repl.since === undefined ? -1 : Math.floor((m.clock - s.repl.since) / 1000)]);
    out.push(['slave_read_repl_offset', s.repl.offset], ['slave_repl_offset', s.repl.offset], ['slave_priority', s.config['replica-priority']], ['slave_read_only', s.config['replica-read-only'] === 'yes' ? 1 : 0], ['replica_announced', 1]);
  } else out.push(['role', 'master']);
  const replicas = replicasOf(m);
  out.push(['connected_slaves', replicas.length]);
  replicas.forEach((r, i) => out.push([`slave${i}`, `ip=${r.ip},port=${r.port},state=online,offset=${r.server.repl.offset},lag=0`]));
  const active = replicas.length > 0 || !!s.repl.offset;
  out.push(
    ['master_failover_state', 'no-failover'], ['master_replid', s.repl.id], ['master_replid2', s.repl.id2 ?? '0'.repeat(40)],
    ['master_repl_offset', s.repl.offset], ['second_repl_offset', s.repl.id2 ? s.repl.offset + 1 : -1], ['repl_backlog_active', active ? 1 : 0],
    ['repl_backlog_size', s.config['repl-backlog-size']], ['repl_backlog_first_byte_offset', active ? 1 : 0], ['repl_backlog_histlen', active ? s.repl.offset : 0],
  );
  return out;
}

function persistence(m: SimState, s: RedisServer): Lines {
  const aof = s.config.appendonly === 'yes';
  const out: Lines = [
    ['loading', 0], ['async_loading', 0], ['rdb_changes_since_last_save', s.dirty], ['rdb_bgsave_in_progress', 0], ['rdb_last_save_time', Math.floor(s.lastSave / 1000)],
    ['rdb_last_bgsave_status', s.saveFailed ? 'err' : 'ok'], ['rdb_last_bgsave_time_sec', s.saves ? 0 : -1], ['rdb_current_bgsave_time_sec', -1], ['rdb_saves', s.saves],
    ['aof_enabled', aof ? 1 : 0], ['aof_rewrite_in_progress', 0], ['aof_rewrite_scheduled', 0], ['aof_last_rewrite_time_sec', s.aofRewrites ? 0 : -1],
    ['aof_current_rewrite_time_sec', -1], ['aof_last_bgrewrite_status', 'ok'], ['aof_rewrites', s.aofRewrites], ['aof_rewrites_consecutive_failures', 0], ['aof_last_write_status', 'ok'],
  ];
  if (aof) {
    const f = aofBytes(m, s);
    out.push(['aof_current_size', f.total], ['aof_base_size', f.base], ['aof_pending_rewrite', 0], ['aof_buffer_length', 0], ['aof_pending_bio_fsync', 0], ['aof_delayed_fsync', 0]);
  }
  return out;
}

function keyspace(m: SimState, s: RedisServer): Lines {
  return Object.keys(s.dbs).sort((a, b) => Number(a) - Number(b)).flatMap((n): Lines => {
    const list = Object.values(s.dbs[n]);
    if (!list.length) return [];
    const px = list.flatMap((e) => (e.px === undefined ? [] : [e.px - m.clock]));
    return [[`db${n}`, `keys=${list.length},expires=${px.length},avg_ttl=${px.length ? Math.max(0, Math.round(px.reduce((a, b) => a + b, 0) / px.length)) : 0}`]];
  });
}

const SECTIONS: Record<string, [title: string, lines: (m: SimState, s: RedisServer) => Lines]> = {
  server: ['Server', (m, s) => {
    const up = Math.max(0, Math.floor((m.clock - s.startedAt) / 1000));
    return [
      ['redis_version', '7.0.15'], ['redis_git_sha1', '00000000'], ['redis_git_dirty', 0], ['redis_build_id', '9d5b9ad0902a17d6'], ['redis_mode', 'standalone'],
      ['os', 'Linux 6.8.0-1015-aws x86_64'], ['arch_bits', 64], ['monotonic_clock', 'POSIX clock_gettime'], ['multiplexing_api', 'epoll'], ['atomicvar_api', 'c11-builtin'],
      ['gcc_version', '13.2.0'], ['process_id', s.pid], ['process_supervised', 'systemd'], ['run_id', s.runId], ['tcp_port', s.config.port], ['server_time_usec', m.clock * 1000],
      ['uptime_in_seconds', up], ['uptime_in_days', Math.floor(up / 86400)], ['hz', s.config.hz], ['configured_hz', s.config.hz], ['lru_clock', Math.floor(m.clock / 1000) & 0xffffff],
      ['executable', '/usr/bin/redis-server'], ['config_file', '/etc/redis/redis.conf'], ['io_threads_active', 0],
    ];
  }],
  clients: ['Clients', (_m, s) => [
    ['connected_clients', 1 + (s.traffic?.length ?? 0)], ['cluster_connections', 0], ['maxclients', s.config.maxclients], ['client_recent_max_input_buffer', 20480],
    ['client_recent_max_output_buffer', 0], ['blocked_clients', 0], ['tracking_clients', 0], ['clients_in_timeout_table', 0],
  ]],
  memory: ['Memory', memory],
  persistence: ['Persistence', persistence],
  stats: ['Stats', (_m, s) => [
    ['total_connections_received', s.stats.connections], ['total_commands_processed', s.stats.commands],
    ['instantaneous_ops_per_sec', Math.round((s.traffic ?? []).reduce((n, t) => n + t.perSecond, 0))], ['rejected_connections', 0], ['sync_full', s.stats.syncFull],
    ['sync_partial_ok', 0], ['sync_partial_err', 0], ['expired_keys', s.stats.expired], ['evicted_keys', s.stats.evicted], ['evicted_clients', 0],
    ['keyspace_hits', s.stats.hits], ['keyspace_misses', s.stats.misses], ['pubsub_channels', 0], ['pubsub_patterns', 0], ['latest_fork_usec', s.saves ? 412 : 0],
    ['total_forks', s.saves + s.aofRewrites], ['unexpected_error_replies', 0], ['total_error_replies', s.stats.errors],
  ]],
  replication: ['Replication', replication],
  cpu: ['CPU', (m, s) => ((up) => [['used_cpu_sys', (up * 0.0011).toFixed(6)], ['used_cpu_user', (up * 0.0014).toFixed(6)], ['used_cpu_sys_children', '0.000000'], ['used_cpu_user_children', '0.000000']] as Lines)((m.clock - s.startedAt) / 1000)],
  modules: ['Modules', () => []],
  errorstats: ['Errorstats', () => []],
  cluster: ['Cluster', () => [['cluster_enabled', 0]]],
  keyspace: ['Keyspace', keyspace],
};

export function info(m: SimState, s: RedisServer, wanted: string[]): string {
  const ask = wanted.map((w) => w.toLowerCase());
  const all = !ask.length || ask.some((w) => ['default', 'all', 'everything'].includes(w));
  return Object.entries(SECTIONS)
    .filter(([k]) => all || ask.includes(k))
    .map(([, [title, lines]]) => `# ${title}\n${lines(m, s).map(([k, v]) => `${k}:${v}\n`).join('')}`)
    .join('\n');
}
