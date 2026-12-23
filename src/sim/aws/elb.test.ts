import { describe, expect, it } from 'vitest';
import { cloud, network, q, USER_DATA } from './testkit';
import { monthlyRunRate } from './costs';
import { evaluateInfra } from '../../game/infraChecks';

/** Two web servers, a target group, an active ALB with an HTTP listener. */
function stack(opts: { userData?: string; webIngress?: boolean } = {}) {
  const t = cloud();
  const n = network(t);
  if (opts.webIngress === false) t.setup(`aws ec2 revoke-security-group-ingress --group-id ${n.webSg} --protocol tcp --port 80 --source-group ${n.albSg}`);
  t.vfs().writeFile('/home/student/user-data.sh', opts.userData ?? USER_DATA);
  const ids = n.subnets.map((s, i) => q(t, `aws ec2 run-instances --image-id ami-04b70fa74e45c3917 --instance-type t3.micro --subnet-id ${s} --security-group-ids ${n.webSg} --user-data file://user-data.sh --tag-specifications 'ResourceType=instance,Tags=[{Key=Name,Value=web-${i + 1}}]' --query 'Instances[0].InstanceId' --output text`));
  const tg = q(t, `aws elbv2 create-target-group --name web --protocol HTTP --port 80 --vpc-id ${n.vpc} --health-check-interval-seconds 10 --healthy-threshold-count 2 --query 'TargetGroups[0].TargetGroupArn' --output text`);
  const lb = q(t, `aws elbv2 create-load-balancer --name web --subnets ${n.subnets.join(' ')} --security-groups ${n.albSg} --query 'LoadBalancers[0].LoadBalancerArn' --output text`);
  const dns = q(t, `aws elbv2 describe-load-balancers --load-balancer-arns ${lb} --query 'LoadBalancers[0].DNSName' --output text`);
  return { t, ...n, ids, tg, lb, dns };
}

const health = (t: ReturnType<typeof cloud>, tg: string) => q(t, `aws elbv2 describe-target-health --target-group-arn ${tg} --query 'TargetHealthDescriptions[].[TargetHealth.State,TargetHealth.Reason]' --output text`);

describe('elbv2: load balancers', () => {
  it('provisions for two minutes: the DNS name does not resolve until the load balancer is active', () => {
    const s = stack();
    expect(q(s.t, `aws elbv2 describe-load-balancers --names web --query 'LoadBalancers[0].[State.Code,Scheme,Type]' --output text`)).toBe('provisioning\tinternet-facing\tapplication');
    expect(s.dns).toMatch(/^web-\d{10}\.us-east-1\.elb\.amazonaws\.com$/);
    const r = s.t.run(`curl -sS http://${s.dns}/`);
    expect(r.code).toBe(6);
    expect(r.err).toContain('Could not resolve host');
    s.t.setup('aws elbv2 wait load-balancer-available --names web');
    expect(q(s.t, `aws elbv2 describe-load-balancers --names web --query 'LoadBalancers[0].State.Code' --output text`)).toBe('active');
    // Active, but nothing listens on port 80 yet.
    expect(s.t.run(`curl -sS -m 5 http://${s.dns}/`).code).toBe(28);
  });

  it('rejects what AWS rejects', () => {
    const t = cloud();
    const n = network(t);
    const err = (cmd: string) => t.run(cmd).err.trim();
    expect(err(`aws elbv2 create-load-balancer --name web --subnets ${n.subnets[0]}`)).toBe('An error occurred (ValidationError) when calling the CreateLoadBalancer operation: At least two subnets in two different Availability Zones must be specified');
    expect(err(`aws elbv2 create-load-balancer --name -web --subnets ${n.subnets.join(' ')}`)).toContain("cannot begin or end with '-'");
    expect(err(`aws elbv2 create-load-balancer --name web --type network --subnets ${n.subnets.join(' ')}`)).toContain('opsipelago: network load balancers are not simulated');
    t.setup(`aws elbv2 create-load-balancer --name web --subnets ${n.subnets.join(' ')}`);
    expect(err(`aws elbv2 create-load-balancer --name web --subnets ${n.subnets.join(' ')}`)).toContain('(DuplicateLoadBalancerName)');
    expect(err('aws elbv2 describe-load-balancers --names api')).toBe("An error occurred (LoadBalancerNotFound) when calling the DescribeLoadBalancers operation: Load balancers '[api]' not found");
    // A VPC without an internet gateway can't have an internet-facing load balancer.
    const vpc = q(t, 'aws ec2 create-vpc --cidr-block 10.0.0.0/16 --query Vpc.VpcId --output text');
    const a = q(t, `aws ec2 create-subnet --vpc-id ${vpc} --cidr-block 10.0.1.0/24 --availability-zone us-east-1a --query Subnet.SubnetId --output text`);
    const b = q(t, `aws ec2 create-subnet --vpc-id ${vpc} --cidr-block 10.0.2.0/24 --availability-zone us-east-1b --query Subnet.SubnetId --output text`);
    expect(err(`aws elbv2 create-load-balancer --name private --subnets ${a} ${b}`)).toContain(`(InvalidSubnet) when calling the CreateLoadBalancer operation: VPC ${vpc} has no internet gateway`);
    expect(t.run(`aws elbv2 create-load-balancer --name private --scheme internal --subnets ${a} ${b}`).code).toBe(0);
    expect(q(t, 'aws elbv2 describe-load-balancers --names private --query LoadBalancers[0].DNSName --output text')).toMatch(/^internal-private-/);
  });

  it('bills USD 0.0225 an hour and keeps the cost in the ledger after delete', () => {
    const t = cloud();
    const n = network(t);
    const before = monthlyRunRate(t.state.aws!, t.state.clock);
    const lb = q(t, `aws elbv2 create-load-balancer --name web --subnets ${n.subnets.join(' ')} --query LoadBalancers[0].LoadBalancerArn --output text`);
    expect(monthlyRunRate(t.state.aws!, t.state.clock) - before).toBeCloseTo(0.0225 * 730, 2);
    t.setup(`aws elbv2 delete-load-balancer --load-balancer-arn ${lb}`);
    expect(monthlyRunRate(t.state.aws!, t.state.clock)).toBeCloseTo(before, 5);
    expect(t.state.aws!.ledger!.some((c) => c.resource === lb)).toBe(true);
    expect(q(t, 'aws elbv2 describe-load-balancers --query "length(LoadBalancers)"')).toBe('0');
  });
});

describe('elbv2: target health and routing', () => {
  it('round-robins across healthy targets once health checks pass', () => {
    const s = stack();
    s.t.setup(`aws elbv2 register-targets --target-group-arn ${s.tg} --targets ${s.ids.map((i) => `Id=${i}`).join(' ')}`);
    expect(health(s.t, s.tg)).toBe('unused\tTarget.NotInUse\nunused\tTarget.NotInUse');
    s.t.setup(`aws elbv2 create-listener --load-balancer-arn ${s.lb} --protocol HTTP --port 80 --default-actions Type=forward,TargetGroupArn=${s.tg}`);
    expect(health(s.t, s.tg)).toBe('initial\tElb.RegistrationInProgress\ninitial\tElb.RegistrationInProgress');
    s.t.setup('aws elbv2 wait load-balancer-available --names web');
    expect(health(s.t, s.tg)).toBe('initial\tElb.InitialHealthChecking\ninitial\tElb.InitialHealthChecking');
    s.t.setup(`aws elbv2 wait target-in-service --target-group-arn ${s.tg}`);
    expect(health(s.t, s.tg)).toBe('healthy\tNone\nhealthy\tNone');
    const bodies = [1, 2, 3, 4].map(() => q(s.t, `curl -s http://${s.dns}/`));
    expect(new Set(bodies).size).toBe(2);
    expect(bodies[0]).toMatch(/^hello from ip-172-31-/);
    expect(bodies[0]).toBe(bodies[2]);
    expect(evaluateInfra({ type: 'awsLbHttp', name: 'web', contains: 'hello from' }, s.t.state)).toBe(true);
    expect(evaluateInfra({ type: 'awsResource', kind: 'target', where: { targetGroup: 'web', state: 'healthy' }, count: 2 }, s.t.state)).toBe(true);
    expect(evaluateInfra({ type: 'awsResource', kind: 'loadBalancer', where: { name: 'web', state: 'active', listenerPorts: 80 } }, s.t.state)).toBe(true);
  });

  it('targets become healthy during a sleep, with no API calls in between', () => {
    const s = stack();
    s.t.setup(`aws elbv2 create-listener --load-balancer-arn ${s.lb} --protocol HTTP --port 80 --default-actions Type=forward,TargetGroupArn=${s.tg}`, `aws elbv2 register-targets --target-group-arn ${s.tg} --targets ${s.ids.map((i) => 'Id=' + i).join(' ')}`, 'sleep 150');
    expect(health(s.t, s.tg)).toBe('healthy\tNone\nhealthy\tNone');
  });

  it('explains unhealthy targets: security group, missing service, wrong health check path', () => {
    const s = stack({ webIngress: false });
    s.t.setup(`aws elbv2 register-targets --target-group-arn ${s.tg} --targets Id=${s.ids[0]}`, `aws elbv2 create-listener --load-balancer-arn ${s.lb} --protocol HTTP --port 80 --default-actions Type=forward,TargetGroupArn=${s.tg}`, 'aws elbv2 wait load-balancer-available --names web', 'sleep 60');
    expect(health(s.t, s.tg)).toBe('unhealthy\tTarget.Timeout');
    // Fail open: every target is unhealthy, so the load balancer still tries them — and times out.
    expect(s.t.run(`curl -s http://${s.dns}/`).out).toContain('504 Gateway Time-out');
    s.t.setup(`aws ec2 authorize-security-group-ingress --group-id ${s.webSg} --protocol tcp --port 80 --source-group ${s.albSg}`);
    expect(health(s.t, s.tg)).toBe('healthy\tNone');
    s.t.setup(`aws elbv2 modify-target-group --target-group-arn ${s.tg} --health-check-path /health`);
    expect(health(s.t, s.tg)).toBe('unhealthy\tTarget.ResponseCodeMismatch');
    expect(q(s.t, `aws elbv2 describe-target-health --target-group-arn ${s.tg} --query 'TargetHealthDescriptions[0].TargetHealth.Description' --output text`)).toBe('Health checks failed with these codes: [404]');
    s.t.setup(`aws elbv2 modify-target-group --target-group-arn ${s.tg} --health-check-path / --matcher HttpCode=200-399`);
    expect(health(s.t, s.tg)).toBe('healthy\tNone');
  });

  it('a target with nothing listening fails its health checks; the load balancer answers 502', () => {
    const s = stack({ userData: '#!/bin/bash\necho no web server\n' });
    s.t.setup(`aws elbv2 register-targets --target-group-arn ${s.tg} --targets Id=${s.ids[0]}`, `aws elbv2 create-listener --load-balancer-arn ${s.lb} --protocol HTTP --port 80 --default-actions Type=forward,TargetGroupArn=${s.tg}`, 'aws elbv2 wait load-balancer-available --names web', 'sleep 60');
    expect(health(s.t, s.tg)).toBe('unhealthy\tTarget.FailedHealthChecks');
    expect(s.t.run(`curl -s http://${s.dns}/`).out).toContain('502 Bad Gateway');
    expect(s.t.run(`curl -sI http://${s.dns}/`).out).toContain('awselb/2.0');
  });

  it('routes by path with rules and fixed responses; 503 without targets; draining after deregistration', () => {
    const s = stack();
    const listener = q(s.t, `aws elbv2 create-listener --load-balancer-arn ${s.lb} --protocol HTTP --port 80 --default-actions Type=forward,TargetGroupArn=${s.tg} --query 'Listeners[0].ListenerArn' --output text`);
    s.t.setup('aws elbv2 wait load-balancer-available --names web');
    expect(s.t.run(`curl -s -o /dev/null -w '%{http_code}' http://${s.dns}/`).out).toBe('503');
    s.t.setup(`aws elbv2 create-rule --listener-arn ${listener} --priority 10 --conditions Field=path-pattern,Values='/health*' --actions 'Type=fixed-response,FixedResponseConfig={StatusCode=200,ContentType=text/plain,MessageBody=ok}'`);
    expect(q(s.t, `curl -s http://${s.dns}/healthz`)).toBe('ok');
    expect(q(s.t, `aws elbv2 describe-rules --listener-arn ${listener} --query 'Rules[].[Priority,IsDefault]' --output text`)).toBe('10\tFalse\ndefault\tTrue');
    expect(s.t.run(`aws elbv2 create-rule --listener-arn ${listener} --priority 10 --conditions Field=path-pattern,Values=/x --actions Type=forward,TargetGroupArn=${s.tg}`).err).toContain('(PriorityInUse)');
    s.t.setup(`aws elbv2 register-targets --target-group-arn ${s.tg} --targets Id=${s.ids[0]}`, `aws elbv2 wait target-in-service --target-group-arn ${s.tg}`);
    s.t.setup(`aws elbv2 deregister-targets --target-group-arn ${s.tg} --targets Id=${s.ids[0]}`);
    expect(health(s.t, s.tg)).toBe('draining\tTarget.DeregistrationInProgress');
    expect(s.t.run(`curl -s -o /dev/null -w '%{http_code}' http://${s.dns}/`).out).toBe('503');
    s.t.setup('sleep 300');
    expect(health(s.t, s.tg)).toBe('');
  });

  it('rejects what AWS rejects for targets, listeners and target groups', () => {
    const s = stack();
    const err = (cmd: string) => s.t.run(cmd).err.trim();
    s.t.setup(`aws ec2 stop-instances --instance-ids ${s.ids[1]}`);
    expect(err(`aws elbv2 register-targets --target-group-arn ${s.tg} --targets Id=${s.ids[1]}`)).toBe(`An error occurred (InvalidTarget) when calling the RegisterTargets operation: The following targets are not in a running state and cannot be registered: '${s.ids[1]}'`);
    expect(err(`aws elbv2 create-listener --load-balancer-arn ${s.lb} --protocol HTTPS --port 443 --default-actions Type=forward,TargetGroupArn=${s.tg}`)).toContain('(ValidationError) when calling the CreateListener operation: A certificate must be specified for HTTPS listeners');
    s.t.setup(`aws elbv2 create-listener --load-balancer-arn ${s.lb} --protocol HTTP --port 80 --default-actions Type=forward,TargetGroupArn=${s.tg}`);
    expect(err(`aws elbv2 create-listener --load-balancer-arn ${s.lb} --protocol HTTP --port 80 --default-actions Type=forward,TargetGroupArn=${s.tg}`)).toContain('(DuplicateListener)');
    expect(err(`aws elbv2 delete-target-group --target-group-arn ${s.tg}`)).toBe(`An error occurred (ResourceInUse) when calling the DeleteTargetGroup operation: Target group '${s.tg}' is currently in use by a listener or a rule`);
    expect(err(`aws elbv2 modify-target-group --target-group-arn ${s.tg} --health-check-path health`)).toContain("Health check path must begin with a '/' character");
    expect(err(`aws elbv2 create-target-group --name web --protocol HTTP --port 8080 --vpc-id ${s.vpc}`)).toContain('(DuplicateTargetGroupName)');
    // Same settings: the call is idempotent.
    expect(s.t.run(`aws elbv2 create-target-group --name web --protocol HTTP --port 80 --vpc-id ${s.vpc} --health-check-interval-seconds 10 --healthy-threshold-count 2`).code).toBe(0);
    // A security group in use by a load balancer can't be deleted.
    expect(err(`aws ec2 delete-security-group --group-id ${s.albSg}`)).toContain('(DependencyViolation)');
    expect(err('aws elbv2 create-load-balancer')).toContain('the following arguments are required: --name');
  });

  it('an internal load balancer answers instances in the VPC, not the internet', () => {
    const t = cloud();
    const n = network(t);
    const lb = q(t, `aws elbv2 create-load-balancer --name api --scheme internal --subnets ${n.subnets.join(' ')} --security-groups ${n.albSg} --query LoadBalancers[0].LoadBalancerArn --output text`);
    t.setup(`aws elbv2 create-listener --load-balancer-arn ${lb} --port 80 --default-actions 'Type=fixed-response,FixedResponseConfig={StatusCode=200,MessageBody=internal}'`, 'aws elbv2 wait load-balancer-available --names api');
    const dns = q(t, 'aws elbv2 describe-load-balancers --names api --query LoadBalancers[0].DNSName --output text');
    expect(t.run(`curl -s -m 5 http://${dns}/`).code).toBe(28);
    t.setup('aws ec2 create-key-pair --key-name k --query KeyMaterial --output text > k.pem', 'chmod 400 k.pem');
    const ip = q(t, `aws ec2 run-instances --image-id ami-04b70fa74e45c3917 --instance-type t3.micro --key-name k --subnet-id ${n.subnets[0]} --security-group-ids ${n.webSg} --query 'Instances[0].PublicIpAddress' --output text`);
    const sg22 = `aws ec2 authorize-security-group-ingress --group-id ${n.webSg} --protocol tcp --port 22 --cidr 0.0.0.0/0`;
    t.setup(sg22);
    expect(t.run(`ssh -i k.pem -o StrictHostKeyChecking=no ubuntu@${ip} curl -s http://${dns}/`).out).toBe('internal');
  });
});
