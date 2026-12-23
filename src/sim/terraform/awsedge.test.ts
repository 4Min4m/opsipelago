import { describe, expect, it } from 'vitest';
import { cloud } from '../aws/testkit';

const NAME = 'opsi-shop.com';
type T = ReturnType<typeof cloud>;

function tf(main: string) {
  const t = cloud();
  t.state.aws!.route53 = { domains: [{ name: NAME, nameservers: ['ns1.parked-dns.example'], created: 0, expires: t.state.clock + 3e10 }], zones: [], changes: [] };
  t.setup('mkdir infra', 'cd infra');
  write(t, main);
  t.setup('terraform init');
  return t;
}
const write = (t: T, main: string) => t.setup(`cat > main.tf <<'EOF'\nprovider "aws" {\n  region = "us-east-1"\n}\n${main}\nEOF`);
const apply = (t: T) => {
  const r = t.run('terraform apply -auto-approve');
  expect(r.err).toBe('');
  expect(r.code).toBe(0);
  return r.out;
};
const same = (t: T) => expect(t.run('terraform plan').out).toContain('No changes.');

const ZONE = `
resource "aws_route53_zone" "shop" {
  name = "${NAME}"
}

resource "aws_route53domains_registered_domain" "shop" {
  domain_name = "${NAME}"

  dynamic "name_server" {
    for_each = aws_route53_zone.shop.name_servers
    content {
      name = name_server.value
    }
  }
}
`;

const HTTPS = `${ZONE}
data "aws_vpc" "default" {
  default = true
}

data "aws_subnets" "all" {
  filter {
    name   = "vpc-id"
    values = [data.aws_vpc.default.id]
  }
}

resource "aws_security_group" "alb" {
  name   = "alb"
  vpc_id = data.aws_vpc.default.id

  ingress {
    from_port   = 80
    to_port     = 80
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }

  ingress {
    from_port   = 443
    to_port     = 443
    protocol    = "tcp"
    cidr_blocks = ["0.0.0.0/0"]
  }
}

resource "aws_lb" "shop" {
  name            = "shop"
  security_groups = [aws_security_group.alb.id]
  subnets         = data.aws_subnets.all.ids
}

resource "aws_acm_certificate" "shop" {
  domain_name               = "${NAME}"
  subject_alternative_names = ["www.${NAME}"]
  validation_method         = "DNS"

  lifecycle {
    create_before_destroy = true
  }
}

resource "aws_route53_record" "validation" {
  for_each = {
    for o in aws_acm_certificate.shop.domain_validation_options : o.domain_name => {
      name  = o.resource_record_name
      type  = o.resource_record_type
      value = o.resource_record_value
    }
  }

  zone_id         = aws_route53_zone.shop.zone_id
  name            = each.value.name
  type            = each.value.type
  records         = [each.value.value]
  ttl             = 60
  allow_overwrite = true
}

resource "aws_acm_certificate_validation" "shop" {
  certificate_arn         = aws_acm_certificate.shop.arn
  validation_record_fqdns = [for r in aws_route53_record.validation : r.fqdn]

  depends_on = [aws_route53domains_registered_domain.shop]
}

resource "aws_lb_listener" "https" {
  load_balancer_arn = aws_lb.shop.arn
  port              = 443
  protocol          = "HTTPS"
  certificate_arn   = aws_acm_certificate_validation.shop.certificate_arn

  default_action {
    type = "fixed-response"

    fixed_response {
      content_type = "text/plain"
      message_body = "open"
      status_code  = "200"
    }
  }
}

resource "aws_lb_listener" "http" {
  load_balancer_arn = aws_lb.shop.arn
  port              = 80

  default_action {
    type = "redirect"

    redirect {
      port        = "443"
      protocol    = "HTTPS"
      status_code = "HTTP_301"
    }
  }
}

resource "aws_route53_record" "apex" {
  zone_id = aws_route53_zone.shop.zone_id
  name    = "${NAME}"
  type    = "A"

  alias {
    name                   = aws_lb.shop.dns_name
    zone_id                = aws_lb.shop.zone_id
    evaluate_target_health = true
  }
}
`;

describe('Terraform: names and certificates', () => {
  it('zone, delegation, validated certificate, HTTPS listener and redirect in one apply', () => {
    const t = tf(HTTPS);
    const plan = t.run('terraform plan');
    expect(plan.err).toBe('');
    // The records are planned by domain name before the certificate exists.
    expect(plan.out).toContain(`aws_route53_record.validation["www.${NAME}"]`);
    apply(t);
    expect(t.run(`curl -sL http://${NAME}`).out).toBe('open');
    same(t);
    expect(t.run('terraform destroy -auto-approve')).toMatchObject({ code: 0, err: '' });
    expect(t.state.aws!.route53!.zones).toHaveLength(0);
    expect(t.state.aws!.acm!.certs).toHaveLength(0);
    expect(t.state.aws!.route53!.domains).toHaveLength(1);
  });

  it('records: update in place, short names, lookup by data source, import', () => {
    const rec = (ip: string) => `
data "aws_route53_zone" "shop" {
  name = "${NAME}."
}

resource "aws_route53_record" "www" {
  zone_id = data.aws_route53_zone.shop.zone_id
  name    = "www"
  type    = "A"
  ttl     = 300
  records = ["${ip}"]
}

resource "aws_route53_record" "txt" {
  zone_id = data.aws_route53_zone.shop.zone_id
  name    = "${NAME}"
  type    = "TXT"
  ttl     = 300
  records = ["v=spf1 -all"]
}
`;
    const t = tf(rec('192.0.2.1'));
    expect(t.run('terraform plan').err).toContain('no matching Route 53 Hosted Zone found');
    const ns = JSON.parse(t.run(`aws route53 create-hosted-zone --name ${NAME} --caller-reference 1 --query DelegationSet.NameServers`).out) as string[];
    t.setup(`aws route53domains update-domain-nameservers --domain-name ${NAME} --nameservers ${ns.map((n) => `Name=${n}`).join(' ')}`);
    apply(t);
    same(t);
    expect(t.run(`dig +short www.${NAME}`).out).toBe('192.0.2.1\n');
    expect(t.run(`dig +short TXT ${NAME}`).out).toBe('"v=spf1 -all"\n');
    write(t, rec('192.0.2.2'));
    expect(apply(t)).toContain('0 added, 1 changed, 0 destroyed');
    expect(t.run(`dig +short www.${NAME}`).out).toBe('192.0.2.2\n');
    const z = t.state.aws!.route53!.zones[0].id;
    t.setup('terraform state rm aws_route53_record.www');
    expect(t.run('terraform apply -auto-approve').err).toContain('but it already exists');
    expect(t.run(`terraform import aws_route53_record.www ${z}_www.${NAME}_A`).code).toBe(0);
  });

  it('a zone that is not delegated leaves the validation waiting until it times out', () => {
    const t = tf(HTTPS.replace(/resource "aws_route53domains_registered_domain"[\s\S]*?\n}\n/, '').replace(/\n {2}depends_on.*\n/, '\n'));
    const r = t.run('terraform apply -auto-approve');
    expect(r.code).toBe(1);
    expect(r.err).toContain("timeout while waiting for state to become 'ISSUED' (last state: 'PENDING_VALIDATION', timeout: 1h15m0s)");
  });
});

describe('Terraform: keys, encryption and the S3 endpoint', () => {
  const main = (days: number) => `
resource "aws_kms_key" "data" {
  description             = "shop data"
  deletion_window_in_days = ${days}
  enable_key_rotation     = true
}

resource "aws_kms_alias" "data" {
  name          = "alias/shop-data"
  target_key_id = aws_kms_key.data.key_id
}

resource "aws_s3_bucket" "data" {
  bucket = "opsi-data"
}

resource "aws_s3_bucket_server_side_encryption_configuration" "data" {
  bucket = aws_s3_bucket.data.id

  rule {
    bucket_key_enabled = true

    apply_server_side_encryption_by_default {
      sse_algorithm     = "aws:kms"
      kms_master_key_id = aws_kms_key.data.arn
    }
  }
}

resource "aws_vpc" "main" {
  cidr_block = "10.0.0.0/16"
}

resource "aws_route_table" "private" {
  vpc_id = aws_vpc.main.id
}

resource "aws_vpc_endpoint" "s3" {
  vpc_id          = aws_vpc.main.id
  service_name    = "com.amazonaws.us-east-1.s3"
  route_table_ids = [aws_route_table.private.id]
}
`;
  it('creates them, plans no changes, and schedules the key for deletion on destroy', () => {
    const t = tf(main(7));
    apply(t);
    same(t);
    expect(t.run(`aws s3api get-bucket-encryption --bucket opsi-data`).out).toContain('"aws:kms"');
    const key = t.state.aws!.kms!.keys.find((k) => k.manager === 'CUSTOMER')!;
    expect(key.rotation).toBe(true);
    t.setup(`aws kms disable-key-rotation --key-id ${key.id}`);
    expect(t.run('terraform plan').out).toMatch(/enable_key_rotation\s+= false -> true/);
    apply(t);
    same(t);
    expect(t.run('terraform destroy -auto-approve')).toMatchObject({ code: 0, err: '' });
    expect(key.deletion).toBeDefined();
    expect(t.state.aws!.endpoints).toHaveLength(0);
  });

  it('reports the API error when the deletion window is out of range', () => {
    const t = tf(main(3));
    apply(t);
    expect(t.run('terraform destroy -auto-approve').err).toContain('KMS: ScheduleKeyDeletion, https response error StatusCode: 400');
  });
});
