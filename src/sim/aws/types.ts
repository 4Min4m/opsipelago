/** The mock AWS account: plain serializable data, shared by the aws CLI and Terraform's aws provider. */

export type Tags = Record<string, string>;

export interface S3Object {
  body: string;
  modified: number;
  etag: string;
  versionId?: string;
  contentType?: string;
  /** Encrypted with a KMS key (`arn`); otherwise with S3 managed keys (SSE-S3), as S3 always does. */
  kmsKey?: string;
}

export interface Bucket {
  name: string;
  region: string;
  created: number;
  versioning?: 'Enabled' | 'Suspended';
  /** All four Block Public Access settings (new buckets block everything). */
  blockPublic: boolean;
  policy?: string;
  /** Default encryption with KMS (without it: SSE-S3). `key`: as configured (key id, ARN or alias); unset = aws/s3. */
  encryption?: { key?: string; bucketKey?: boolean };
  website?: { index: string; error?: string };
  objects: Record<string, S3Object>;
  /** Older versions when versioning is on: key → newest first. */
  versions?: Record<string, S3Object[]>;
  tags?: Tags;
  /** Billed size when the objects are only notional (seeded big buckets). */
  storedBytes?: number;
}

export interface Vpc { id: string; cidr: string; isDefault: boolean; tags: Tags; region: string; dnsHostnames?: boolean }
export interface Subnet { id: string; vpcId: string; cidr: string; az: string; mapPublicIp: boolean; tags: Tags; region: string }
export interface Igw { id: string; vpcId?: string; tags: Tags; region: string }
/** `dest`: a CIDR block, or a prefix list (`pl-…`) for a gateway VPC endpoint. */
export interface Route { dest: string; target: string }
export interface RouteTable { id: string; vpcId: string; main: boolean; routes: Route[]; subnets: string[]; tags: Tags; region: string }
export interface SgRule { protocol: string; from: number; to: number; cidrs: string[]; groups: string[]; description?: string }
export interface SecurityGroup { id: string; name: string; description: string; vpcId: string; ingress: SgRule[]; egress: SgRule[]; tags: Tags; region: string }
export interface KeyPair { name: string; id: string; fingerprint: string; region: string }

export interface Instance {
  id: string;
  ami: string;
  type: string;
  state: 'pending' | 'running' | 'stopping' | 'stopped' | 'shutting-down' | 'terminated';
  launched: number;
  subnetId: string;
  vpcId: string;
  privateIp: string;
  publicIp?: string;
  keyName?: string;
  sgIds: string[];
  tags: Tags;
  region: string;
  az: string;
  /** Hostname key of the machine in state.machines. */
  machine: string;
  rootVolume: string;
  userData?: string;
  /** Last time it moved to running / stopped (cost reports). */
  since: number;
  /** Launched with an auto-assigned public IP (it gets a new one on every start). */
  autoPublicIp?: boolean;
}

export interface Volume { id: string; size: number; type: string; az: string; state: 'available' | 'in-use'; attachedTo?: string; device?: string; tags: Tags; region: string; created: number; deleteOnTermination?: boolean }
export interface Address { allocationId: string; publicIp: string; instanceId?: string; associationId?: string; tags: Tags; region: string; /** When it started billing. */ allocated?: number }

export interface IamUser { name: string; id: string; arn: string; created: number; /** Allowed actions, e.g. "s3:*", "ec2:Describe*", "*". */ allow: string[]; policies: string[]; /** Console password (login profile). */ login?: LoginProfile }

export interface LoginProfile { password: string; reset: boolean; created: number }

export interface AwsState {
  account: string;
  /** Access keys the account knows: key id → secret and user. */
  keys: Record<string, { secret: string; user: string; status?: 'Active' | 'Inactive'; created?: number }>;
  users: Record<string, IamUser>;
  buckets: Record<string, Bucket>;
  vpcs: Vpc[];
  subnets: Subnet[];
  igws: Igw[];
  routeTables: RouteTable[];
  securityGroups: SecurityGroup[];
  keyPairs: KeyPair[];
  instances: Instance[];
  volumes: Volume[];
  addresses: Address[];
  /** Usage of resources that stopped or were deleted (Cost Explorer still reports it). */
  ledger?: import('./costs').Charge[];
  /** AWS Budgets. */
  budgets?: Budget[];
  /** AMIs created in this account (Packer, create-image). */
  images?: import('./images').CustomImage[];
  /** NAT gateways (`vpc.ts`). */
  natGateways?: import('./vpc').NatGateway[];
  /** IAM policies, roles and role sessions (`iam.ts`; created on first use). */
  iam?: import('./iam').IamState;
  /** Elastic Load Balancing v2: load balancers, target groups, listeners (`elb.ts`). */
  elb?: import('./elb').ElbState;
  /** Route 53 hosted zones and registered domains (`route53.ts`). */
  route53?: import('./route53').Route53State;
  /** ACM certificates (`acm.ts`). */
  acm?: import('./acm').AcmState;
  /** KMS keys and aliases (`kms.ts`). */
  kms?: import('./kms').KmsState;
  /** Gateway VPC endpoints (`endpoints.ts`). */
  endpoints?: import('./endpoints').VpcEndpoint[];
  /** RDS: DB subnet groups, DB instances (PostgreSQL machines) and snapshots. */
  rds?: import('./rds').RdsState;
  /** CloudWatch metrics and alarms. */
  cw?: import('./metrics').CwState;
  /** SNS topics and subscriptions. */
  sns?: import('./sns').SnsState;
  /** CloudWatch Logs log groups. */
  logs?: import('./logs').LogsState;
  /** Lambda functions. */
  lambda?: import('./lambda').LambdaState;
  /** EventBridge rules. */
  events?: import('./events').EventsState;
  /** Counter for request/message ids (see ids.ts). */
  uidSeq?: number;
  /** EC2 launch templates (`asg.ts`). */
  launchTemplates?: import('./asg').LaunchTemplate[];
  /** Auto Scaling groups (`asg.ts`). */
  asgs?: import('./asg').AutoScalingGroup[];
  /**
   * Simulated CPU demand per Auto Scaling group (its name → percent of one instance, e.g. 260 = 2.6
   * instances busy). Spread over the group's InService instances; drives target-tracking policies.
   */
  demand?: Record<string, number>;
  /** When the Auto Scaling controller last looked (it replays the time since in steps). */
  asgClock?: number;
  /** AWS Management Console: sign-in sessions (`console/`). */
  console?: import('./console/session').ConsoleState;
  /** Counter for deterministic ids. */
  seq: number;
  /** API calls made (service:Operation), for validators. */
  calls: string[];
}

export interface Budget {
  name: string;
  limit: number;
  unit: string;
  timeUnit: 'MONTHLY' | 'QUARTERLY' | 'ANNUALLY' | 'DAILY';
  created: number;
  notifications: { threshold: number; type: string; email?: string }[];
}
