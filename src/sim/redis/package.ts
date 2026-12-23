/** What the Ubuntu package `redis-server` puts on a machine. In the core: apt knows it before the platform pack is loaded. */

export const REDIS_CONF_PATH = '/etc/redis/redis.conf';

/** The directives Ubuntu's redis.conf sets, in its order and sections (the comments are ours). */
export const REDIS_CONF = `# Redis configuration file.
#
# One directive per line: keyword argument1 argument2 ... argumentN
# Memory sizes can be written as 1k, 5gb or 4M: 1kb is 1024 bytes, 1k is 1000 bytes.
# Changes in this file apply when the server starts. CONFIG SET changes a running
# server, and CONFIG REWRITE writes the running settings back to this file.

################################## NETWORK #####################################

# The addresses to listen on. A leading "-" means: no error if it is not available.
bind 127.0.0.1 -::1

# With no password set, refuse clients that don't come from this machine.
protected-mode yes

port 6379
tcp-backlog 511
timeout 0
tcp-keepalive 300

################################# GENERAL #####################################

daemonize yes
pidfile /run/redis/redis-server.pid
loglevel notice
logfile /var/log/redis/redis-server.log
databases 16
always-show-logo no

################################ SNAPSHOTTING  ################################

# save <seconds> <changes> [<seconds> <changes> ...]
#
# Write the dataset to disk (RDB) when this many keys changed in this many seconds.
# The default is: save 3600 1 300 100 60 10000
# save "" turns snapshots off.

stop-writes-on-bgsave-error yes
rdbcompression yes
rdbchecksum yes
dbfilename dump.rdb
dir /var/lib/redis

################################# REPLICATION #################################

# replicaof <masterip> <masterport>
# masterauth <master-password>
replica-serve-stale-data yes
replica-read-only yes
repl-diskless-sync yes
replica-priority 100

################################## SECURITY ###################################

# requirepass <password>

############################## MEMORY MANAGEMENT ################################

# maxmemory <bytes>
#
# The most memory the dataset may use. Not set: no limit.
#
# maxmemory-policy noeviction
#
# What happens to a write when maxmemory is reached:
#   volatile-lru, volatile-lfu, volatile-random, volatile-ttl: evict keys that have a TTL
#   allkeys-lru, allkeys-lfu, allkeys-random: evict any key
#   noeviction: refuse the write with an error

############################## APPEND ONLY MODE ###############################

# Log every write to a file that is replayed at start (AOF).
appendonly no
appendfilename "appendonly.aof"
appenddirname "appendonlydir"
appendfsync everysec
no-appendfsync-on-rewrite no
auto-aof-rewrite-percentage 100
auto-aof-rewrite-min-size 64mb
aof-load-truncated yes
aof-use-rdb-preamble yes

################################## SLOW LOG ###################################

slowlog-log-slower-than 10000
slowlog-max-len 128
`;

export const REDIS_UNIT = `[Unit]
Description=Advanced key-value store
After=network.target
Documentation=http://redis.io/documentation, man:redis-server(1)

[Service]
Type=notify
ExecStart=/usr/bin/redis-server /etc/redis/redis.conf --supervised systemd --daemonize no
PIDFile=/run/redis/redis-server.pid
TimeoutStopSec=0
Restart=always
User=redis
Group=redis
RuntimeDirectory=redis

[Install]
WantedBy=multi-user.target
Alias=redis.service
`;
