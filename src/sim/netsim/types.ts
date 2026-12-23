/** The simulated network around the machine: interfaces, DNS data and remote hosts. */

export type RecordType = 'A' | 'AAAA' | 'CNAME' | 'MX' | 'TXT' | 'NS' | 'PTR' | 'SOA';

export interface DnsRecord {
  /** Fully qualified, without the trailing dot. */
  name: string;
  type: RecordType;
  value: string;
  ttl: number;
}

export type RemoteService = { kind: 'http'; status?: number; body: string; headers?: Record<string, string> } | { kind: 'tcp' };

export interface RemoteHost {
  ip: string;
  /** Reverse-DNS / display name. */
  name?: string;
  /** Down hosts don't answer at all (ping loss, connect timeouts). */
  up: boolean;
  /** Round-trip time in ms. */
  latency: number;
  /** Intermediate hops for traceroute (IP or "name (ip)"); '*' for a silent hop. */
  hops?: string[];
  /** Open ports. Closed ports refuse connections. */
  services: Record<number, RemoteService>;
}

export interface Route {
  /** "default" or a network in CIDR form. */
  to: string;
  via?: string;
  dev: string;
  proto?: 'static' | 'dhcp' | 'boot';
  metric?: number;
}

export interface NetState {
  /** Addresses (an interface with two addresses has two entries). */
  interfaces: { name: string; ip: string; prefix: number; mac?: string }[];
  /**
   * Routed networks only: the links (an interface without an address is still listed), up or down,
   * and the routing table's non-connected routes. Without `routes` the network is the simple model
   * where every machine is reachable.
   */
  links?: { name: string; up: boolean; mac: string }[];
  routes?: Route[];
  gateway: string;
  /** Nameservers from /etc/resolv.conf (127.0.0.53 = systemd-resolved stub). */
  resolver: string;
  /** Reachable nameservers (for `dig @server`). */
  nameservers: string[];
  records: DnsRecord[];
  remotes: RemoteHost[];
  /** The address the internet reaches this machine at (port forwarding or its own public address). */
  publicIp?: string;
}
