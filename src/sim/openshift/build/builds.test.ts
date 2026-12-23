import { describe, expect, it } from 'vitest';
import { REG, WEB, world } from '../testing/web';

const WEBSITE = 'http://web-shop.apps.ocp4.example.com';

describe('from Git to a running application', () => {
  it('builds with source-to-image, rolls out and answers', () => {
    const { run } = world();
    const r = run(`oc new-app ${WEB}`);
    expect(r.out).toContain('A source build using source code from https://github.com/shop/web.git will be created');
    expect(r.out).toContain("Build scheduled, use 'oc logs -f buildconfig/web' to track its progress.");
    expect(run('oc get builds').out).toMatch(/web-1 +Source +Git\S* +(New|Pending|Running)/);
    const log = run('oc logs -f bc/web').out;
    expect(log).toContain('Cloning "https://github.com/shop/web.git" ...');
    expect(log).toContain('---> Installing all dependencies');
    expect(log).toContain(`Successfully pushed ${REG}/shop/web@sha256:`);
    expect(log.trimEnd().endsWith('Push successful')).toBe(true);
    run('oc expose svc/web');
    run('sleep 30');
    expect(run('oc get build web-1 --no-headers').out).toMatch(/^web-1 +Source +Git@[0-9a-f]{7} +Complete /);
    expect(run('oc get is web -o jsonpath="{.status.tags[0].tag}"').out).toBe('latest');
    expect(run(`curl -s ${WEBSITE}`).out).toBe('hello from web\n');
    expect(run('oc status').out).toContain('source builds https://github.com/shop/web.git on openshift/nodejs:');
  });

  it('fails a build when a dependency does not exist, and says where to look', () => {
    const { run } = world({ deps: { expres: '^4.0.0' } });
    run(`oc new-app ${WEB}`);
    const log = run('oc logs -f bc/web').out;
    expect(log).toContain("'expres@^4.0.0' is not in this registry.");
    expect(run('oc get build web-1 --no-headers').out).toContain('Failed (GenericBuildFailed)');
    expect(run('oc describe build web-1').out).toContain('Failed (Generic Build failure - check logs for details.)');
    expect(run('oc get pods --no-headers').out).not.toContain('Running');
  });

  it('says when the source or the builder is missing', () => {
    const { run } = world();
    expect(run('oc new-app https://github.com/shop/nothing.git').err).toContain('error: unable to load source repository');
    run(`oc new-build nodejs~${WEB} --name=x`);
    run(`oc patch bc/x --type=merge -p '{"spec":{"source":{"git":{"ref":"nope"}}}}'`);
    run('oc start-build x --wait');
    expect(run('oc get builds --no-headers').out).toContain('Failed (FetchSourceFailed)');
    expect(run('oc start-build nope').err).toBe('Error from server (NotFound): buildconfigs.build.openshift.io "nope" not found\n');
  });
});

describe('starting builds', () => {
  it('runs a post-commit hook, cancels a build, and builds one commit', () => {
    const { run } = world();
    run(`oc new-app ${WEB}`);
    run('oc logs -f bc/web');
    run("oc set build-hook bc/web --post-commit --script='exit 3'");
    expect(run('oc start-build web --wait').err).toContain('error: the build shop/web-2 status is "Failed"');
    expect(run('oc get build web-2 --no-headers').out).toContain('Failed (PostCommitHookFailed)');
    run('oc start-build web');
    run('sleep 3');
    expect(run('oc cancel-build web-3').out).toContain('build.build.openshift.io/web-3 marked for cancellation');
    run('sleep 3');
    expect(run('oc get build web-3 --no-headers').out).toContain('Cancelled (CancelledBuild)');
    run('oc set build-hook bc/web --post-commit --remove');
    const sha = run('oc get build web-1 -o jsonpath="{.spec.revision.git.commit}"').out;
    expect(run(`oc start-build web --commit=${sha} --wait`).code).toBe(0);
  });

  it('takes an uploaded directory for a Docker build, with build arguments and stages', () => {
    const { run } = world({
      home: {
        'app/Dockerfile': 'FROM registry.access.redhat.com/ubi9/nodejs-20:latest AS build\nWORKDIR /src\nCOPY . .\nRUN npm install\n\nFROM registry.access.redhat.com/ubi9/nodejs-20:latest\nARG REV=none\nENV REV=$REV\nCOPY --from=build /src /opt/app-root/src\nEXPOSE 8080\nCMD ["npm", "start"]\n',
        'app/package.json': '{"name":"d","scripts":{"start":"node server.js"},"dependencies":{"express":"^4"}}',
        'app/server.js': "const app = require('express')();\napp.get('/', (q, r) => r.send('built by docker'));\napp.listen(8080);\n",
      },
    });
    run('oc new-build --name=web --binary --strategy=docker');
    const log = run('oc start-build web --from-dir=app --build-arg REV=7 --follow').out;
    expect(log).toContain('[1/2] STEP 2/4: WORKDIR /src');
    expect(log).toContain('Push successful');
    run('oc new-app --image-stream=web --name=web');
    run('oc expose svc/web');
    run('sleep 25');
    expect(run(`curl -s ${WEBSITE}`).out).toBe('built by docker');
    expect(run('oc exec deploy/web -- env').out).toContain('REV=7');
    expect(run('oc start-build web').err).toContain('has no valid source inputs');
  });
});

describe('webhooks', () => {
  it('start a build only with the right secret, for callers who may', () => {
    const { run } = world();
    run(`oc new-app ${WEB}`);
    run('oc logs -f bc/web');
    const secret = run(`oc get bc web -o jsonpath='{.spec.triggers[?(@.type=="Generic")].generic.secret}'`).out;
    const url = (s: string) => `https://api.ocp4.example.com:6443/apis/build.openshift.io/v1/namespaces/shop/buildconfigs/web/webhooks/${s}/generic`;
    expect(run(`curl -X POST ${url(secret)}`).code).toBe(60);
    expect(run(`curl -sk -X POST ${url(secret)}`).out).toContain('User \\"system:anonymous\\" cannot create resource \\"buildconfigs/webhooks\\"');
    run('oc create rolebinding hooks --clusterrole=system:webhook --group=system:unauthenticated');
    expect(run(`curl -sk -X POST ${url('wrong')}`).out).toContain('did not accept your secret');
    expect(run(`curl -sk -X POST ${url(secret)}`).out).toContain('"name": "web-2"');
    expect(run('oc describe build web-2').out).toContain('Generic WebHook');
  });
});

describe('image streams', () => {
  it('promotes an image to another project once its pods may pull it', () => {
    const { run } = world();
    run(`oc new-app ${WEB}`);
    run('oc logs -f bc/web');
    run('oc new-project shop-prod');
    expect(run('oc tag shop/web:latest web:prod').out).toBe('Tag shop-prod/web:prod set to shop/web@sha256:' + /@sha256:([0-9a-f]+)/.exec(run('oc get istag web:latest -n shop -o yaml').out)![1] + '.\n');
    run('oc new-app --image-stream=web:prod --name=web');
    run('sleep 40');
    expect(run('oc get pods --no-headers').out).toMatch(/ImagePullBackOff|ErrImagePull/);
    expect(run('oc policy add-role-to-group system:image-puller system:serviceaccounts:shop-prod -n shop').code).toBe(0);
    run('sleep 200');
    expect(run('oc get pods --no-headers').out).toContain('1/1     Running');
    // A new build in the first project changes nothing here until it is tagged.
    const before = run('oc get deploy web -o jsonpath="{.spec.template.spec.containers[0].image}"').out;
    run('oc start-build web -n shop --wait');
    run('sleep 5');
    expect(run('oc get deploy web -o jsonpath="{.spec.template.spec.containers[0].image}"').out).toBe(before);
    run('oc tag shop/web:latest web:prod');
    run('sleep 5');
    expect(run('oc get deploy web -o jsonpath="{.spec.template.spec.containers[0].image}"').out).not.toBe(before);
  });

  it('imports an outside image, or says why not', () => {
    const { run } = world();
    expect(run('oc import-image hello --from=quay.io/redhattraining/hello-world-nginx:v1.0 --confirm').out).toContain('hello imported');
    expect(run('oc import-image none --from=quay.io/none/such:1 --confirm').all).toMatch(/error|unauthorized|not found/i);
    expect(run('oc tag -d hello:latest').out).toContain('Deleted tag shop/hello:latest.');
  });
});
