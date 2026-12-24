/**
 * Roadmaps (roles): the top level of the catalog. A roadmap (DevOps Engineer, ML Engineer...) has
 * tracks, tracks have branches, and each branch holds lessons. Lessons form one shared library: a
 * branch holds the lessons of its own folder (`src/content/<roadmap>/`) whose `branch` is its id, or
 * lists lessons from anywhere in the library by id (`lessons`), so a new role reuses existing
 * lessons instead of copying them. Progress is shared by every role (`src/game/library.ts`).
 */

export type RoadmapId = 'devops' | 'sre' | 'platform' | 'cloud' | 'linux' | 'devsecops' | 'dbre' | 'openshift' | 'ml-engineer' | 'ai-engineer' | 'junior';

export interface Track {
  id: string;
  title: string;
  /* Its description is in `trackTexts.ts` (step 188), off the first load. */
}

export interface Branch {
  id: string;
  title: string;
  icon: string;
  track: string;
  /**
   * Lessons from the shared library shown in this branch, by id, in order. Without it the branch
   * holds the lessons of the roadmap's own folder whose `branch` is this id.
   */
  lessons?: string[];
}

export interface Roadmap {
  id: RoadmapId;
  title: string;
  icon: string;
  description: string;
  tracks: Track[];
  branches: Branch[];
  /** Capstone projects borrowed from other roadmaps' folders, by id (its own folder's come first). */
  capstones?: string[];
  /** Practice exams (`src/game/exams.ts`) borrowed from other roadmaps, by id. */
  exams?: string[];
  /** Exam simulators borrowed from other roadmaps' folders, by id. */
  examSims?: string[];
  /**
   * false: the path has no island of its own on the map; Base Camp is its island (step 187, the Junior path, made of
   * Base Camp's lessons). Such a path does not count towards which lessons are on Base Camp (`baseCampIds`).
   */
  island?: false;
}

// Step 188: tracks and branches are written with these two helpers rather than as object literals, because the
// first load carries this file and the repeated keys of ~230 objects were about 5 kB of it.
const t = (id: string, title: string): Track => ({ id, title });
const b = (id: string, title: string, icon: string, track: string, lessons?: string[]): Branch => (lessons ? { id, title, icon, track, lessons } : { id, title, icon, track });

const DEVOPS: Roadmap = {
  id: 'devops',
  title: 'DevOps Engineer',
  icon: '⚙',
  description: 'Linux, containers, Git, Kubernetes, CI/CD, cloud, infrastructure as code, observability and security.',
  examSims: ['lfcs-sim'],
  exams: ['observability'],
  tracks: [
    t('theory', 'Theory & interviews'),
    t('linux', 'Linux'),
    t('containers', 'Containers'),
    t('git', 'Version control'),
    t('kubernetes', 'Kubernetes'),
    t('delivery', 'CI/CD & GitOps'),
    t('cloud', 'Cloud & IaC'),
    t('operations', 'Observability & security'),
  ],
  branches: [
    b('first-job', 'Your First Job', '🌱', 'theory', ['first-job']),
    b('foundations', 'Foundations', '🧭', 'theory'),
    b('networking', 'Networking', '🌐', 'theory'),
    b('storage-databases', 'Storage & Databases', '🗄️', 'theory'),
    b('system-design', 'System Design', '🏗️', 'theory'),
    b('sre', 'SRE Practices', '📈', 'theory'),
    b('linux-basics', 'Linux Basics', '🐧', 'linux'),
    b('files-permissions', 'Files & Permissions', '🔐', 'linux'),
    b('processes', 'Processes', '⚙️', 'linux'),
    b('text-processing', 'Text Processing', '🔎', 'linux'),
    b('systemd', 'Services (systemd)', '🛠️', 'linux'),
    b('network-tools', 'Network Troubleshooting', '📡', 'linux'),
    b('linux-networking', 'Addresses, Routes & Forwarding', '🛣️', 'linux'),
    b('performance', 'Performance & Disks', '💾', 'linux'),
    b('storage-lvm', 'Disks, LVM & Swap', '🗄️', 'linux'),
    b('bash-scripting', 'Bash Scripting', '📝', 'linux'),
    b('users-sudo', 'Users & sudo', '👥', 'linux'),
    b('cron-logs', 'Cron & Log Rotation', '⏰', 'linux'),
    b('web-servers', 'Reverse Proxies & Load Balancing', '🔀', 'linux'),
    b('https-nginx', 'HTTPS & TLS (nginx)', '🔒', 'linux'),
    { id: 'letsencrypt', title: "Let's Encrypt (certbot)", icon: '📜', track: 'linux' },
    b('firewalls', 'Firewalls (iptables)', '🧱', 'linux'),
    b('dns-servers', 'Running a DNS Server', '📇', 'linux'),
    b('database-ops', 'Database Operations (PostgreSQL)', '🐘', 'linux'),
    b('redis', 'Caching (Redis)', '⚡', 'linux'),
    b('docker-basics', 'Docker Basics', '📦', 'containers'),
    b('images-dockerfile', 'Images & Dockerfile', '📦', 'containers'),
    b('volumes-networks', 'Volumes & Networks', '🔌', 'containers'),
    b('compose', 'Compose', '🧩', 'containers'),
    b('troubleshooting', 'Troubleshooting', '🚑', 'containers'),
    b('version-control', 'Git Fundamentals', '🌿', 'git'),
    b('git-branching', 'Branching & Merging', '🔀', 'git'),
    b('git-remotes', 'Remotes & Teamwork', '🤝', 'git'),
    b('kubernetes', 'Pods & Deployments', '🎛️', 'kubernetes'),
    b('k8s-networking', 'Services & Config', '🔗', 'kubernetes'),
    b('k8s-troubleshooting', 'Probes & Troubleshooting', '🩺', 'kubernetes'),
    b('k8s-debugging', 'Debugging Pods & Nodes', '🔬', 'kubernetes'),
    b('k8s-storage', 'Storage & Stateful Apps', '💾', 'kubernetes'),
    b('k8s-scheduling', 'Scheduling & Autoscaling', '📈', 'kubernetes'),
    b('k8s-quotas', 'Quotas & Limits', '⚖️', 'kubernetes'),
    b('k8s-traffic', 'Ingress & Network Policies', '🚦', 'kubernetes'),
    b('k8s-rbac-helm', 'RBAC & Helm', '⎈', 'kubernetes'),
    b('k8s-ui', 'Kubernetes in the browser', '🔦', 'kubernetes'),
    b('service-mesh', 'Service Mesh (Istio)', '🕸️', 'kubernetes'),
    b('cert-manager', 'Certificates (cert-manager)', '📜', 'kubernetes'),
    b('gateway-api', 'Gateway API', '🚪', 'kubernetes'),
    b('k8s-security', 'Workload Security', '🛡️', 'kubernetes'),
    b('k8s-runtime-security', 'Runtime & Supply Chain', '🔏', 'kubernetes'),
    b('policy-as-code', 'Policy as Code (Kyverno)', '📏', 'kubernetes'),
    b('cluster-maintenance', 'Cluster Maintenance', '🔧', 'kubernetes'),
    b('kustomize', 'Kustomize', '🧩', 'kubernetes'),
    b('cicd', 'CI with GitHub Actions', '🚀', 'delivery'),
    b('cicd-ui', 'CI/CD in the browser', '🔀', 'delivery'),
    b('cicd-gitlab', 'Pipeline Design & GitLab CI', '⛓️', 'delivery'),
    b('cicd-gitlab-ui', 'GitLab in the browser', '🖥️', 'delivery'),
    b('cicd-jenkins', 'CI with Jenkins', '🏗️', 'delivery'),
    b('deploy-strategies', 'Deployment Strategies', '🐤', 'delivery'),
    b('gitops', 'GitOps with Argo CD', '⛵', 'delivery'),
    b('gitops-ui', 'Argo CD in the browser', '🖱️', 'delivery'),
    b('cloud-aws', 'AWS Fundamentals', '☁️', 'cloud'),
    b('cloud-iac', 'Terraform Basics', '🧱', 'cloud'),
    b('iac-patterns', 'Terraform Patterns & State', '🗂️', 'cloud'),
    b('config-mgmt', 'Ansible', '📜', 'cloud'),
    b('finops', 'Cloud Costs (FinOps)', '💸', 'cloud'),
    b('packer', 'Machine Images (Packer)', '📀', 'cloud'),
    b('platform-crossplane', 'Developer Platform (Crossplane)', '🧩', 'cloud'),
    b('observability', 'Observability', '📊', 'operations'),
    b('prometheus-ui', 'The Prometheus web UI', '📈', 'operations'),
    b('grafana', 'Dashboards with Grafana', '📈', 'operations'),
    b('security', 'Security', '🛡️', 'operations'),
    b('secrets-vault', 'Secrets Management (Vault)', '🔑', 'operations'),
    b('secrets-ui', 'Vault in the browser', '🔐', 'operations'),
    b('logs-explore', 'Logs in Grafana Explore', '🪵', 'operations'),
    b('grafana-alerting', 'Alerting in Grafana', '🔔', 'operations'),
    b('alertmanager-ui', 'Alertmanager', '🚦', 'operations'),
    b('kafka', 'Event Streaming (Kafka)', '📨', 'operations'),
    b('kafka-ui', 'Kafka in the Browser', '📬', 'operations', ['dbre-streaming']),
    b('incident-response', 'Incident Response', '🚨', 'operations'),
    b('chaos', 'Chaos Engineering', '🎲', 'operations'),
  ],
};

/** The curriculum is laid out; lessons arrive with the Python runtime and the MLOps simulators. */
const ML_ENGINEER: Roadmap = {
  id: 'ml-engineer',
  title: 'ML Engineer',
  icon: '🧠',
  description: 'Python and data foundations, classical machine learning, deep learning concepts, MLOps and LLM applications.',
  tracks: [
    t('ml-python', 'Python & data'),
    t('ml-foundations', 'Statistics & ML basics'),
    t('ml-classical', 'Classical ML'),
    t('ml-deep', 'Deep learning'),
    t('ml-ops', 'MLOps'),
    t('ml-llm', 'LLM applications'),
  ],
  branches: [
    b('python-basics', 'Python Basics', '🐍', 'ml-python'),
    b('numpy', 'NumPy', '🔢', 'ml-python'),
    b('pandas', 'pandas', '🐼', 'ml-python'),
    b('statistics', 'Statistics', '📐', 'ml-foundations'),
    b('ml-concepts', 'ML Concepts', '🧭', 'ml-foundations'),
    b('sklearn-models', 'Models with scikit-learn', '🌳', 'ml-classical'),
    b('model-evaluation', 'Evaluation & Tuning', '🎯', 'ml-classical'),
    b('feature-engineering', 'Feature Engineering', '🧪', 'ml-classical'),
    b('neural-networks', 'Neural Networks', '🕸️', 'ml-deep'),
    b('experiment-tracking', 'Experiment Tracking (MLflow)', '📓', 'ml-ops'),
    b('experiment-tracking-ui', 'MLflow in the Browser', '🧪', 'ml-ops'),
    b('data-versioning', 'Data & Model Versioning (DVC)', '🗃️', 'ml-ops'),
    b('model-serving', 'Model Serving', '🚀', 'ml-ops'),
    b('model-monitoring', 'Monitoring & Drift', '📉', 'ml-ops'),
    b('llm-basics', 'LLM Application Basics', '💬', 'ml-llm'),
  ],
};

/**
 * Site Reliability Engineer: mostly lessons borrowed from the DevOps library (every branch lists its
 * lessons), plus SRE lessons of its own in `src/content/sre/`.
 */
const SRE: Roadmap = {
  id: 'sre',
  title: 'Site Reliability Engineer',
  icon: '📈',
  description: 'Linux and Kubernetes operations, observability, SLOs and error budgets, incident response and chaos engineering.',
  capstones: ['build-a-server', 'kube-platform', 'slow-database'],
  exams: ['lfcs', 'cka'],
  examSims: ['cka-sim'],
  tracks: [
    t('sre-theory', 'Theory & interviews'),
    t('sre-linux', 'Linux operations'),
    t('sre-k8s', 'Containers & Kubernetes'),
    t('sre-reliability', 'Reliability'),
  ],
  branches: [
    b('sre-foundations', 'Core Concepts', '🧭', 'sre-theory', ['first-job', 'foundations', 'networking']),
    b('sre-design', 'System Design & SRE', '🏗️', 'sre-theory', ['system-design', 'sre']),
    b('sre-shell', 'The Shell', '🐧', 'sre-linux', ['linux-basics', 'files-permissions', 'processes', 'text-processing']),
    b('sre-services', 'Services & Networks', '🛠️', 'sre-linux', ['systemd', 'network-tools']),
    b('sre-performance', 'Performance & Scripting', '📊', 'sre-linux', ['performance', 'bash-scripting']),
    b('sre-containers', 'Containers', '📦', 'sre-k8s', ['docker-basics']),
    b('sre-kubernetes', 'Kubernetes', '🎛️', 'sre-k8s', ['k8s-workloads', 'k8s-services-config', 'k8s-troubleshooting', 'k8s-debugging']),
    b('sre-capacity', 'Scheduling & Capacity', '⚖️', 'sre-k8s', ['k8s-storage', 'k8s-scheduling', 'k8s-quotas']),
    b('sre-observability', 'Observability', '🔭', 'sre-reliability', ['observability', 'prometheus-ui', 'alertmanager-ui', 'grafana-dashboards', 'loki-explore', 'grafana-alerting']),
    b('sre-tracing', 'Distributed Tracing', '🧵', 'sre-reliability', ['sre-tracing']),
    b('slo-error-budgets', 'SLOs & Error Budgets', '🎯', 'sre-reliability', ['sre-slos']),
    b('sre-incidents', 'Incident Response', '🚨', 'sre-reliability', ['security', 'incident-response']),
    b('sre-oncall', 'On Call & Postmortems', '📟', 'sre-reliability', ['sre-oncall']),
    b('sre-chaos', 'Chaos Engineering', '🎲', 'sre-reliability', ['chaos-engineering']),
  ],
};

/**
 * Platform Engineer: the Kubernetes, delivery and infrastructure lessons of the DevOps library, plus
 * platform-engineering lessons of its own in `src/content/platform/`.
 */
const PLATFORM: Roadmap = {
  id: 'platform',
  title: 'Platform Engineer',
  icon: '🛤️',
  description: 'Kubernetes as a shared platform, GitOps delivery, infrastructure as code, self-service with Crossplane, multi-tenancy and golden paths.',
  tracks: [
    t('pe-theory', 'Theory & interviews'),
    t('pe-foundations', 'Linux & containers'),
    t('pe-k8s', 'Kubernetes platform'),
    t('pe-delivery', 'Delivery & GitOps'),
    t('pe-infra', 'Infrastructure & self-service'),
    t('pe-paved', 'Platform engineering'),
  ],
  branches: [
    b('pe-concepts', 'Core Concepts & Design', '🧭', 'pe-theory', ['first-job', 'foundations', 'system-design']),
    b('pe-shell', 'The Shell', '🐧', 'pe-foundations', ['linux-basics', 'files-permissions', 'processes', 'text-processing']),
    b('pe-containers', 'Containers', '📦', 'pe-foundations', ['docker-basics', 'images-dockerfile']),
    b('pe-services', 'Services & Networks', '🛠️', 'pe-foundations', ['systemd', 'network-tools']),
    b('pe-workloads', 'Workloads', '🎛️', 'pe-k8s', ['k8s-workloads', 'k8s-services-config', 'k8s-troubleshooting', 'k8s-debugging']),
    b('pe-cluster', 'Storage & Scheduling', '⚖️', 'pe-k8s', ['k8s-storage', 'k8s-scheduling', 'k8s-quotas']),
    b('pe-access', 'Traffic, Access & Packaging', '🔐', 'pe-k8s', ['k8s-ingress-netpol', 'k8s-rbac-helm', 'headlamp-ui', 'kustomize', 'k8s-security']),
    b('pe-ci', 'CI/CD', '🔁', 'pe-delivery', ['ci-github-actions', 'github-ui', 'pipeline-design-gitlab', 'gitlab-ui', 'jenkins-pipelines', 'deployment-strategies']),
    b('pe-gitops', 'GitOps', '⛵', 'pe-delivery', ['gitops-argocd', 'argocd-ui']),
    b('pe-iac', 'Cloud & Terraform', '🏗️', 'pe-infra', ['aws-fundamentals', 'terraform-basics', 'terraform-patterns']),
    b('pe-secrets', 'Observability, Security & Secrets', '🔑', 'pe-infra', ['observability', 'security', 'secrets-vault', 'vault-ui']),
    b('pe-selfservice', 'Self-Service (Crossplane)', '🧩', 'pe-infra', ['platform-crossplane']),
    b('pe-tenancy', 'Multi-Tenancy', '🏘️', 'pe-paved', ['pe-tenancy']),
    b('pe-golden-paths', 'Golden Paths & Guardrails', '🛤️', 'pe-paved', ['pe-golden-paths']),
    b('pe-policy', 'Policy as Code (Kyverno)', '📏', 'pe-paved', ['policy-as-code']),
    b('pe-openshift', 'OpenShift: First Steps', '🧩', 'pe-k8s', ['ocp-routes', 'ocp-scc']),
  ],
  capstones: ['kube-platform', 'ship-the-shop'],
  exams: ['cka', 'terraform'],
  examSims: ['cka-sim', 'terraform-sim'],
};

/**
 * Cloud Engineer: Linux, AWS and infrastructure-as-code lessons from the DevOps library, plus cloud
 * lessons of its own in `src/content/cloud/` (IAM least privilege, VPC design).
 */
const CLOUD: Roadmap = {
  id: 'cloud',
  title: 'Cloud Engineer',
  icon: '☁️',
  description: 'AWS accounts done right: IAM least privilege, VPC design, Terraform and golden images, cost control — on a solid Linux base.',
  tracks: [
    t('cl-theory', 'Theory & interviews'),
    t('cl-linux', 'Linux & networking'),
    t('cl-aws', 'AWS'),
    t('cl-iac', 'Infrastructure as code'),
  ],
  branches: [
    b('cl-concepts', 'Core Concepts', '🧭', 'cl-theory', ['first-job', 'foundations', 'networking']),
    b('cl-design', 'Storage & System Design', '🏗️', 'cl-theory', ['storage-databases', 'system-design']),
    b('cl-shell', 'The Shell', '🐧', 'cl-linux', ['linux-basics', 'files-permissions', 'processes', 'text-processing']),
    b('cl-services', 'Services & Networks', '🛠️', 'cl-linux', ['systemd', 'network-tools', 'linux-networking']),
    b('cl-automation', 'Performance & Scripting', '📊', 'cl-linux', ['performance', 'bash-scripting', 'docker-basics']),
    b('cl-aws-basics', 'AWS Fundamentals', '☁️', 'cl-aws', ['aws-fundamentals']),
    b('cl-console', 'The AWS Console', '🖥️', 'cl-aws', ['cl-console']),
    b('cl-iam', 'IAM & Least Privilege', '🔐', 'cl-aws', ['cl-iam']),
    b('cl-vpc', 'VPC Design', '🌐', 'cl-aws', ['cl-vpc']),
    b('cl-elb', 'Load Balancing & Auto Scaling', '⚖️', 'cl-aws', ['cl-elb']),
    b('cl-rds', 'Managed Databases (RDS)', '🛢️', 'cl-aws', ['cl-rds']),
    b('cl-domain', 'Domains, HTTPS & Encryption', '🔏', 'cl-aws', ['cl-domain']),
    b('cl-monitoring', 'Alarms & Automation', '🚨', 'cl-aws', ['cl-monitoring']),
    b('cl-serverless', 'Functions & Schedules in the Console', '⚡', 'cl-aws', ['cl-serverless']),
    b('cl-finops', 'Cost (FinOps)', '💰', 'cl-aws', ['finops']),
    b('cl-terraform', 'Terraform', '🏗️', 'cl-iac', ['terraform-basics', 'terraform-patterns']),
    b('cl-images', 'Images & Configuration', '📦', 'cl-iac', ['packer', 'ansible']),
  ],
  capstones: ['build-a-server'],
  exams: ['aws', 'terraform', 'lfcs'],
  examSims: ['terraform-sim', 'lfcs-sim'],
};

/**
 * Linux System Administrator (step 163, CONTENT_ROADMAP 1.2): every lesson is borrowed from the DevOps library; its
 * own folder `src/content/linux/` holds only its "Start here" guide.
 */
const LINUX: Roadmap = {
  id: 'linux',
  title: 'Linux System Administrator',
  icon: '🖥️',
  description: 'One Linux server end to end: the shell, services, users and scheduled jobs, disks and LVM, web servers, networks, firewalls and DNS, then automation with Ansible.',
  tracks: [
    t('lx-theory', 'Theory & interviews'),
    t('lx-shell', 'The shell'),
    t('lx-system', 'Running the system'),
    t('lx-network', 'Network services'),
    t('lx-automation', 'Automation'),
  ],
  branches: [
    b('lx-concepts', 'Core Concepts', '🧭', 'lx-theory', ['first-job', 'foundations', 'networking']),
    b('lx-shell', 'The Shell', '📁', 'lx-shell', ['linux-basics', 'files-permissions', 'processes', 'text-processing']),
    b('lx-services', 'Services & Networks', '🛠️', 'lx-system', ['systemd', 'network-tools']),
    b('lx-performance', 'Performance & Scripting', '📊', 'lx-system', ['performance', 'bash-scripting']),
    b('lx-users', 'Users & Scheduled Jobs', '👥', 'lx-system', ['users-sudo', 'cron-logs']),
    b('lx-storage', 'Disks, RAID & NFS', '💽', 'lx-system', ['storage-lvm', 'storage-advanced']),
    b('lx-web', 'Web Servers & HTTPS', '🌍', 'lx-network', ['web-servers', 'https-nginx', 'letsencrypt']),
    b('lx-network', 'Routing, Firewalls & DNS', '🧱', 'lx-network', ['linux-networking', 'firewalls', 'dns-servers']),
    b('lx-automation', 'Configuration Management', '📜', 'lx-automation', ['ansible']),
  ],
  capstones: ['build-a-server'],
  exams: ['lfcs'],
};

/**
 * DevSecOps Engineer (step 167, CONTENT_ROADMAP 1.1): the security lessons of the library with the
 * Linux, Git, container and Kubernetes lessons they build on, plus its own lesson in
 * `src/content/devsecops/` (security checks in CI, signed images enforced at admission).
 */
const DEVSECOPS: Roadmap = {
  id: 'devsecops',
  title: 'DevSecOps Engineer',
  icon: '🛡️',
  description: 'Security built into delivery: secret and image scanning, secrets management, workload and runtime security, policy as code, signed images and least-privilege cloud access.',
  tracks: [
    t('dso-theory', 'Theory & interviews'),
    t('dso-foundations', 'Foundations'),
    t('dso-k8s', 'Kubernetes'),
    t('dso-security', 'Securing the stack'),
    t('dso-pipeline', 'The secure pipeline'),
  ],
  branches: [
    b('dso-concepts', 'Core Concepts', '🧭', 'dso-theory', ['first-job', 'foundations', 'networking']),
    b('dso-shell', 'The Shell', '🐧', 'dso-foundations', ['linux-basics', 'files-permissions', 'processes', 'text-processing']),
    b('dso-services', 'Services & Networks', '🛠️', 'dso-foundations', ['systemd', 'network-tools']),
    b('dso-git', 'Git', '🌿', 'dso-foundations', ['git-basics', 'git-branching', 'git-remotes']),
    b('dso-containers', 'Containers', '📦', 'dso-foundations', ['docker-basics', 'images-dockerfile']),
    b('dso-workloads', 'Workloads', '🎛️', 'dso-k8s', ['k8s-workloads', 'k8s-services-config', 'k8s-troubleshooting', 'k8s-storage', 'k8s-scheduling']),
    b('dso-access', 'Traffic & Access', '🔐', 'dso-k8s', ['k8s-ingress-netpol', 'k8s-rbac-helm']),
    b('dso-essentials', 'Scanning & Incidents', '🛡️', 'dso-security', ['observability', 'security', 'incident-response']),
    b('dso-secrets', 'Secrets Management', '🔑', 'dso-security', ['secrets-vault', 'vault-ui']),
    b('dso-workload-security', 'Workload & Runtime Security', '🔒', 'dso-security', ['k8s-security', 'k8s-runtime-security']),
    b('dso-policy', 'Policy as Code', '📏', 'dso-security', ['policy-as-code']),
    b('dso-cicd', 'CI/CD', '🔁', 'dso-pipeline', ['ci-github-actions', 'github-ui']),
    b('dso-ci', 'Security in CI', '✍️', 'dso-pipeline', ['security-in-ci']),
    b('dso-cloud', 'Cloud Identity', '☁️', 'dso-pipeline', ['aws-fundamentals', 'cl-iam']),
  ],
  capstones: ['ship-the-shop'],
  exams: ['cks'],
  examSims: ['cks-sim'],
};

/**
 * Database Reliability Engineer (step 179, CONTENT_ROADMAP 1.3): the Linux servers PostgreSQL runs on,
 * PostgreSQL itself, Kafka, managed databases on AWS, then observability and on-call, plus its own
 * lessons in `src/content/dbre/` (replication and failover, migrations without downtime, pgAdmin and Kafka in the browser) and project.
 */
const DBRE: Roadmap = {
  id: 'dbre',
  title: 'Database Reliability Engineer',
  icon: '🗄️',
  description: 'Databases that stay up: the servers they run on, PostgreSQL operations, replication and failover, migrations without downtime, Kafka, managed databases, monitoring and on-call.',
  tracks: [
    t('dbre-theory', 'Theory & interviews'),
    t('dbre-linux', 'The database server'),
    t('dbre-db', 'Databases'),
    t('dbre-cloud', 'Managed databases'),
    t('dbre-ops', 'Observability & on-call'),
  ],
  branches: [
    b('dbre-concepts', 'Core Concepts', '🧭', 'dbre-theory', ['first-job', 'foundations', 'networking', 'storage-databases', 'sre', 'system-design']),
    b('dbre-shell', 'The Shell', '📁', 'dbre-linux', ['linux-basics', 'files-permissions', 'processes', 'text-processing']),
    b('dbre-services', 'Services & Performance', '🛠️', 'dbre-linux', ['systemd', 'network-tools', 'performance', 'bash-scripting']),
    b('dbre-admin', 'Users, Jobs & Disks', '💽', 'dbre-linux', ['users-sudo', 'cron-logs', 'storage-lvm']),
    b('dbre-network', 'Proxies & Firewalls', '🧱', 'dbre-linux', ['web-servers', 'firewalls']),
    b('dbre-postgres', 'Running PostgreSQL', '🐘', 'dbre-db', ['database-ops']),
    b('dbre-replication', 'Replication & Failover', '🔁', 'dbre-db', ['dbre-replication']),
    b('dbre-migrations', 'Migrations without Downtime', '🧬', 'dbre-db', ['dbre-migrations']),
    b('dbre-console', 'Database Console', '🗄️', 'dbre-db', ['pgadmin-ui']),
    b('dbre-cache', 'Caching (Redis)', '⚡', 'dbre-db', ['redis']),
    b('dbre-streaming', 'Event Streaming', '📨', 'dbre-db', ['kafka', 'dbre-streaming']),
    b('dbre-rds', 'Amazon RDS', '☁️', 'dbre-cloud', ['aws-fundamentals', 'cl-vpc', 'cl-rds']),
    b('dbre-containers', 'Containers & Kubernetes', '📦', 'dbre-ops', ['docker-basics', 'k8s-workloads', 'k8s-services-config', 'k8s-troubleshooting', 'k8s-storage']),
    b('dbre-observability', 'Metrics, Logs & Dashboards', '📈', 'dbre-ops', ['observability', 'grafana-dashboards']),
    b('dbre-oncall', 'SLOs & On-call', '📟', 'dbre-ops', ['sre-slos', 'sre-oncall', 'security', 'incident-response']),
  ],
  capstones: ['build-a-server', 'three-tier'],
  exams: ['lfcs', 'aws'],
  examSims: ['lfcs-sim'],
};

/**
 * OpenShift Engineer (step 214): Linux, containers and the Kubernetes below OpenShift, then its own lessons in
 * `src/content/openshift/` (apps and routes, security context constraints, the web console, builds and pipelines, running
 * the cluster) and operations, with its own project, practice exam and interviews.
 */
const OPENSHIFT: Roadmap = {
  id: 'openshift',
  title: 'OpenShift Engineer',
  icon: '🧩',
  description: 'The Kubernetes many large companies run: projects, routes and stricter security, the web console, builds and pipelines, then users, operators and cluster upgrades.',
  tracks: [
    t('ocp-theory', 'Theory & interviews'),
    t('ocp-linux', 'Linux & containers'),
    t('ocp-k8s', 'Kubernetes below OpenShift'),
    t('ocp-apps', 'Apps on OpenShift'),
    t('ocp-cluster', 'Running the cluster'),
  ],
  branches: [
    b('ocp-concepts', 'Core Concepts', '🧭', 'ocp-theory', ['first-job', 'foundations', 'networking', 'system-design']),
    b('ocp-shell', 'The Shell', '📁', 'ocp-linux', ['linux-basics', 'files-permissions', 'processes', 'text-processing']),
    b('ocp-services', 'Services & Networks', '🛠️', 'ocp-linux', ['systemd', 'network-tools']),
    b('ocp-git', 'Git', '🌿', 'ocp-linux', ['git-basics', 'git-branching', 'git-remotes']),
    b('ocp-containers', 'Containers', '📦', 'ocp-linux', ['docker-basics', 'images-dockerfile']),
    b('ocp-workloads', 'Workloads', '🎛️', 'ocp-k8s', ['k8s-workloads', 'k8s-services-config', 'k8s-troubleshooting']),
    b('ocp-sharing', 'Storage, Quotas & Access', '⚖️', 'ocp-k8s', ['k8s-storage', 'k8s-scheduling', 'k8s-quotas', 'k8s-ingress-netpol', 'k8s-rbac-helm', 'kustomize']),
    b('ocp-routes', 'Projects, Apps & Routes', '🚪', 'ocp-apps', ['ocp-routes']),
    b('ocp-scc', 'Security Context Constraints', '🧱', 'ocp-apps', ['ocp-scc']),
    b('ocp-console', 'The Web Console', '🧩', 'ocp-apps', ['ocp-console']),
    b('ocp-builds', 'Builds & Pipelines', '🔨', 'ocp-apps', ['ocp-builds']),
    b('ocp-admin', 'Users, Operators & Upgrades', '🧭', 'ocp-cluster', ['ocp-admin']),
    b('ocp-operations', 'Observability, Security & Incidents', '📈', 'ocp-cluster', ['observability', 'security', 'incident-response']),
  ],
  capstones: ['kube-platform'],
  exams: ['cka'],
  examSims: ['cka-sim'],
};

/**
 * AI Engineer (step 225): applications on top of language models, from the first request to a service that is searched,
 * evaluated, traced, served and defended (its own seven lessons, `src/content/ai-engineer/`), with the infrastructure they stand on.
 */
const AI_ENGINEER: Roadmap = {
  id: 'ai-engineer',
  title: 'AI Engineer',
  icon: '💬',
  description: 'Applications on top of language models: requests, tools, search by meaning, evaluation, cost, serving and security, and the systems below them.',
  tracks: [
    t('ai-theory', 'Theory & interviews'),
    t('ai-linux', 'Linux, Git & containers'),
    t('ai-data', 'Python & models'),
    t('ai-apps', 'LLM applications'),
    t('ai-platform', 'Kubernetes & CI'),
    t('ai-running', 'Running it'),
  ],
  branches: [
    b('ai-concepts', 'Core Concepts', '🧭', 'ai-theory', ['first-job', 'foundations', 'networking', 'storage-databases']),
    b('ai-shell', 'The Shell', '📁', 'ai-linux', ['linux-basics', 'files-permissions', 'processes', 'text-processing', 'systemd', 'network-tools', 'performance', 'bash-scripting']),
    b('ai-git', 'Git', '🌿', 'ai-linux', ['git-basics', 'git-branching', 'git-remotes']),
    b('ai-containers', 'Containers', '📦', 'ai-linux', ['docker-basics', 'images-dockerfile']),
    b('ai-database', 'Web Server & Database', '🐘', 'ai-linux', ['users-sudo', 'cron-logs', 'web-servers', 'firewalls', 'database-ops']),
    b('ai-models', 'From Python to a Served Model', '🐍', 'ai-data', ['ml-python-basics', 'ml-experiment-tracking', 'ml-model-serving', 'ml-llm-basics']),
    b('model-calls', 'Calling a Model', '📞', 'ai-apps', ['ai-model-calls']),
    b('ai-tools', 'Structured Output & Tools', '🧰', 'ai-apps', ['ai-tools']),
    b('ai-security', 'Security of an LLM Application', '🛡️', 'ai-apps', ['ai-security']),
    b('ai-search', 'Search by Meaning', '🧭', 'ai-apps', ['ai-search']),
    b('ai-evaluation', 'Evaluation', '⚖️', 'ai-apps', ['ai-evaluation']),
    b('ai-k8s', 'Kubernetes', '🎛️', 'ai-platform', ['k8s-workloads', 'k8s-services-config', 'k8s-troubleshooting', 'k8s-storage', 'k8s-scheduling', 'k8s-ingress-netpol', 'k8s-rbac-helm']),
    b('ai-ci', 'CI/CD', '🔁', 'ai-platform', ['ci-github-actions']),
    b('ai-monitoring', 'Monitoring & Tracing', '🔭', 'ai-running', ['observability', 'grafana-dashboards', 'loki-explore', 'sre-tracing']),
    b('ai-observability', 'Tracing & Cost', '🔭', 'ai-running', ['ai-observability']),
    b('ai-serving', 'Models on Kubernetes', '🎛️', 'ai-running', ['ai-serving']),
    b('ai-secrets', 'Security & Secrets', '🔑', 'ai-running', ['security', 'secrets-vault']),
  ],
  exams: ['observability'],
};

/**
 * Junior / career changer (step 187, CONTENT_ROADMAP 1.4): the first 90 days in a first ops job. Base Camp's lessons in
 * a gentler order (theory before the hands-on lessons that use it, the deeper Kubernetes lessons last) and one
 * orientation lesson of its own in `src/content/junior/` (how a team ships, tickets, asking for help, on-call
 * etiquette), which every infrastructure path also shows. Its island on the map is Base Camp.
 */
const JUNIOR: Roadmap = {
  id: 'junior',
  title: 'Junior / Career changer',
  icon: '🌱',
  description: 'Your first 90 days in an ops team: how a team ships software, then the Linux, networking, container, Kubernetes, cloud and on-call basics every path shares, in a gentle order.',
  island: false,
  tracks: [
    t('jr-week1', 'Week 1: Orientation'),
    t('jr-month1', 'Month 1: The server'),
    t('jr-month2', 'Month 2: Containers & cloud'),
    t('jr-month3', 'Month 3: On call'),
  ],
  branches: [
    b('jr-orientation', 'Your First Job', '🌱', 'jr-week1'),
    b('jr-concepts', 'Core Concepts', '🧭', 'jr-week1', ['foundations', 'networking']),
    b('jr-shell', 'The Shell', '📁', 'jr-month1', ['linux-basics', 'files-permissions', 'processes', 'text-processing']),
    b('jr-git', 'Git', '🌿', 'jr-month1', ['git-basics', 'git-branching', 'git-remotes']),
    b('jr-services', 'Services, Networks & Scripts', '🛠️', 'jr-month1', ['systemd', 'network-tools', 'performance', 'bash-scripting']),
    b('jr-containers', 'Containers & Kubernetes', '📦', 'jr-month2', ['docker-basics', 'images-dockerfile', 'k8s-workloads', 'k8s-services-config', 'k8s-troubleshooting']),
    b('jr-cloud', 'AWS Fundamentals', '☁️', 'jr-month2', ['aws-fundamentals']),
    b('jr-oncall', 'Observability, Security & Incidents', '📟', 'jr-month3', ['observability', 'security', 'incident-response']),
    b('jr-k8s-more', 'More Kubernetes', '⚙', 'jr-month3', ['k8s-storage', 'k8s-scheduling', 'k8s-ingress-netpol', 'k8s-rbac-helm']),
    b('jr-interviews', 'Interview Prep', '🏗️', 'jr-month3', ['system-design']),
  ],
  capstones: ['build-a-server'],
  exams: ['lfcs'],
};

export const ROADMAPS: Roadmap[] = [DEVOPS, SRE, PLATFORM, CLOUD, LINUX, DEVSECOPS, DBRE, OPENSHIFT, ML_ENGINEER, AI_ENGINEER, JUNIOR];
export const DEFAULT_ROADMAP: RoadmapId = 'devops';

export function findRoadmap(id: string | undefined): Roadmap {
  return ROADMAPS.find((r) => r.id === id) ?? DEVOPS;
}

export const isRoadmapId = (id: unknown): id is RoadmapId => ROADMAPS.some((r) => r.id === id);
