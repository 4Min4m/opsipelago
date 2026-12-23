import { enc, Link, Metrics, num, size, State, Table, type Of } from './common';

export function Dashboard({ p, go }: { p: Of<'dashboard'>; go: (t: string) => void }) {
  const online = p.clusters.filter((c) => c.status === 'online').length;
  return (
    <>
      <h1>Dashboard</h1>
      <Metrics
        label="Clusters"
        items={[
          ['Online', `${online} clusters`, 'good'],
          ['Offline', `${p.clusters.length - online} clusters`, p.clusters.length > online ? 'bad' : undefined],
        ]}
      />
      <Table label="Clusters" head={['Cluster name', 'Status', 'Version', 'Brokers count', 'Partitions', 'Topics']} empty={p.clusters.length ? undefined : 'No clusters are configured'}>
        {p.clusters.map((c) => (
          <tr key={c.name}>
            <td>
              <Link go={go} to={`/ui/clusters/${enc(c.name)}/brokers`}>
                {c.name}
              </Link>
            </td>
            <td>
              <State state={c.status} />
            </td>
            <td>{c.version ?? '-'}</td>
            <td>{c.brokerCount ?? '-'}</td>
            <td>{c.onlinePartitionCount ?? '-'}</td>
            <td>{c.topicCount ?? '-'}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}

export function Brokers({ p }: { p: Of<'brokers'> }) {
  const i = p.info;
  const online = i.onlinePartitionCount === i.partitionCount;
  return (
    <>
      <h1>Brokers</h1>
      <Metrics
        label="Uptime"
        items={[
          ['Broker Count', i.brokers.length],
          ['Active Controller', i.activeController ?? 'No Active Controller'],
          ['Version', i.version],
        ]}
      />
      <Metrics
        label="Partitions"
        items={[
          ['Online', `${i.onlinePartitionCount} of ${i.partitionCount}`, online ? undefined : 'bad'],
          ['URP', i.underReplicatedPartitionCount, i.underReplicatedPartitionCount ? 'bad' : 'good'],
          ['In Sync Replicas', `${i.inSyncReplicasCount} of ${i.inSyncReplicasCount + i.outOfSyncReplicasCount}`],
          ['Out Of Sync Replicas', i.outOfSyncReplicasCount, i.outOfSyncReplicasCount ? 'bad' : undefined],
        ]}
      />
      <Table label="Brokers" head={['Broker ID', 'Disk usage', 'Leaders', 'Replicas', 'Port', 'Host']}>
        {i.brokers.map((b) => (
          <tr key={b.id}>
            <td>
              {b.id}
              {b.id === i.activeController && <span className="ku-badge">Active Controller</span>}
            </td>
            <td>{size(b.sizeBytes)}</td>
            <td>{num(b.leaders)}</td>
            <td>{num(b.replicas)}</td>
            <td>{b.port}</td>
            <td>{b.host}</td>
          </tr>
        ))}
      </Table>
    </>
  );
}
