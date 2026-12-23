/**
 * How every simulated console is labelled: the 🌐 Browser's web apps and the visual views above the terminal.
 * Each shows "<name> Console (simulated <product>)", a SIMULATED badge and the line
 * "Simulation for learning. Not affiliated with <owner>." Names describe what the console does, so the
 * product name appears only to say what is being simulated (nominative use). `consoles.test.ts` checks that
 * every registered web app and view has an entry here.
 */
export interface ConsoleLabel {
  /** What the console does, in our own words ("Metrics"). */
  name: string;
  /** The real product it simulates ("Prometheus"). */
  simulates: string;
  /** Who owns that product or its marks, for the footer. */
  owner: string;
}

const CNCF = 'the Cloud Native Computing Foundation';

/** Keyed by web-app id (`registerWebApp`) or view id (`views.ts`). */
export const CONSOLES: Record<string, ConsoleLabel> = {
  // Web apps in the 🌐 Browser
  prometheus: { name: 'Metrics', simulates: 'Prometheus', owner: `the Prometheus project or ${CNCF}` },
  alertmanager: { name: 'Alert Routing', simulates: 'Alertmanager', owner: `the Prometheus project or ${CNCF}` },
  grafana: { name: 'Dashboards', simulates: 'Grafana', owner: 'Grafana Labs' },
  'aws-console': { name: 'Cloud', simulates: 'AWS Management Console', owner: 'Amazon Web Services' },
  argocd: { name: 'GitOps', simulates: 'Argo CD', owner: `the Argo project or ${CNCF}` },
  headlamp: { name: 'Cluster Explorer', simulates: 'Headlamp', owner: `the Headlamp project or ${CNCF}` },
  'openshift-console': { name: 'Container Platform', simulates: 'OpenShift', owner: 'Red Hat' },
  vault: { name: 'Secrets', simulates: 'Vault', owner: 'HashiCorp' },
  forge: { name: 'Code Hosting', simulates: 'GitHub', owner: 'GitHub' },
  gitlab: { name: 'Pipelines', simulates: 'GitLab', owner: 'GitLab Inc.' },
  jenkins: { name: 'Automation Server', simulates: 'Jenkins', owner: 'the Jenkins project or the Continuous Delivery Foundation' },
  pgadmin: { name: 'Database', simulates: 'pgAdmin 4', owner: 'the pgAdmin Development Team or the PostgreSQL Community Association' },
  'kafka-ui': { name: 'Event Streaming', simulates: 'Kafka UI', owner: 'the Kafbat project or the Apache Software Foundation' },
  mlflow: { name: 'Experiment Tracking', simulates: 'MLflow', owner: 'the MLflow project, a Series of LF Projects, LLC' },
  // Views above the terminal
  docker: { name: 'Containers', simulates: 'Docker', owner: 'Docker, Inc.' },
  kube: { name: 'Cluster', simulates: 'Kubernetes', owner: `the Kubernetes project or ${CNCF}` },
  aws: { name: 'Cloud Network', simulates: 'AWS', owner: 'Amazon Web Services' },
  chart: { name: 'Chart', simulates: 'Prometheus queries', owner: `the Prometheus project or ${CNCF}` },
};

/** "Metrics Console (simulated Prometheus)". */
export function consoleTitle(c: ConsoleLabel): string {
  return `${c.name} Console (simulated ${c.simulates})`;
}

/** "Simulation for learning. Not affiliated with Grafana Labs." */
export function consoleFooter(c: ConsoleLabel): string {
  return `Simulation for learning. Not affiliated with ${c.owner}.`;
}
