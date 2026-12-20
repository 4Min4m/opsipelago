/** The XML Jenkins reads and writes for jobs (config.xml), nodes and credentials, in the shapes its CLI and REST API use. */
import type { JenkinsCredential, JenkinsJob, JenkinsNode } from './types';

const esc = (s: string) => s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const unesc = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&apos;/g, "'").replace(/&#xd;/g, '\r').replace(/&#10;/g, '\n').replace(/&amp;/g, '&');

/** The text of the first `<tag>` (any depth), unescaped; null when it isn't there. */
function tag(xml: string, name: string): string | null {
  const m = new RegExp(`<${name}(?:\\s[^>]*)?>([\\s\\S]*?)</${name}>|<${name}(?:\\s[^>]*)?/>`).exec(xml);
  if (!m) return null;
  return unesc(m[1] ?? '');
}

export class XmlError extends Error {}

function wellFormed(xml: string): void {
  const body = xml.replace(/<\?xml[^>]*\?>/, '').replace(/<!--[\s\S]*?-->/g, '').trim();
  if (!body.startsWith('<')) throw new XmlError('org.xml.sax.SAXParseException; lineNumber: 1; columnNumber: 1; Content is not allowed in prolog.');
  const stack: string[] = [];
  const re = /<(\/?)([A-Za-z_][\w.:-]*)([^>]*?)(\/?)>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body))) {
    if (m[4]) continue;
    if (m[1]) {
      const open = stack.pop();
      if (open !== m[2]) throw new XmlError(`org.xml.sax.SAXParseException; The element type "${open}" must be terminated by the matching end-tag "</${open}>".`);
    } else stack.push(m[2]);
  }
  if (stack.length) throw new XmlError('org.xml.sax.SAXParseException; XML document structures must start and end within the same entity.');
}

// ------------------------------------------------------------------ jobs

export function jobXml(job: JenkinsJob): string {
  if (job.type === 'multibranch') {
    return `<?xml version='1.1' encoding='UTF-8'?>
<org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject plugin="workflow-multibranch@795.ve0cb_1f45ca_9a_">
  <description>${esc(job.description ?? '')}</description>
  <sources class="jenkins.branch.MultiBranchProject$BranchSourceList" plugin="branch-api@2.1200.v4b_a_7c0d29d5">
    <data>
      <jenkins.branch.BranchSource>
        <source class="org.jenkinsci.plugins.github_branch_source.GitHubSCMSource" plugin="github-branch-source@1810.v913311241fa_9">
          <id>${job.name}-source</id>
          <repoOwner>${esc(ownerOf(job.repo ?? ''))}</repoOwner>
          <repository>${esc(nameOf(job.repo ?? ''))}</repository>
          <repositoryUrl>${esc(job.repo ?? '')}</repositoryUrl>
          <traits>
            <org.jenkinsci.plugins.github__branch__source.BranchDiscoveryTrait><strategyId>1</strategyId></org.jenkinsci.plugins.github__branch__source.BranchDiscoveryTrait>
            <org.jenkinsci.plugins.github__branch__source.OriginPullRequestDiscoveryTrait><strategyId>2</strategyId></org.jenkinsci.plugins.github__branch__source.OriginPullRequestDiscoveryTrait>
          </traits>
        </source>
      </jenkins.branch.BranchSource>
    </data>
  </sources>
  <factory class="org.jenkinsci.plugins.workflow.multibranch.WorkflowBranchProjectFactory">
    <scriptPath>${esc(job.scriptPath ?? 'Jenkinsfile')}</scriptPath>
  </factory>
</org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject>
`;
  }
  const d = job.definition;
  const def =
    d?.kind === 'scm'
      ? `  <definition class="org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition" plugin="workflow-cps@4018.vf02e01888da_f">
    <scm class="hudson.plugins.git.GitSCM" plugin="git@5.7.0">
      <configVersion>2</configVersion>
      <userRemoteConfigs>
        <hudson.plugins.git.UserRemoteConfig>
          <url>${esc(d.repo)}</url>${d.credentialsId ? `\n          <credentialsId>${esc(d.credentialsId)}</credentialsId>` : ''}
        </hudson.plugins.git.UserRemoteConfig>
      </userRemoteConfigs>
      <branches>
        <hudson.plugins.git.BranchSpec>
          <name>${esc(d.branch)}</name>
        </hudson.plugins.git.BranchSpec>
      </branches>
    </scm>
    <scriptPath>${esc(d.scriptPath)}</scriptPath>
    <lightweight>true</lightweight>
  </definition>`
      : `  <definition class="org.jenkinsci.plugins.workflow.cps.CpsFlowDefinition" plugin="workflow-cps@4018.vf02e01888da_f">
    <script>${esc(d?.script ?? '')}</script>
    <sandbox>true</sandbox>
  </definition>`;
  const params = job.params.length
    ? `
    <hudson.model.ParametersDefinitionProperty>
      <parameterDefinitions>
${job.params.map((p) => `        <${paramClass(p.type)}>\n          <name>${esc(p.name)}</name>\n          <description>${esc(p.description ?? '')}</description>${p.type === 'choice' ? `\n          <choices class="java.util.Arrays$ArrayList"><a class="string-array">${(p.choices ?? []).map((c) => `<string>${esc(c)}</string>`).join('')}</a></choices>` : `\n          <defaultValue>${esc(p.default)}</defaultValue>`}\n        </${paramClass(p.type)}>`).join('\n')}
      </parameterDefinitions>
    </hudson.model.ParametersDefinitionProperty>`
    : '';
  const trig = job.pushTrigger
    ? `
    <org.jenkinsci.plugins.workflow.job.properties.PipelineTriggersJobProperty>
      <triggers>
        <com.cloudbees.jenkins.GitHubPushTrigger plugin="github@1.40.0">
          <spec></spec>
        </com.cloudbees.jenkins.GitHubPushTrigger>
      </triggers>
    </org.jenkinsci.plugins.workflow.job.properties.PipelineTriggersJobProperty>`
    : '';
  return `<?xml version='1.1' encoding='UTF-8'?>
<flow-definition plugin="workflow-job@1468.vcf4f5ee92395">
  <description>${esc(job.description ?? '')}</description>
  <keepDependencies>false</keepDependencies>
  <properties>${params}${trig}
  </properties>
${def}
  <triggers/>
  <disabled>${job.disabled ? 'true' : 'false'}</disabled>
</flow-definition>
`;
}

function paramClass(t: string): string {
  return { string: 'hudson.model.StringParameterDefinition', boolean: 'hudson.model.BooleanParameterDefinition', choice: 'hudson.model.ChoiceParameterDefinition', text: 'hudson.model.TextParameterDefinition', password: 'hudson.model.PasswordParameterDefinition' }[t] ?? 'hudson.model.StringParameterDefinition';
}

const ownerOf = (url: string) => url.replace(/^https?:\/\/[^/]+\//, '').split('/')[0] ?? '';
const nameOf = (url: string) => (url.replace(/^https?:\/\/[^/]+\//, '').split('/')[1] ?? '').replace(/\.git$/, '');

/** Read a config.xml into a job (keeps the builds of `prev`). */
export function parseJobXml(name: string, xml: string, prev?: JenkinsJob): JenkinsJob {
  wellFormed(xml);
  const root = /<([A-Za-z][\w.$-]*)[\s>]/.exec(xml.replace(/<\?xml[^>]*\?>/, ''))?.[1] ?? '';
  const base = { name, params: prev?.params ?? [], builds: prev?.builds ?? [], nextBuild: prev?.nextBuild ?? 1, description: tag(xml, 'description') ?? undefined };
  if (root === 'org.jenkinsci.plugins.workflow.multibranch.WorkflowMultiBranchProject') {
    const url = tag(xml, 'repositoryUrl') ?? (tag(xml, 'repoOwner') && tag(xml, 'repository') ? `https://github.com/${tag(xml, 'repoOwner')}/${tag(xml, 'repository')}.git` : null) ?? tag(xml, 'remote');
    if (!url) throw new XmlError('opsipelago: a multibranch project needs a GitHub branch source (repositoryUrl)');
    return { ...base, type: 'multibranch', repo: url, scriptPath: tag(xml, 'scriptPath') ?? 'Jenkinsfile', branches: prev?.branches ?? {}, indexedAt: prev?.indexedAt, indexLog: prev?.indexLog };
  }
  if (root !== 'flow-definition') throw new XmlError(`opsipelago: only Pipeline and Multibranch Pipeline jobs are simulated (got <${root}>)`);
  const defClass = /<definition class="([^"]+)"/.exec(xml)?.[1];
  let definition: JenkinsJob['definition'];
  if (defClass === 'org.jenkinsci.plugins.workflow.cps.CpsScmFlowDefinition') {
    const url = tag(xml, 'url');
    if (!url) throw new XmlError('opsipelago: the SCM definition needs a repository URL');
    definition = { kind: 'scm', repo: url, branch: tag(xml, 'name') ?? '*/master', scriptPath: tag(xml, 'scriptPath') ?? 'Jenkinsfile', credentialsId: tag(xml, 'credentialsId') ?? undefined };
  } else definition = { kind: 'script', script: tag(xml, 'script') ?? '' };
  return {
    ...base,
    type: 'pipeline',
    definition,
    disabled: tag(xml, 'disabled') === 'true',
    pushTrigger: xml.includes('com.cloudbees.jenkins.GitHubPushTrigger'),
    declaredTriggers: prev?.declaredTriggers,
  };
}

// ------------------------------------------------------------------ nodes

export function nodeXml(n: JenkinsNode): string {
  if (n.name === 'built-in') return `<?xml version="1.1" encoding="UTF-8"?>\n<hudson>\n  <numExecutors>${n.executors}</numExecutors>\n  <mode>NORMAL</mode>\n  <label>${esc(n.labels.join(' '))}</label>\n</hudson>\n`;
  return `<?xml version="1.1" encoding="UTF-8"?>
<slave>
  <name>${esc(n.name)}</name>
  <description></description>
  <remoteFS>${esc(n.remoteFS)}</remoteFS>
  <numExecutors>${n.executors}</numExecutors>
  <mode>NORMAL</mode>
  <retentionStrategy class="hudson.slaves.RetentionStrategy$Always"/>
  <launcher class="hudson.plugins.sshslaves.SSHLauncher" plugin="ssh-slaves@3.1031.v72c6b_883b_869">
    <host>${esc(n.name)}</host>
    <port>22</port>
    <credentialsId>agent-ssh</credentialsId>
  </launcher>
  <label>${esc(n.labels.join(' '))}</label>
  <nodeProperties/>
</slave>
`;
}

export function applyNodeXml(n: JenkinsNode, xml: string): void {
  wellFormed(xml);
  const label = tag(xml, 'label');
  if (label !== null) n.labels = label.split(/\s+/).filter(Boolean);
  const ex = tag(xml, 'numExecutors');
  if (ex !== null) n.executors = Math.max(0, Number(ex) || 0);
  const fs = tag(xml, 'remoteFS');
  if (fs) n.remoteFS = fs;
}

// ------------------------------------------------------------------ credentials

const CRED_CLASS: Record<JenkinsCredential['kind'], string> = {
  secretText: 'org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl',
  usernamePassword: 'com.cloudbees.plugins.credentials.impl.UsernamePasswordCredentialsImpl',
  file: 'org.jenkinsci.plugins.plaincredentials.impl.FileCredentialsImpl',
  sshKey: 'com.cloudbees.jenkins.plugins.sshcredentials.impl.BasicSSHUserPrivateKey',
};

export const CRED_TYPE_NAME: Record<JenkinsCredential['kind'], string> = { secretText: 'Secret text', usernamePassword: 'Username with password', file: 'Secret file', sshKey: 'SSH Username with private key' };

/** As `get-credentials-as-xml` prints it: secrets are never shown. */
export function credentialXml(c: JenkinsCredential): string {
  const cls = CRED_CLASS[c.kind];
  const extra =
    c.kind === 'secretText'
      ? '  <secret>\n    <secret-redacted/>\n  </secret>'
      : c.kind === 'usernamePassword'
        ? `  <username>${esc(c.username)}</username>\n  <password>\n    <secret-redacted/>\n  </password>\n  <usernameSecret>false</usernameSecret>`
        : c.kind === 'file'
          ? `  <fileName>${esc(c.fileName)}</fileName>\n  <secretBytes>\n    <secret-redacted/>\n  </secretBytes>`
          : `  <username>${esc(c.username)}</username>\n  <privateKeySource class="com.cloudbees.jenkins.plugins.sshcredentials.impl.BasicSSHUserPrivateKey$DirectEntryPrivateKeySource">\n    <privateKey>\n      <secret-redacted/>\n    </privateKey>\n  </privateKeySource>`;
  return `<${cls} plugin="credentials@1405.vb_cda_74a_f8974">\n  <scope>GLOBAL</scope>\n  <id>${esc(c.id)}</id>\n  <description>${esc(c.description ?? '')}</description>\n${extra}\n</${cls}>\n`;
}

export function parseCredentialXml(xml: string): JenkinsCredential {
  wellFormed(xml);
  const root = /<([A-Za-z][\w.$-]*)[\s>]/.exec(xml.replace(/<\?xml[^>]*\?>/, ''))?.[1] ?? '';
  const kind = (Object.keys(CRED_CLASS) as JenkinsCredential['kind'][]).find((k) => CRED_CLASS[k] === root);
  const id = tag(xml, 'id');
  if (!kind) throw new XmlError(`opsipelago: credentials of class ${root || '(none)'} are not simulated (use ${Object.values(CRED_CLASS).join(', ')})`);
  if (!id) throw new XmlError('No ID specified. Please specify an ID.');
  const description = tag(xml, 'description') ?? undefined;
  switch (kind) {
    case 'secretText':
      return { kind, id, description, secret: tag(xml, 'secret') ?? '' };
    case 'usernamePassword':
      return { kind, id, description, username: tag(xml, 'username') ?? '', password: tag(xml, 'password') ?? '' };
    case 'file':
      return { kind, id, description, fileName: tag(xml, 'fileName') ?? 'secret', content: atobSafe(tag(xml, 'secretBytes') ?? '') };
    case 'sshKey':
      return { kind, id, description, username: tag(xml, 'username') ?? '', privateKey: tag(xml, 'privateKey') ?? '' };
  }
}

function atobSafe(s: string): string {
  try {
    return atob(s.trim());
  } catch {
    return s;
  }
}
