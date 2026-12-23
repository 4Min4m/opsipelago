/** On-demand prices (us-east-1, USD) the mock account bills with. */

export const INSTANCE_TYPES: Record<string, { vcpu: number; memMb: number; hourly: number }> = {
  't2.micro': { vcpu: 1, memMb: 1024, hourly: 0.0116 },
  't3.nano': { vcpu: 2, memMb: 512, hourly: 0.0052 },
  't3.micro': { vcpu: 2, memMb: 1024, hourly: 0.0104 },
  't3.small': { vcpu: 2, memMb: 2048, hourly: 0.0208 },
  't3.medium': { vcpu: 2, memMb: 4096, hourly: 0.0416 },
  't3.large': { vcpu: 2, memMb: 8192, hourly: 0.0832 },
  't3.xlarge': { vcpu: 4, memMb: 16384, hourly: 0.1664 },
  'm5.large': { vcpu: 2, memMb: 8192, hourly: 0.096 },
  'm5.xlarge': { vcpu: 4, memMb: 16384, hourly: 0.192 },
  'm5.2xlarge': { vcpu: 8, memMb: 32768, hourly: 0.384 },
  'm5.4xlarge': { vcpu: 16, memMb: 65536, hourly: 0.768 },
  'c5.large': { vcpu: 2, memMb: 4096, hourly: 0.085 },
  'c5.xlarge': { vcpu: 4, memMb: 8192, hourly: 0.17 },
  'r5.large': { vcpu: 2, memMb: 16384, hourly: 0.126 },
};

/** EBS, per GB-month. */
export const EBS_GB_MONTH: Record<string, number> = { gp3: 0.08, gp2: 0.1, io1: 0.125, io2: 0.125, st1: 0.045, sc1: 0.015, standard: 0.05 };

/** Every public IPv4 address (attached or idle), per hour, since February 2024. */
export const PUBLIC_IPV4_HOURLY = 0.005;

/** A NAT gateway, per hour (plus data processed, not simulated). */
export const NAT_HOURLY = 0.045;

/** An Application Load Balancer, per hour (plus LCUs, not simulated). */
export const ALB_HOURLY = 0.0225;

/** A Route 53 hosted zone, per month (first 25 zones). */
export const ZONE_MONTH = 0.5;

/** A customer managed KMS key, per month (AWS managed keys are free). */
export const KMS_KEY_MONTH = 1;

/** S3 Standard, per GB-month. */
export const S3_GB_MONTH = 0.023;

export const HOURS_PER_MONTH = 730;

export const SERVICE = {
  ec2: 'Amazon Elastic Compute Cloud - Compute',
  ebs: 'EC2 - Other',
  ipv4: 'Amazon Virtual Private Cloud',
  s3: 'Amazon Simple Storage Service',
  elb: 'Amazon Elastic Load Balancing',
  route53: 'Amazon Route 53',
  kms: 'AWS Key Management Service',
  rds: 'Amazon Relational Database Service',
} as const;
