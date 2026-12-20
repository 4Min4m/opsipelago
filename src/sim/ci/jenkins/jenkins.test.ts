import { describe, expect, it } from 'vitest';
import '../../../game/packs/all';
import { buildInitialState } from '../../../game/initialState';
import { runCheck } from '../../../game/validators';
import type { Check, InitialStateSpec } from '../../../game/types';
import { findPreset } from '../../../game/sandboxPresets';
import { createShell } from '../../index';
import { branchMatches, compile, formatErrors } from './declarative';
import { labelMatches } from './nodes';

const SHOP = 'https://github.com/acme/shop.git';
const CLI = 'java -jar ~/jenkins-cli.jar';

const BASIC = `pipeline {
  agent { label 'linux' }
  parameters {
    choice(name: 'ENV', choices: ['staging', 'prod'], description: 'Where')
  }
  environment { DEPLOY = credentials('deploy') }
  stages {
    stage('Build') {
      steps {
        sh 'cat status.txt'
      }
    }
    stage('Deploy') {
      when { branch 'main' }
      steps { echo "deploying to \${params.ENV}" }
    }
  }
  post {
    always { echo 'all done' }
    failure { echo 'it failed' }
  }
}
`;

function world(jenkins: InitialStateSpec['jenkins'], files: Record<string, string> = {}, extra: InitialStateSpec = {}) {
  const state = buildInitialState({
    gitHosted: [{ url: SHOP, files: { 'status.txt': 'ok\n', Jenkinsfile: BASIC, ...files } }],
    setup: [`git clone -q ${SHOP}`],
    cwd: '/home/student/shop',
    jenkins,
    ...extra,
  });
  const sh = createShell(state);
  const run = (line: string) => {
    const r = sh.run(line);
    return { out: r.output.filter((o) => o.stream === 'stdout').map((o) => o.text).join(''), err: r.output.filter((o) => o.stream !== 'stdout').map((o) => o.text).join(''), code: r.exitCode };
  };
  const ok = (line: string) => {
    const r = run(line);
    if (r.code !== 0) throw new Error(`${line}\n${r.out}${r.err}`);
    return r;
  };
  const check = (c: Check) => runCheck(c, { state, outputs: [] }).passed;
  return { state, run, ok, check };
}

const AGENT = { name: 'agent-1', labels: ['linux'], node: '20' };
const DEPLOY = { kind: 'usernamePassword' as const, id: 'deploy', username: 'bot', password: 'hunter22' };

describe('declarative compiler', () => {
  it('accepts a valid pipeline', () => {
    const p = compile(BASIC);
    expect('errors' in p).toBe(false);
  });

  it('reports Jenkins’ own validation messages with line, column and caret', () => {
    const src = "pipeline {\n  stages {\n    stage('A') {\n      stepz { echo 'x' }\n    }\n  }\n}\n";
    const r = compile(src);
    if (!('errors' in r)) throw new Error('expected errors');
    const text = formatErrors(r.errors, src).join('\n');
    expect(text).toContain('WorkflowScript: 1: Missing required section "agent" @ line 1, column 1.');
    expect(text).toContain('Unknown stage section "stepz". Starting with version 0.5, steps in a stage must be in a ‘steps’ block.');
    expect(text).toMatch(/\d errors?$/);
  });

  it('checks tool names against the Global Tool Configuration', () => {
    const r = compile("pipeline {\n  agent any\n  tools { nodejs 'node-18' }\n  stages { stage('A') { steps { echo 'x' } } }\n}\n", { 'node-20': '20' });
    if (!('errors' in r)) throw new Error('expected errors');
    expect(r.errors[0].message).toBe('Tool type "nodejs" does not have an install of "node-18" configured - did you mean "node-20"? @ line 3, column 11.'.replace(/ @ line.*/, ''));
  });

  it('matches branches and labels like Jenkins', () => {
    expect(branchMatches('release-*', 'release-1.2')).toBe(true);
    expect(branchMatches('main', 'feature')).toBe(false);
    expect(labelMatches('linux && !windows', ['linux', 'docker'])).toBe(true);
    expect(labelMatches('docker || (arm64 && linux)', ['linux'])).toBe(false);
  });
});

describe('a pipeline build', () => {
  it('runs on an agent by label, skips a when stage, runs post and finishes', () => {
    const w = world({ builtInExecutors: 0, agents: [AGENT], credentials: [DEPLOY], jobs: [{ name: 'shop', repo: SHOP, builds: 1 }] });
    const log = w.ok(`${CLI} console shop`).out;
    expect(log).toContain('Started by user admin\nObtained Jenkinsfile from git https://github.com/acme/shop.git\n[Pipeline] Start of Pipeline\n[Pipeline] node\nRunning on agent-1 in /home/jenkins/agent/workspace/shop');
    expect(log).toContain('[Pipeline] { (Declarative: Checkout SCM)');
    expect(log).toContain('+ cat status.txt\nok\n');
    expect(log).toContain('Stage "Deploy" skipped due to when conditional');
    expect(log).toContain('[Pipeline] { (Declarative: Post Actions)\n[Pipeline] echo\nall done');
    expect(log).not.toContain('it failed');
    expect(log.trimEnd().endsWith('Finished: SUCCESS')).toBe(true);
    expect(w.check({ type: 'jenkinsBuild', job: 'shop', stage: 'Deploy', stageStatus: 'SKIPPED', atHead: true })).toBe(true);
  });

  it('masks credentials and warns about Groovy interpolation of secrets', () => {
    const jf = BASIC.replace("sh 'cat status.txt'", 'sh "echo $DEPLOY_USR ${DEPLOY_PSW}"');
    const w = world({ builtInExecutors: 0, agents: [AGENT], credentials: [DEPLOY], jobs: [{ name: 'shop', repo: SHOP, builds: 1 }] }, { Jenkinsfile: jf });
    const log = w.ok(`${CLI} console shop`).out;
    expect(log).toContain('Masking supported pattern matches of $DEPLOY');
    expect(log).toContain('Warning: A secret was passed to "sh" using Groovy String interpolation, which is insecure.\n\t\t Affected argument(s) used the following variable(s): [DEPLOY_PSW]');
    expect(log).toContain('+ echo bot ****\nbot ****');
    expect(log).not.toContain('hunter22');
  });

  it('fails with a clear message when a credential is missing', () => {
    const w = world({ builtInExecutors: 0, agents: [AGENT], jobs: [{ name: 'shop', repo: SHOP, builds: 1 }] });
    expect(w.ok(`${CLI} console shop`).out).toContain('Finished: FAILURE');
    expect(w.check({ type: 'jenkinsBuild', job: 'shop', result: 'FAILURE' })).toBe(true);
  });

  it('waits for an agent with the label, then runs once one has it', () => {
    const w = world({ builtInExecutors: 0, agents: [{ ...AGENT, labels: ['windows'] }], credentials: [DEPLOY], jobs: [{ name: 'shop', repo: SHOP, builds: 1 }] });
    expect(w.ok(`${CLI} console shop`).out).toContain('Still waiting to schedule task\nThere are no nodes with the label ‘linux’');
    expect(w.ok('curl -s -u admin:$JENKINS_API_TOKEN ${JENKINS_URL}queue/api/json | jq -r ".items[0].why"').out).toBe('There are no nodes with the label ‘linux’\n');
    expect(w.check({ type: 'jenkinsBuild', job: 'shop' })).toBe(false);
    w.ok(`${CLI} get-node agent-1 | sed 's#<label>windows</label>#<label>linux</label>#' > node.xml && ${CLI} update-node agent-1 < node.xml`);
    w.ok('sleep 30');
    expect(w.check({ type: 'jenkinsNode', name: 'agent-1', label: 'linux', online: true })).toBe(true);
    expect(w.check({ type: 'jenkinsBuild', job: 'shop' })).toBe(true);
  });

  it('keeps untracked files in an agent’s workspace between builds', () => {
    const jf = BASIC.replace("sh 'cat status.txt'", "sh 'ls; touch leftover.txt'");
    const w = world({ builtInExecutors: 0, agents: [AGENT], credentials: [DEPLOY], jobs: [{ name: 'shop', repo: SHOP, builds: 1 }] }, { Jenkinsfile: jf });
    expect(w.ok(`${CLI} console shop 1`).out).not.toContain('leftover.txt\nstatus.txt');
    const r = w.ok(`${CLI} build shop -s -v`);
    expect(r.out).toContain('Jenkinsfile\nleftover.txt\nstatus.txt');
    expect(r.out).toContain('Completed shop #2 : SUCCESS');
  });

  it('shows parameters only after the first build read the Jenkinsfile, and checks choices', () => {
    const w = world({ builtInExecutors: 0, agents: [AGENT], credentials: [DEPLOY], jobs: [{ name: 'shop', repo: SHOP }] });
    expect(w.run(`${CLI} build shop -p ENV=prod`).err).toContain('ERROR: shop is not parameterized but the -p option was specified.');
    w.ok(`${CLI} build shop -s`);
    expect(w.check({ type: 'jenkinsJob', job: 'shop', param: 'ENV' })).toBe(true);
    expect(w.run(`${CLI} build shop -p ENV=qa`).err).toContain('ERROR: Illegal choice for parameter ENV: qa');
    expect(w.ok(`${CLI} build shop -s -p ENV=prod`).out).toContain('Completed shop #2 : SUCCESS');
  });

  it('runs parallel branches, docker agents, junit (UNSTABLE), retry and script blocks', () => {
    const script = `pipeline {
  agent none
  stages {
    stage('Checks') {
      parallel {
        stage('Lint') {
          agent { label 'linux' }
          steps { sh 'echo lint' }
        }
        stage('Unit') {
          agent { docker { image 'node:22-alpine' } }
          steps {
            sh 'node --version'
            writeFile file: 'r.xml', text: '<testsuite><testcase name="a"/><testcase name="b"><failure message="x"/></testcase></testsuite>'
            junit 'r.xml'
          }
        }
      }
    }
    stage('Version') {
      agent any
      steps {
        script {
          def v = sh(script: 'echo 1.2.3', returnStdout: true).trim()
          echo "version \${v}"
        }
        retry(2) { sh 'false' }
      }
    }
  }
}
`;
    const w = world({ builtInExecutors: 0, agents: [{ ...AGENT, docker: true }], jobs: [{ name: 'p', script, builds: 1 }] });
    const log = w.ok(`${CLI} console p`).out;
    expect(log).toContain('+ node --version\nv22.');
    expect(log).toContain('version 1.2.3');
    expect(log).toMatch(/ERROR: script returned exit code 1\n(\[Pipeline\] .*\n)*Retrying\n/);
    expect(w.check({ type: 'jenkinsBuild', job: 'p', result: 'FAILURE', stage: 'Checks', stageStatus: 'UNSTABLE' })).toBe(true);
    const stages = JSON.parse(w.ok('curl -s -u admin:$JENKINS_API_TOKEN ${JENKINS_URL}job/p/lastBuild/wfapi/describe').out).stages;
    expect(stages.map((s: { name: string; status: string }) => `${s.name}=${s.status}`)).toEqual(['Checks=UNSTABLE', 'Version=FAILED']);
  });

  it('fails a docker agent on a node without docker, and Groovy errors read like Groovy', () => {
    const script = "pipeline {\n  agent { docker { image 'node:22' } }\n  stages { stage('A') { steps { echo 'x' } } }\n}\n";
    const w = world({ agents: [AGENT], jobs: [{ name: 'd', script, builds: 1 }, { name: 'g', script: "pipeline {\n  agent any\n  stages {\n    stage('A') {\n      steps { echo \"${nope}\" }\n    }\n  }\n}\n", builds: 1 }] });
    expect(w.ok(`${CLI} console d`).out).toMatch(/docker: not found[\s\S]*Finished: FAILURE/);
    expect(w.ok(`${CLI} console g`).out).toContain('groovy.lang.MissingPropertyException: No such property: nope for class: groovy.lang.Binding');
  });
});

describe('triggers and multibranch', () => {
  it('builds a pipeline job on a GitHub push', () => {
    const w = world({ builtInExecutors: 0, agents: [AGENT], credentials: [DEPLOY], jobs: [{ name: 'shop', repo: SHOP, pushTrigger: true }] });
    w.ok('echo fine > status.txt && git commit -qam tweak && git push -q');
    w.ok('sleep 30');
    expect(w.ok(`${CLI} console shop`).out).toContain('Started by GitHub push by student');
    expect(w.check({ type: 'jenkinsBuild', job: 'shop', atHead: true, logContains: 'fine' })).toBe(true);
  });

  it('indexes branches and pull requests and reports commit statuses that branch protection can require', () => {
    const context = 'continuous-integration/jenkins/pr-head';
    const w = world({ builtInExecutors: 0, agents: [AGENT], credentials: [DEPLOY], jobs: [{ name: 'shop', type: 'multibranch', repo: SHOP }] }, {}, { branchProtection: { [SHOP]: { main: { requiredChecks: [context], requiredApprovals: 0 } } } });
    expect(w.ok(`${CLI} list-jobs shop`).out).toBe('main\n');
    w.ok('git checkout -qb bad && echo failing > status.txt && sed -i "s/cat status.txt/grep -q ok status.txt/" Jenkinsfile && git commit -qam bad && git push -q -u origin bad');
    w.ok('gh pr create --fill --base main');
    w.ok('sleep 30');
    expect(w.ok(`${CLI} list-jobs shop`).out).toBe('PR-1\nmain\n');
    const checks = w.run('gh pr checks 1');
    expect(checks.out).toContain(context);
    expect(checks.out).toContain('This commit cannot be built');
    expect(checks.out).toContain('http://jenkins.lab:8080/job/shop/job/PR-1/1/display/redirect');
    expect(w.run('gh pr merge 1 --merge').code).not.toBe(0);
    expect(w.check({ type: 'jenkinsBuild', job: 'shop/PR-1', result: 'FAILURE' })).toBe(true);
    w.ok('echo ok > status.txt && git commit -qam fix && git push -q');
    w.ok('sleep 30');
    expect(w.check({ type: 'jenkinsBuild', job: 'shop/PR-1', minBuilds: 2 })).toBe(true);
    expect(w.check({ type: 'pullRequest', repo: SHOP, number: 1, checks: 'pass' })).toBe(true);
  });
});

describe('the CLI', () => {
  const base = () => world({ builtInExecutors: 0, agents: [AGENT], credentials: [DEPLOY], jobs: [{ name: 'shop', repo: SHOP, builds: 1 }] });

  it('needs a URL and good credentials', () => {
    const w = base();
    expect(w.run('java -version').err).toContain('openjdk version "17.0.13"');
    expect(w.run('java -jar nothere.jar').err).toBe('Error: Unable to access jarfile nothere.jar\n');
    const noUrl = w.run(`JENKINS_URL= ${CLI} list-jobs`);
    expect(noUrl.err).toContain('Neither -s nor the JENKINS_URL env var is specified.');
    expect(noUrl.code).toBe(2);
    expect(w.run(`${CLI} -auth admin:wrong who-am-i`).err).toContain('java.io.IOException: Server returned HTTP response code: 401 for URL: http://jenkins.lab:8080/cli?remoting=false');
    const anon = w.run(`JENKINS_USER_ID= JENKINS_API_TOKEN= ${CLI} list-jobs`);
    expect(anon.err).toContain('ERROR: anonymous is missing the Overall/Read permission');
    expect(anon.code).toBe(6);
    expect(w.ok(`${CLI} -s http://jenkins.lab:8080/ -auth admin:lab-password who-am-i`).out).toBe('Authenticated as: admin\nAuthorities:\n  authenticated\n');
  });

  it('lints Jenkinsfiles', () => {
    const w = base();
    expect(w.ok(`${CLI} declarative-linter < Jenkinsfile`).out).toBe('Jenkinsfile successfully validated.\n');
    const bad = w.run(`echo "pipeline { stages { } }" | ${CLI} declarative-linter`);
    expect(bad.code).toBe(1);
    expect(bad.out).toContain('Errors encountered validating Jenkinsfile:\nWorkflowScript: 1: Missing required section "agent" @ line 1, column 1.');
  });

  it('copies, disables and deletes jobs through config.xml', () => {
    const w = base();
    w.ok(`${CLI} get-job shop > shop.xml && ${CLI} create-job shop-copy < shop.xml`);
    expect(w.ok(`${CLI} list-jobs`).out).toBe('shop\nshop-copy\n');
    expect(w.run(`${CLI} create-job shop < shop.xml`).err).toContain('ERROR:');
    w.ok(`${CLI} disable-job shop-copy`);
    expect(w.check({ type: 'jenkinsJob', job: 'shop-copy', disabled: true })).toBe(true);
    w.ok(`${CLI} delete-job shop-copy`);
    expect(w.check({ type: 'jenkinsJob', job: 'shop-copy', exists: false })).toBe(true);
    expect(w.run(`${CLI} build shpo`).err).toContain('ERROR: No such job ‘shpo’; perhaps you meant ‘shop’?');
  });

  it('manages credentials with secrets redacted', () => {
    const w = base();
    expect(w.ok(`${CLI} list-credentials system::system::jenkins`).out).toContain('deploy');
    const xml = w.ok(`${CLI} get-credentials-as-xml system::system::jenkins _ deploy`).out;
    expect(xml).toContain('<username>bot</username>');
    expect(xml).not.toContain('hunter22');
    w.ok(`cat > token.xml <<'EOF'
<org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl>
  <scope>GLOBAL</scope>
  <id>npm-token</id>
  <description>npm</description>
  <secret>abc123</secret>
</org.jenkinsci.plugins.plaincredentials.impl.StringCredentialsImpl>
EOF`);
    w.ok(`${CLI} create-credentials-by-xml system::system::jenkins _ < token.xml`);
    expect(w.check({ type: 'jenkinsCredential', id: 'npm-token', kind: 'secretText' })).toBe(true);
    w.ok(`${CLI} delete-credentials system::system::jenkins _ npm-token`);
    expect(w.check({ type: 'jenkinsCredential', id: 'npm-token', exists: false })).toBe(true);
  });

  it('takes a node offline so builds wait', () => {
    const w = base();
    w.ok(`${CLI} offline-node agent-1 -m "disk full"`);
    expect(w.check({ type: 'jenkinsNode', name: 'agent-1', online: false })).toBe(true);
    const r = w.run(`${CLI} build shop -s`);
    expect(r.out).toContain('Started shop #2');
    expect(r.err).toContain('waiting for an executor');
    w.ok(`${CLI} online-node agent-1 && sleep 30`);
    expect(w.check({ type: 'jenkinsBuild', job: 'shop', minBuilds: 2 })).toBe(true);
  });
});

describe('the REST API', () => {
  const base = () => world({ builtInExecutors: 0, agents: [AGENT], credentials: [DEPLOY], jobs: [{ name: 'shop', repo: SHOP, builds: 1 }] });

  it('needs a crumb for a password but not for an API token', () => {
    const w = base();
    const url = '${JENKINS_URL}job/shop/buildWithParameters?ENV=prod';
    expect(w.ok(`curl -s -X POST -u admin:lab-password ${url}`).out).toContain('HTTP ERROR 403 No valid crumb was included in the request');
    expect(w.ok(`C=$(curl -s -u admin:lab-password \${JENKINS_URL}crumbIssuer/api/json | jq -r .crumb); curl -s -o /dev/null -w "%{http_code}" -X POST -u admin:lab-password -H "Jenkins-Crumb: $C" ${url}`).out).toBe('201');
    expect(w.ok(`curl -si -X POST -u admin:$JENKINS_API_TOKEN ${url}`).out).toMatch(/^HTTP\/1\.1 201 Created[\s\S]*Location: http:\/\/jenkins\.lab:8080\/queue\/item\/\d+\//);
    expect(w.ok('curl -s -X POST -u admin:$JENKINS_API_TOKEN ${JENKINS_URL}job/shop/build').out).toContain('HTTP ERROR 400 Nothing is submitted');
    expect(w.ok('curl -s -u admin:nope ${JENKINS_URL}api/json').out).toContain('HTTP ERROR 401');
  });

  it('answers job, build and console queries and validates a Jenkinsfile', () => {
    const w = base();
    expect(JSON.parse(w.ok('curl -s -u admin:$JENKINS_API_TOKEN ${JENKINS_URL}job/shop/api/json').out)).toMatchObject({ _class: 'org.jenkinsci.plugins.workflow.job.WorkflowJob', color: 'blue', lastBuild: { number: 1 } });
    expect(JSON.parse(w.ok('curl -s -u admin:$JENKINS_API_TOKEN ${JENKINS_URL}job/shop/1/api/json').out)).toMatchObject({ result: 'SUCCESS', number: 1 });
    expect(w.ok('curl -s -u admin:$JENKINS_API_TOKEN ${JENKINS_URL}job/shop/lastBuild/consoleText').out.trimEnd().endsWith('Finished: SUCCESS')).toBe(true);
    expect(w.ok('curl -s -X POST -u admin:$JENKINS_API_TOKEN --data-urlencode jenkinsfile@Jenkinsfile ${JENKINS_URL}pipeline-model-converter/validate').out).toBe('Jenkinsfile successfully validated.\n');
  });

  it('creates a job from config.xml', () => {
    const w = base();
    w.ok(`${CLI} get-job shop > c.xml`);
    expect(w.ok('curl -s -o /dev/null -w "%{http_code}" -X POST -u admin:$JENKINS_API_TOKEN -H "Content-Type: application/xml" --data-binary @c.xml "${JENKINS_URL}createItem?name=shop2"').out).toBe('200');
    expect(w.check({ type: 'jenkinsJob', job: 'shop2', jobType: 'pipeline', scriptPath: 'Jenkinsfile' })).toBe(true);
  });
});

describe('the jenkins sandbox preset', () => {
  it('starts with green builds and a working deploy job', () => {
    const state = buildInitialState(findPreset('jenkins').spec);
    const sh = createShell(state);
    const out = (l: string) => sh.run(l).output.map((o) => o.text).join('');
    expect(out(`${CLI} list-jobs`)).toBe('deploy\nshop\n');
    expect(out(`${CLI} console shop/main`)).toContain('Would publish shop');
    expect(out(`${CLI} build deploy -s -p ENV=prod -p VERSION=1.2`)).toContain('Completed deploy #2 : SUCCESS');
    expect(out(`${CLI} console deploy`)).toContain('Deploying shop:1.2 to prod with token ****');
  });
});

describe('shell and tool fixes made for Jenkins logs', () => {
  it('traces command substitutions with ++ under set -x', () => {
    const w = base0();
    expect(w.run('set -x; X=$(echo hi); echo $X').err).toBe('++ echo hi\n+ X=hi\n+ echo hi\n');
  });

  it('grep BRE anchors after \\|', () => {
    const w = base0();
    expect(w.run("printf '[P] a\\n > b\\nc\\n' | grep -v '^ >\\|^\\[P\\]'").out).toBe('c\n');
  });

  function base0() {
    const state = buildInitialState({});
    const sh = createShell(state);
    return {
      run: (l: string) => {
        const r = sh.run(l);
        return { out: r.output.filter((o) => o.stream === 'stdout').map((o) => o.text).join(''), err: r.output.filter((o) => o.stream === 'stderr').map((o) => o.text).join('') };
      },
    };
  }
});
