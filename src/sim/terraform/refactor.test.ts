import { describe, expect, it } from 'vitest';
import { makeShell } from '../testing';
import { createAwsState, DEFAULT_KEY } from '../aws/api';
import { evaluateInfra } from '../../game/infraChecks';
import '../../game/packs/all';

/** Step 186: workspaces, moved and import blocks, -refresh-only, -target, state mv of modules. */
function lab(files: Record<string, string>) {
  const t = makeShell();
  t.state.aws = createAwsState();
  t.setup(`aws configure set aws_access_key_id ${DEFAULT_KEY.id}`, `aws configure set aws_secret_access_key ${DEFAULT_KEY.secret}`, 'aws configure set region us-east-1', 'mkdir -p ~/tf');
  const v = t.vfs();
  for (const [p, c] of Object.entries(files)) {
    const full = `/home/student/tf/${p}`;
    v.mkdir(full.replace(/\/[^/]*$/, ''), { parents: true });
    v.writeFile(full, c);
  }
  t.state.cwd = '/home/student/tf';
  return t;
}

const BUCKET = 'resource "aws_s3_bucket" "logs" {\n  bucket = "logs-${terraform.workspace}"\n}\n';

describe('terraform workspaces', () => {
  it('keeps one state per workspace, locally', () => {
    const t = lab({ 'main.tf': BUCKET });
    t.setup('terraform init', 'terraform apply -auto-approve');
    const n = t.run('terraform workspace new staging');
    expect(n.out).toContain('Created and switched to workspace "staging"!');
    expect(t.run('terraform workspace list').out).toBe('  default\n* staging\n\n');
    expect(t.run('terraform workspace show').out).toBe('staging\n');
    expect(t.run('terraform plan').out).toContain('+ bucket                      = "logs-staging"');
    t.setup('terraform apply -auto-approve');
    expect(t.vfs().readFile('/home/student/tf/terraform.tfstate.d/staging/terraform.tfstate')).toContain('logs-staging');
    expect(t.state.aws!.buckets['logs-default'] && t.state.aws!.buckets['logs-staging']).toBeTruthy();
    expect(evaluateInfra({ type: 'tfState', dir: '/home/student/tf', workspace: 'staging', address: 'aws_s3_bucket.logs', attr: 'bucket', equals: 'logs-staging' }, t.state)).toBe(true);
    expect(evaluateInfra({ type: 'tfNoChanges', dir: '/home/student/tf', workspace: 'staging' }, t.state)).toBe(true);

    expect(t.run('terraform workspace delete staging').err).toContain('is your active workspace');
    t.setup('terraform workspace select default');
    expect(t.run('terraform workspace delete staging').err).toContain('is currently tracking the following resource instances:\n  - aws_s3_bucket.logs');
    expect(t.run('terraform workspace delete default').err).toContain("Can't delete default state");
    const sel = t.run('terraform workspace select prod');
    expect(sel.code).toBe(1);
    expect(sel.err).toContain('Workspace "prod" doesn\'t exist.');
    expect(t.run('terraform workspace select -or-create prod').out).toContain('Created and switched to workspace "prod"!');
    expect(t.run('TF_WORKSPACE=staging terraform workspace show').out).toBe('staging\n');
    t.setup('terraform workspace select staging', 'terraform destroy -auto-approve', 'terraform workspace select default');
    expect(t.run('terraform workspace delete staging').out).toBe('Deleted workspace "staging"!\n');
    expect(t.run('terraform workspace list').out).toBe('* default\n  prod\n\n');
  });

  it('keeps workspace states under env:/ in an S3 backend', () => {
    const t = lab({ 'main.tf': 'terraform {\n  backend "s3" {\n    bucket = "tf-state"\n    key    = "app/terraform.tfstate"\n    region = "us-east-1"\n  }\n}\n\n' + BUCKET });
    t.setup('aws s3 mb s3://tf-state', 'terraform init', 'terraform workspace new dev', 'terraform apply -auto-approve');
    expect(Object.keys(t.state.aws!.buckets['tf-state'].objects)).toEqual(['env:/dev/app/terraform.tfstate']);
    expect(t.run('terraform workspace list').out).toBe('  default\n* dev\n\n');
    expect(evaluateInfra({ type: 'tfState', dir: '/home/student/tf', workspace: 'dev', address: 'aws_s3_bucket.logs' }, t.state)).toBe(true);
    expect(evaluateInfra({ type: 'tfState', dir: '/home/student/tf', address: 'aws_s3_bucket.logs' }, t.state)).toBe(false);
  });
});

describe('terraform refactoring', () => {
  it('moved blocks rename in the plan and the state, without replacing', () => {
    const t = lab({ 'main.tf': 'resource "aws_s3_bucket" "logs" {\n  bucket = "app-logs"\n}\n' });
    t.setup('terraform init', 'terraform apply -auto-approve');
    t.vfs().writeFile('/home/student/tf/main.tf', 'resource "aws_s3_bucket" "audit" {\n  bucket = "app-logs"\n}\n\nmoved {\n  from = aws_s3_bucket.logs\n  to   = aws_s3_bucket.audit\n}\n');
    const p = t.run('terraform plan');
    expect(p.out).toContain('# aws_s3_bucket.logs has moved to aws_s3_bucket.audit');
    expect(p.out).toContain('Plan: 0 to add, 0 to change, 0 to destroy.');
    expect(t.run('terraform state list').out).toBe('aws_s3_bucket.logs\n');
    t.setup('terraform apply -auto-approve');
    expect(t.run('terraform state list').out).toBe('aws_s3_bucket.audit\n');
    expect(t.run('terraform plan').out).toContain('No changes.');
  });

  it('moved blocks and state mv move resources into a module and rename modules', () => {
    const mod = { 'modules/store/main.tf': 'variable "name" {\n  type = string\n}\n\nresource "aws_s3_bucket" "this" {\n  bucket = var.name\n}\n' };
    const t = lab({ ...mod, 'main.tf': 'resource "aws_s3_bucket" "data" {\n  bucket = "app-data"\n}\n' });
    t.setup('terraform init', 'terraform apply -auto-approve');
    t.vfs().writeFile('/home/student/tf/main.tf', 'module "data" {\n  source = "./modules/store"\n  name   = "app-data"\n}\n\nmoved {\n  from = aws_s3_bucket.data\n  to   = module.data.aws_s3_bucket.this\n}\n');
    t.setup('terraform init');
    expect(t.run('terraform plan').out).toContain('# aws_s3_bucket.data has moved to module.data.aws_s3_bucket.this');
    t.setup('terraform apply -auto-approve');
    t.vfs().writeFile('/home/student/tf/main.tf', 'module "storage" {\n  source = "./modules/store"\n  name   = "app-data"\n}\n');
    t.setup('terraform init');
    expect(t.run('terraform plan').out).toContain('Plan: 1 to add, 0 to change, 1 to destroy.');
    expect(t.run('terraform state mv module.data module.storage').out).toBe('Move "module.data" to "module.storage"\nSuccessfully moved 1 object(s).\n');
    expect(t.run('terraform plan').out).toContain('No changes.');
    expect(t.run('terraform state mv module.nope module.x').err).toContain('Cannot move module.nope: does not match anything in the current state.');
  });

  it('import blocks adopt existing objects on apply', () => {
    const t = lab({ 'main.tf': 'resource "aws_s3_bucket" "legacy" {\n  bucket = "hand-made"\n}\n\nimport {\n  to = aws_s3_bucket.legacy\n  id = "hand-made"\n}\n' });
    t.setup('aws s3 mb s3://hand-made', 'terraform init');
    const p = t.run('terraform plan');
    expect(p.out).toContain('# aws_s3_bucket.legacy will be imported');
    expect(p.out).toContain('Plan: 1 to import, 0 to add, 0 to change, 0 to destroy.');
    expect(t.run('terraform state list').out).toBe('');
    const a = t.run('terraform apply -auto-approve');
    expect(a.out).toContain('aws_s3_bucket.legacy: Import complete [id=hand-made]');
    expect(a.out).toContain('Apply complete! Resources: 1 imported, 0 added, 0 changed, 0 destroyed.');
    expect(t.run('terraform plan').out).toContain('No changes.');
    t.vfs().writeFile('/home/student/tf/main.tf', 'resource "aws_s3_bucket" "x" {\n  bucket = "nope"\n}\n\nimport {\n  to = aws_s3_bucket.x\n  id = "not-there"\n}\n');
    expect(t.run('terraform plan').err).toContain('Cannot import non-existent remote object');
  });

  it('-refresh-only records drift without changing anything', () => {
    const t = lab({ 'main.tf': 'resource "aws_s3_bucket" "a" {\n  bucket = "aaa-b"\n}\n\nresource "aws_s3_bucket" "b" {\n  bucket = "bbb-b"\n}\n' });
    t.setup('terraform init', 'terraform apply -auto-approve', 'aws s3 rb s3://bbb-b');
    const p = t.run('terraform plan -refresh-only');
    expect(p.out).toContain('# aws_s3_bucket.b has been deleted');
    expect(p.out).toContain('This is a refresh-only plan');
    expect(t.run('terraform plan -refresh-only -detailed-exitcode').code).toBe(2);
    t.setup('terraform apply -refresh-only -auto-approve');
    expect(t.run('terraform state list').out).toBe('aws_s3_bucket.a\n');
    expect(t.state.aws!.buckets['bbb-b']).toBeUndefined();
    expect(t.run('terraform plan -refresh-only').out).toContain('No changes. Your infrastructure still matches the configuration.');
    expect(t.run('terraform plan').out).toContain('Plan: 1 to add, 0 to change, 0 to destroy.');
  });

  it('-target plans and applies one resource and what it needs', () => {
    const t = lab({ 'main.tf': 'resource "aws_s3_bucket" "a" {\n  bucket = "aaa-b"\n}\n\nresource "aws_s3_object" "o" {\n  bucket  = aws_s3_bucket.a.id\n  key     = "x"\n  content = "x"\n}\n\nresource "aws_s3_bucket" "c" {\n  bucket = "ccc-b"\n}\n' });
    t.setup('terraform init');
    const p = t.run('terraform plan -target=aws_s3_object.o');
    expect(p.out).toContain('Plan: 2 to add, 0 to change, 0 to destroy.');
    expect(p.out).toContain('Warning: Resource targeting is in effect');
    const a = t.run('terraform apply -auto-approve -target aws_s3_object.o');
    expect(a.out).toContain('Warning: Applied changes may be incomplete');
    expect(t.run('terraform state list').out).toBe('aws_s3_bucket.a\naws_s3_object.o\n');
    expect(t.run('terraform plan').out).toContain('Plan: 1 to add, 0 to change, 0 to destroy.');
  });
});
