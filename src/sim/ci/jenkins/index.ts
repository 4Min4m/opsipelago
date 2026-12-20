/** Jenkins on the simulated network: its HTTP API, the build queue moving with simulated time, push webhooks, the CLI. */
import { registerWebApp } from '../../browser';
import { registerHttpProvider } from '../../net';
import { registerTick } from '../../registry';
import { jenkinsHttp } from './http';
import { settleJenkins } from './jobs';
import { java } from './cli';

export { jenkinsOnPush } from './jobs';

let wired = false;
export function wireJenkins(): void {
  if (wired) return;
  wired = true;
  registerHttpProvider((state, req) => jenkinsHttp(state, req), 4);
  registerTick((state) => settleJenkins(state));
  // The web UI is on the controller's own address (bookmarked once a controller exists).
  registerWebApp({ id: 'jenkins', title: 'Jenkins', icon: '🏗️', homes: (state) => (state.jenkins ? [state.jenkins.url] : []) });
}

export const jenkinsCommands = [java];
