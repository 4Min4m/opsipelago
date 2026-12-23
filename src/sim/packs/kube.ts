import { argoCommands } from '../argocd';
import { wireArgoWeb } from '../argocd/web';
import { wireForgeWeb } from '../ci/web/server';
import { wireGitlabWeb } from '../ci/gitlab-web/server';
import { wireHeadlampWeb } from '../headlamp/web';
import { ciCommands, setRunnerShellFactory } from '../ci';
import { createShell } from '../core';
import { helmCommands } from '../helm';
import { kubeCommands, setPodShellFactory } from '../kube';
import { registerPack } from '../registry';
import { wireCertManager } from '../certmanager';
import { wireGatewayApi } from '../gateway';
import { cmctl } from '../certmanager/cmctl';
import { wireKyverno } from '../kyverno';
import { kyverno } from '../kyverno/cli';
import { wireOpenShift } from '../openshift';
import { chroot } from '../openshift/cli/shells';
import { tkn } from '../openshift/tekton/tkn';
import { htpasswd } from '../openshift/htpasswd';
import './docker';
import { kubeView } from '../kube/view';
import { registerView } from '../views';

registerPack('kube', [...kubeCommands, htpasswd, tkn, chroot, ...helmCommands, ...ciCommands, ...argoCommands, cmctl, kyverno]);
wireCertManager();
wireKyverno();
wireGatewayApi();
wireArgoWeb();
wireForgeWeb();
wireGitlabWeb();
wireHeadlampWeb();
wireOpenShift();

// Commands inside pods (shell images, kubectl exec) and on CI runner machines run through the same shell.
setPodShellFactory((state) => createShell(state));
setRunnerShellFactory((state) => createShell(state));
registerView('kube', kubeView);
