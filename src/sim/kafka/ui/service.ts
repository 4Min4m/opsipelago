/** Kafbat UI (the maintained "UI for Apache Kafka") as a service: configuration read at start, port 8080. */
import { parse as parseYaml } from 'yaml';
import type { SimState } from '../../state';
import { appStart } from '../../systemd/hooks';
import { Systemd } from '../../systemd/manager';
import { addUser } from '../../users/db';
import { Vfs } from '../../vfs/vfs';

export const KAFKA_UI_VERSION = '1.4.2';
export const KAFKA_UI_CONFIG = '/etc/kafka-ui/config.yml';
const EXE = '/opt/kafka-ui/bin/kafka-ui';

export interface UiCluster {
  name: string;
  servers: string;
  readOnly: boolean;
}
export interface KafkaUiState {
  port: number;
  clusters: UiCluster[];
}

const rootVfs = (s: SimState) => new Vfs(s.fs, { name: 'root', groups: ['root'] }, () => s.clock);

export function uiProcess(state: SimState) {
  return state.processes.find((p) => p.unit === 'kafka-ui.service');
}

type Yaml = { server?: { port?: unknown }; kafka?: { clusters?: unknown } } | null;

appStart['kafka-ui'] = (state) => {
  let doc: Yaml;
  const failed = 'APPLICATION FAILED TO START';
  try {
    doc = parseYaml(rootVfs(state).readFile(KAFKA_UI_CONFIG)) as Yaml;
  } catch (e) {
    return { error: [failed, `Failed to load property source from ${KAFKA_UI_CONFIG}: ${(e as Error).message.split('\n')[0]}`] };
  }
  const list = doc?.kafka?.clusters ?? [];
  if (!Array.isArray(list)) return { error: [failed, 'Failed to bind properties under kafka.clusters: a list is expected'] };
  const clusters: UiCluster[] = [];
  for (const c of list as Record<string, unknown>[]) {
    if (!c?.name) return { error: [failed, 'java.lang.IllegalStateException: Application config isn\'t valid. Cluster names should be provided in case of multiple clusters present'] };
    if (!c.bootstrapServers) return { error: [failed, `java.lang.IllegalStateException: bootstrapServers is not set for cluster ${String(c.name)}`] };
    clusters.push({ name: String(c.name), servers: String(c.bootstrapServers), readOnly: c.readOnly === true });
  }
  const port = Number(doc?.server?.port ?? 8080);
  state.kafkaUi = { port, clusters };
  return { ports: [port], log: [`INFO Started KafkaUiApplication (v${KAFKA_UI_VERSION}), Netty started on port ${port}`] };
};

/** Install Kafbat UI on this machine with one cluster configured, and start it. */
export function installKafkaUi(state: SimState, o: { name: string; servers: string; readOnly?: boolean }): void {
  if (!state.systemd) return;
  if (!state.users.some((u) => u.name === 'kafka-ui')) addUser(state, { name: 'kafka-ui', system: true, home: '/opt/kafka-ui', shell: '/usr/sbin/nologin' });
  const v = rootVfs(state);
  const put = (p: string, text: string, mode = 0o644) => {
    v.mkdir(p.replace(/\/[^/]+$/, ''), { parents: true });
    v.writeFile(p, text);
    v.chmod(p, mode);
  };
  put(EXE, `#!/bin/sh\n# Kafbat UI ${KAFKA_UI_VERSION}\nexec java -Dspring.config.additional-location=${KAFKA_UI_CONFIG} -jar /opt/kafka-ui/api.jar\n`, 0o755);
  put(KAFKA_UI_CONFIG, `server:\n  port: 8080\nkafka:\n  clusters:\n    - name: ${o.name}\n      bootstrapServers: ${o.servers}\n${o.readOnly ? '      readOnly: true\n' : ''}`);
  put('/etc/systemd/system/kafka-ui.service', `[Unit]\nDescription=Kafbat UI for Apache Kafka\nAfter=network-online.target\n\n[Service]\nUser=kafka-ui\nExecStart=${EXE}\nRestart=on-failure\n\n[Install]\nWantedBy=multi-user.target\n`);
  state.systemd.binaries[EXE] = { name: 'kafka-ui', app: 'kafka-ui', listen: 8080 };
  const sd = new Systemd(state);
  sd.daemonReload();
  const u = sd.load('kafka-ui.service');
  if (u) u.runtime.enabled = true;
  sd.start('kafka-ui.service');
}
