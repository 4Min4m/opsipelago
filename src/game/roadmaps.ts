/**
 * Roadmaps (roles): the top level of the catalog. A roadmap (DevOps Engineer, ML Engineer...) has
 * tracks, tracks have branches, and each branch holds lessons. Lessons form one shared library: a
 * branch holds the lessons of its own folder (`src/content/<roadmap>/`) whose `branch` is its id, or
 * lists lessons from anywhere in the library by id (`lessons`), so a new role reuses existing
 * lessons instead of copying them. Progress is shared by every role (`src/game/library.ts`).
 */

export type RoadmapId = 'devops' | 'sre' | 'platform' | 'cloud' | 'linux' | 'devsecops' | 'dbre' | 'ml-engineer' | 'junior';

export interface Track {
  id: string;
  title: string;
  description: string;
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

const DEVOPS: Roadmap = {
  id: 'devops',
  title: 'DevOps Engineer',
  icon: '⚙',
  description: 'Linux, containers, Git, Kubernetes, CI/CD, cloud, infrastructure as code, observability and security.',
  examSims: ['lfcs-sim'],
  exams: ['observability'],
  tracks: [
    { id: 'theory', title: 'Theory & interviews', description: 'Knowledge checks on the ideas behind the tools. Open any time.' },
    { id: 'linux', title: 'Linux', description: 'Hands-on in the simulated terminal' },
    { id: 'containers', title: 'Containers', description: 'Docker, images, Compose and boss fights' },
    { id: 'git', title: 'Version control', description: 'Git and branching workflows' },
    { id: 'kubernetes', title: 'Kubernetes', description: 'kubectl, workloads, networking, Helm' },
    { id: 'delivery', title: 'CI/CD & GitOps', description: 'Pipelines and deployment strategies' },
    { id: 'cloud', title: 'Cloud & IaC', description: 'Terraform, Ansible, AWS' },
    { id: 'operations', title: 'Observability & security', description: 'Metrics, logs, alerts, DevSecOps' },
  ],
  branches: [
    { id: 'first-job', title: 'Your First Job', icon: '🌱', track: 'theory', lessons: ['first-job'] },
    { id: 'foundations', title: 'Foundations', icon: '🧭', track: 'theory' },
    { id: 'networking', title: 'Networking', icon: '🌐', track: 'theory' },
    { id: 'storage-databases', title: 'Storage & Databases', icon: '🗄️', track: 'theory' },
    { id: 'system-design', title: 'System Design', icon: '🏗️', track: 'theory' },
    { id: 'sre', title: 'SRE Practices', icon: '📈', track: 'theory' },
    { id: 'linux-basics', title: 'Linux Basics', icon: '🐧', track: 'linux' },
    { id: 'files-permissions', title: 'Files & Permissions', icon: '🔐', track: 'linux' },
    { id: 'processes', title: 'Processes', icon: '⚙️', track: 'linux' },
    { id: 'text-processing', title: 'Text Processing', icon: '🔎', track: 'linux' },
    { id: 'systemd', title: 'Services (systemd)', icon: '🛠️', track: 'linux' },
    { id: 'network-tools', title: 'Network Troubleshooting', icon: '📡', track: 'linux' },
    { id: 'linux-networking', title: 'Addresses, Routes & Forwarding', icon: '🛣️', track: 'linux' },
    { id: 'performance', title: 'Performance & Disks', icon: '💾', track: 'linux' },
    { id: 'storage-lvm', title: 'Disks, LVM & Swap', icon: '🗄️', track: 'linux' },
    { id: 'bash-scripting', title: 'Bash Scripting', icon: '📝', track: 'linux' },
    { id: 'users-sudo', title: 'Users & sudo', icon: '👥', track: 'linux' },
    { id: 'cron-logs', title: 'Cron & Log Rotation', icon: '⏰', track: 'linux' },
    { id: 'web-servers', title: 'Reverse Proxies & Load Balancing', icon: '🔀', track: 'linux' },
    { id: 'https-nginx', title: 'HTTPS & TLS (nginx)', icon: '🔒', track: 'linux' },
    { id: 'letsencrypt', title: "Let's Encrypt (certbot)", icon: '📜', track: 'linux' },
    { id: 'firewalls', title: 'Firewalls (iptables)', icon: '🧱', track: 'linux' },
    { id: 'dns-servers', title: 'Running a DNS Server', icon: '📇', track: 'linux' },
    { id: 'database-ops', title: 'Database Operations (PostgreSQL)', icon: '🐘', track: 'linux' },
    { id: 'docker-basics', title: 'Docker Basics', icon: '📦', track: 'containers' },
    { id: 'images-dockerfile', title: 'Images & Dockerfile', icon: '📦', track: 'containers' },
    { id: 'volumes-networks', title: 'Volumes & Networks', icon: '🔌', track: 'containers' },
    { id: 'compose', title: 'Compose', icon: '🧩', track: 'containers' },
    { id: 'troubleshooting', title: 'Troubleshooting', icon: '🚑', track: 'containers' },
    { id: 'version-control', title: 'Git Fundamentals', icon: '🌿', track: 'git' },
    { id: 'git-branching', title: 'Branching & Merging', icon: '🔀', track: 'git' },
    { id: 'git-remotes', title: 'Remotes & Teamwork', icon: '🤝', track: 'git' },
    { id: 'kubernetes', title: 'Pods & Deployments', icon: '🎛️', track: 'kubernetes' },
    { id: 'k8s-networking', title: 'Services & Config', icon: '🔗', track: 'kubernetes' },
    { id: 'k8s-troubleshooting', title: 'Probes & Troubleshooting', icon: '🩺', track: 'kubernetes' },
    { id: 'k8s-debugging', title: 'Debugging Pods & Nodes', icon: '🔬', track: 'kubernetes' },
    { id: 'k8s-storage', title: 'Storage & Stateful Apps', icon: '💾', track: 'kubernetes' },
    { id: 'k8s-scheduling', title: 'Scheduling & Autoscaling', icon: '📈', track: 'kubernetes' },
    { id: 'k8s-quotas', title: 'Quotas & Limits', icon: '⚖️', track: 'kubernetes' },
    { id: 'k8s-traffic', title: 'Ingress & Network Policies', icon: '🚦', track: 'kubernetes' },
    { id: 'k8s-rbac-helm', title: 'RBAC & Helm', icon: '⎈', track: 'kubernetes' },
    { id: 'k8s-ui', title: 'Kubernetes in the browser', icon: '🔦', track: 'kubernetes' },
    { id: 'service-mesh', title: 'Service Mesh (Istio)', icon: '🕸️', track: 'kubernetes' },
    { id: 'cert-manager', title: 'Certificates (cert-manager)', icon: '📜', track: 'kubernetes' },
    { id: 'gateway-api', title: 'Gateway API', icon: '🚪', track: 'kubernetes' },
    { id: 'k8s-security', title: 'Workload Security', icon: '🛡️', track: 'kubernetes' },
    { id: 'k8s-runtime-security', title: 'Runtime & Supply Chain', icon: '🔏', track: 'kubernetes' },
    { id: 'policy-as-code', title: 'Policy as Code (Kyverno)', icon: '📏', track: 'kubernetes' },
    { id: 'cluster-maintenance', title: 'Cluster Maintenance', icon: '🔧', track: 'kubernetes' },
    { id: 'kustomize', title: 'Kustomize', icon: '🧩', track: 'kubernetes' },
    { id: 'cicd', title: 'CI with GitHub Actions', icon: '🚀', track: 'delivery' },
    { id: 'cicd-ui', title: 'CI/CD in the browser', icon: '🔀', track: 'delivery' },
    { id: 'cicd-gitlab', title: 'Pipeline Design & GitLab CI', icon: '⛓️', track: 'delivery' },
    { id: 'cicd-jenkins', title: 'CI with Jenkins', icon: '🏗️', track: 'delivery' },
    { id: 'deploy-strategies', title: 'Deployment Strategies', icon: '🐤', track: 'delivery' },
    { id: 'gitops', title: 'GitOps with Argo CD', icon: '⛵', track: 'delivery' },
    { id: 'gitops-ui', title: 'Argo CD in the browser', icon: '🖱️', track: 'delivery' },
    { id: 'cloud-aws', title: 'AWS Fundamentals', icon: '☁️', track: 'cloud' },
    { id: 'cloud-iac', title: 'Terraform Basics', icon: '🧱', track: 'cloud' },
    { id: 'iac-patterns', title: 'Terraform Patterns & State', icon: '🗂️', track: 'cloud' },
    { id: 'config-mgmt', title: 'Ansible', icon: '📜', track: 'cloud' },
    { id: 'finops', title: 'Cloud Costs (FinOps)', icon: '💸', track: 'cloud' },
    { id: 'packer', title: 'Machine Images (Packer)', icon: '📀', track: 'cloud' },
    { id: 'platform-crossplane', title: 'Developer Platform (Crossplane)', icon: '🧩', track: 'cloud' },
    { id: 'observability', title: 'Observability', icon: '📊', track: 'operations' },
    { id: 'prometheus-ui', title: 'The Prometheus web UI', icon: '📈', track: 'operations' },
    { id: 'grafana', title: 'Dashboards with Grafana', icon: '📈', track: 'operations' },
    { id: 'security', title: 'Security', icon: '🛡️', track: 'operations' },
    { id: 'secrets-vault', title: 'Secrets Management (Vault)', icon: '🔑', track: 'operations' },
    { id: 'secrets-ui', title: 'Vault in the browser', icon: '🔐', track: 'operations' },
    { id: 'logs-explore', title: 'Logs in Grafana Explore', icon: '🪵', track: 'operations' },
    { id: 'grafana-alerting', title: 'Alerting in Grafana', icon: '🔔', track: 'operations' },
    { id: 'alertmanager-ui', title: 'Alertmanager', icon: '🚦', track: 'operations' },
    { id: 'kafka', title: 'Event Streaming (Kafka)', icon: '📨', track: 'operations' },
    { id: 'incident-response', title: 'Incident Response', icon: '🚨', track: 'operations' },
    { id: 'chaos', title: 'Chaos Engineering', icon: '🎲', track: 'operations' },
  ],
};

/** The curriculum is laid out; lessons arrive with the Python runtime and the MLOps simulators. */
const ML_ENGINEER: Roadmap = {
  id: 'ml-engineer',
  title: 'ML Engineer',
  icon: '🧠',
  description: 'Python and data foundations, classical machine learning, deep learning concepts, MLOps and LLM applications.',
  tracks: [
    { id: 'ml-python', title: 'Python & data', description: 'Python, NumPy and pandas in the browser' },
    { id: 'ml-foundations', title: 'Statistics & ML basics', description: 'The ideas every model rests on' },
    { id: 'ml-classical', title: 'Classical ML', description: 'scikit-learn from features to evaluation' },
    { id: 'ml-deep', title: 'Deep learning', description: 'Concepts and knowledge checks' },
    { id: 'ml-ops', title: 'MLOps', description: 'Tracking, versioning, serving and monitoring models' },
    { id: 'ml-llm', title: 'LLM applications', description: 'Prompts, retrieval and evaluation' },
  ],
  branches: [
    { id: 'python-basics', title: 'Python Basics', icon: '🐍', track: 'ml-python' },
    { id: 'numpy', title: 'NumPy', icon: '🔢', track: 'ml-python' },
    { id: 'pandas', title: 'pandas', icon: '🐼', track: 'ml-python' },
    { id: 'statistics', title: 'Statistics', icon: '📐', track: 'ml-foundations' },
    { id: 'ml-concepts', title: 'ML Concepts', icon: '🧭', track: 'ml-foundations' },
    { id: 'sklearn-models', title: 'Models with scikit-learn', icon: '🌳', track: 'ml-classical' },
    { id: 'model-evaluation', title: 'Evaluation & Tuning', icon: '🎯', track: 'ml-classical' },
    { id: 'feature-engineering', title: 'Feature Engineering', icon: '🧪', track: 'ml-classical' },
    { id: 'neural-networks', title: 'Neural Networks', icon: '🕸️', track: 'ml-deep' },
    { id: 'experiment-tracking', title: 'Experiment Tracking (MLflow)', icon: '📓', track: 'ml-ops' },
    { id: 'experiment-tracking-ui', title: 'MLflow in the Browser', icon: '🧪', track: 'ml-ops' },
    { id: 'data-versioning', title: 'Data & Model Versioning (DVC)', icon: '🗃️', track: 'ml-ops' },
    { id: 'model-serving', title: 'Model Serving', icon: '🚀', track: 'ml-ops' },
    { id: 'model-monitoring', title: 'Monitoring & Drift', icon: '📉', track: 'ml-ops' },
    { id: 'llm-basics', title: 'LLM Application Basics', icon: '💬', track: 'ml-llm' },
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
  capstones: ['build-a-server', 'kube-platform'],
  exams: ['lfcs', 'cka'],
  examSims: ['cka-sim'],
  tracks: [
    { id: 'sre-theory', title: 'Theory & interviews', description: 'Knowledge checks on the ideas behind reliability. Open any time.' },
    { id: 'sre-linux', title: 'Linux operations', description: 'The shell, services, networks and performance on a server' },
    { id: 'sre-k8s', title: 'Containers & Kubernetes', description: 'Run, debug and schedule workloads' },
    { id: 'sre-reliability', title: 'Reliability', description: 'Measure it, alert on it, respond to it, test it' },
  ],
  branches: [
    { id: 'sre-foundations', title: 'Core Concepts', icon: '🧭', track: 'sre-theory', lessons: ['first-job', 'foundations', 'networking'] },
    { id: 'sre-design', title: 'System Design & SRE', icon: '🏗️', track: 'sre-theory', lessons: ['system-design', 'sre'] },
    { id: 'sre-shell', title: 'The Shell', icon: '🐧', track: 'sre-linux', lessons: ['linux-basics', 'files-permissions', 'processes', 'text-processing'] },
    { id: 'sre-services', title: 'Services & Networks', icon: '🛠️', track: 'sre-linux', lessons: ['systemd', 'network-tools'] },
    { id: 'sre-performance', title: 'Performance & Scripting', icon: '📊', track: 'sre-linux', lessons: ['performance', 'bash-scripting'] },
    { id: 'sre-containers', title: 'Containers', icon: '📦', track: 'sre-k8s', lessons: ['docker-basics'] },
    { id: 'sre-kubernetes', title: 'Kubernetes', icon: '🎛️', track: 'sre-k8s', lessons: ['k8s-workloads', 'k8s-services-config', 'k8s-troubleshooting', 'k8s-debugging'] },
    { id: 'sre-capacity', title: 'Scheduling & Capacity', icon: '⚖️', track: 'sre-k8s', lessons: ['k8s-storage', 'k8s-scheduling', 'k8s-quotas'] },
    { id: 'sre-observability', title: 'Observability', icon: '🔭', track: 'sre-reliability', lessons: ['observability', 'prometheus-ui', 'alertmanager-ui', 'grafana-dashboards', 'loki-explore', 'grafana-alerting'] },
    { id: 'sre-tracing', title: 'Distributed Tracing', icon: '🧵', track: 'sre-reliability', lessons: ['sre-tracing'] },
    { id: 'slo-error-budgets', title: 'SLOs & Error Budgets', icon: '🎯', track: 'sre-reliability', lessons: ['sre-slos'] },
    { id: 'sre-incidents', title: 'Incident Response', icon: '🚨', track: 'sre-reliability', lessons: ['security', 'incident-response'] },
    { id: 'sre-oncall', title: 'On Call & Postmortems', icon: '📟', track: 'sre-reliability', lessons: ['sre-oncall'] },
    { id: 'sre-chaos', title: 'Chaos Engineering', icon: '🎲', track: 'sre-reliability', lessons: ['chaos-engineering'] },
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
    { id: 'pe-theory', title: 'Theory & interviews', description: 'Knowledge checks on the ideas behind platforms. Open any time.' },
    { id: 'pe-foundations', title: 'Linux & containers', description: 'What every workload on the platform is made of' },
    { id: 'pe-k8s', title: 'Kubernetes platform', description: 'Run, secure and share clusters' },
    { id: 'pe-delivery', title: 'Delivery & GitOps', description: 'From a commit to a running service' },
    { id: 'pe-infra', title: 'Infrastructure & self-service', description: 'Cloud, Terraform, secrets and Crossplane' },
    { id: 'pe-paved', title: 'Platform engineering', description: 'Tenants, golden paths and guardrails' },
  ],
  branches: [
    { id: 'pe-concepts', title: 'Core Concepts & Design', icon: '🧭', track: 'pe-theory', lessons: ['first-job', 'foundations', 'system-design'] },
    { id: 'pe-shell', title: 'The Shell', icon: '🐧', track: 'pe-foundations', lessons: ['linux-basics', 'files-permissions', 'processes', 'text-processing'] },
    { id: 'pe-containers', title: 'Containers', icon: '📦', track: 'pe-foundations', lessons: ['docker-basics', 'images-dockerfile'] },
    { id: 'pe-services', title: 'Services & Networks', icon: '🛠️', track: 'pe-foundations', lessons: ['systemd', 'network-tools'] },
    { id: 'pe-workloads', title: 'Workloads', icon: '🎛️', track: 'pe-k8s', lessons: ['k8s-workloads', 'k8s-services-config', 'k8s-troubleshooting', 'k8s-debugging'] },
    { id: 'pe-cluster', title: 'Storage & Scheduling', icon: '⚖️', track: 'pe-k8s', lessons: ['k8s-storage', 'k8s-scheduling', 'k8s-quotas'] },
    { id: 'pe-access', title: 'Traffic, Access & Packaging', icon: '🔐', track: 'pe-k8s', lessons: ['k8s-ingress-netpol', 'k8s-rbac-helm', 'headlamp-ui', 'kustomize', 'k8s-security'] },
    { id: 'pe-ci', title: 'CI/CD', icon: '🔁', track: 'pe-delivery', lessons: ['ci-github-actions', 'github-ui', 'pipeline-design-gitlab', 'jenkins-pipelines', 'deployment-strategies'] },
    { id: 'pe-gitops', title: 'GitOps', icon: '⛵', track: 'pe-delivery', lessons: ['gitops-argocd', 'argocd-ui'] },
    { id: 'pe-iac', title: 'Cloud & Terraform', icon: '🏗️', track: 'pe-infra', lessons: ['aws-fundamentals', 'terraform-basics', 'terraform-patterns'] },
    { id: 'pe-secrets', title: 'Observability, Security & Secrets', icon: '🔑', track: 'pe-infra', lessons: ['observability', 'security', 'secrets-vault', 'vault-ui'] },
    { id: 'pe-selfservice', title: 'Self-Service (Crossplane)', icon: '🧩', track: 'pe-infra', lessons: ['platform-crossplane'] },
    { id: 'pe-tenancy', title: 'Multi-Tenancy', icon: '🏘️', track: 'pe-paved', lessons: ['pe-tenancy'] },
    { id: 'pe-golden-paths', title: 'Golden Paths & Guardrails', icon: '🛤️', track: 'pe-paved', lessons: ['pe-golden-paths'] },
    { id: 'pe-policy', title: 'Policy as Code (Kyverno)', icon: '📏', track: 'pe-paved', lessons: ['policy-as-code'] },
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
    { id: 'cl-theory', title: 'Theory & interviews', description: 'Knowledge checks on the ideas behind cloud architecture. Open any time.' },
    { id: 'cl-linux', title: 'Linux & networking', description: 'The servers and networks every cloud runs on' },
    { id: 'cl-aws', title: 'AWS', description: 'Accounts, identity, networks and cost' },
    { id: 'cl-iac', title: 'Infrastructure as code', description: 'Terraform, golden images and configuration management' },
  ],
  branches: [
    { id: 'cl-concepts', title: 'Core Concepts', icon: '🧭', track: 'cl-theory', lessons: ['first-job', 'foundations', 'networking'] },
    { id: 'cl-design', title: 'Storage & System Design', icon: '🏗️', track: 'cl-theory', lessons: ['storage-databases', 'system-design'] },
    { id: 'cl-shell', title: 'The Shell', icon: '🐧', track: 'cl-linux', lessons: ['linux-basics', 'files-permissions', 'processes', 'text-processing'] },
    { id: 'cl-services', title: 'Services & Networks', icon: '🛠️', track: 'cl-linux', lessons: ['systemd', 'network-tools', 'linux-networking'] },
    { id: 'cl-automation', title: 'Performance & Scripting', icon: '📊', track: 'cl-linux', lessons: ['performance', 'bash-scripting', 'docker-basics'] },
    { id: 'cl-aws-basics', title: 'AWS Fundamentals', icon: '☁️', track: 'cl-aws', lessons: ['aws-fundamentals'] },
    { id: 'cl-console', title: 'The AWS Console', icon: '🖥️', track: 'cl-aws', lessons: ['cl-console'] },
    { id: 'cl-iam', title: 'IAM & Least Privilege', icon: '🔐', track: 'cl-aws', lessons: ['cl-iam'] },
    { id: 'cl-vpc', title: 'VPC Design', icon: '🌐', track: 'cl-aws', lessons: ['cl-vpc'] },
    { id: 'cl-elb', title: 'Load Balancing & Auto Scaling', icon: '⚖️', track: 'cl-aws', lessons: ['cl-elb'] },
    { id: 'cl-rds', title: 'Managed Databases (RDS)', icon: '🛢️', track: 'cl-aws', lessons: ['cl-rds'] },
    { id: 'cl-monitoring', title: 'Alarms & Automation', icon: '🚨', track: 'cl-aws', lessons: ['cl-monitoring'] },
    { id: 'cl-finops', title: 'Cost (FinOps)', icon: '💰', track: 'cl-aws', lessons: ['finops'] },
    { id: 'cl-terraform', title: 'Terraform', icon: '🏗️', track: 'cl-iac', lessons: ['terraform-basics', 'terraform-patterns'] },
    { id: 'cl-images', title: 'Images & Configuration', icon: '📦', track: 'cl-iac', lessons: ['packer', 'ansible'] },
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
    { id: 'lx-theory', title: 'Theory & interviews', description: 'Knowledge checks on the ideas behind running systems. Open any time.' },
    { id: 'lx-shell', title: 'The shell', description: 'Files, permissions, processes and text' },
    { id: 'lx-system', title: 'Running the system', description: 'Services, performance, scripts, users, jobs and disks' },
    { id: 'lx-network', title: 'Network services', description: 'Web servers, routing, firewalls and DNS' },
    { id: 'lx-automation', title: 'Automation', description: 'The same server, described as code' },
  ],
  branches: [
    { id: 'lx-concepts', title: 'Core Concepts', icon: '🧭', track: 'lx-theory', lessons: ['first-job', 'foundations', 'networking'] },
    { id: 'lx-shell', title: 'The Shell', icon: '📁', track: 'lx-shell', lessons: ['linux-basics', 'files-permissions', 'processes', 'text-processing'] },
    { id: 'lx-services', title: 'Services & Networks', icon: '🛠️', track: 'lx-system', lessons: ['systemd', 'network-tools'] },
    { id: 'lx-performance', title: 'Performance & Scripting', icon: '📊', track: 'lx-system', lessons: ['performance', 'bash-scripting'] },
    { id: 'lx-users', title: 'Users & Scheduled Jobs', icon: '👥', track: 'lx-system', lessons: ['users-sudo', 'cron-logs'] },
    { id: 'lx-storage', title: 'Disks, LVM & Swap', icon: '💽', track: 'lx-system', lessons: ['storage-lvm'] },
    { id: 'lx-web', title: 'Web Servers & HTTPS', icon: '🌍', track: 'lx-network', lessons: ['web-servers', 'https-nginx', 'letsencrypt'] },
    { id: 'lx-network', title: 'Routing, Firewalls & DNS', icon: '🧱', track: 'lx-network', lessons: ['linux-networking', 'firewalls', 'dns-servers'] },
    { id: 'lx-automation', title: 'Configuration Management', icon: '📜', track: 'lx-automation', lessons: ['ansible'] },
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
    { id: 'dso-theory', title: 'Theory & interviews', description: 'Knowledge checks on the ideas behind secure delivery. Open any time.' },
    { id: 'dso-foundations', title: 'Foundations', description: 'The shell, Git and containers every pipeline runs on' },
    { id: 'dso-k8s', title: 'Kubernetes', description: 'Workloads, traffic and access control' },
    { id: 'dso-security', title: 'Securing the stack', description: 'Scanning, secrets, workload and runtime security, policy as code' },
    { id: 'dso-pipeline', title: 'The secure pipeline', description: 'CI/CD with security checks, signed images and cloud identity' },
  ],
  branches: [
    { id: 'dso-concepts', title: 'Core Concepts', icon: '🧭', track: 'dso-theory', lessons: ['first-job', 'foundations', 'networking'] },
    { id: 'dso-shell', title: 'The Shell', icon: '🐧', track: 'dso-foundations', lessons: ['linux-basics', 'files-permissions', 'processes', 'text-processing'] },
    { id: 'dso-services', title: 'Services & Networks', icon: '🛠️', track: 'dso-foundations', lessons: ['systemd', 'network-tools'] },
    { id: 'dso-git', title: 'Git', icon: '🌿', track: 'dso-foundations', lessons: ['git-basics', 'git-branching', 'git-remotes'] },
    { id: 'dso-containers', title: 'Containers', icon: '📦', track: 'dso-foundations', lessons: ['docker-basics', 'images-dockerfile'] },
    { id: 'dso-workloads', title: 'Workloads', icon: '🎛️', track: 'dso-k8s', lessons: ['k8s-workloads', 'k8s-services-config', 'k8s-troubleshooting', 'k8s-storage', 'k8s-scheduling'] },
    { id: 'dso-access', title: 'Traffic & Access', icon: '🔐', track: 'dso-k8s', lessons: ['k8s-ingress-netpol', 'k8s-rbac-helm'] },
    { id: 'dso-essentials', title: 'Scanning & Incidents', icon: '🛡️', track: 'dso-security', lessons: ['observability', 'security', 'incident-response'] },
    { id: 'dso-secrets', title: 'Secrets Management', icon: '🔑', track: 'dso-security', lessons: ['secrets-vault', 'vault-ui'] },
    { id: 'dso-workload-security', title: 'Workload & Runtime Security', icon: '🔒', track: 'dso-security', lessons: ['k8s-security', 'k8s-runtime-security'] },
    { id: 'dso-policy', title: 'Policy as Code', icon: '📏', track: 'dso-security', lessons: ['policy-as-code'] },
    { id: 'dso-cicd', title: 'CI/CD', icon: '🔁', track: 'dso-pipeline', lessons: ['ci-github-actions', 'github-ui'] },
    { id: 'dso-ci', title: 'Security in CI', icon: '✍️', track: 'dso-pipeline', lessons: ['security-in-ci'] },
    { id: 'dso-cloud', title: 'Cloud Identity', icon: '☁️', track: 'dso-pipeline', lessons: ['aws-fundamentals', 'cl-iam'] },
  ],
  capstones: ['ship-the-shop'],
  exams: ['cks'],
  examSims: ['cks-sim'],
};

/**
 * Database Reliability Engineer (step 179, CONTENT_ROADMAP 1.3): the Linux servers PostgreSQL runs on,
 * PostgreSQL itself, Kafka, managed databases on AWS, then observability and on-call, plus its own
 * lessons in `src/content/dbre/` (replication and failover, migrations without downtime).
 */
const DBRE: Roadmap = {
  id: 'dbre',
  title: 'Database Reliability Engineer',
  icon: '🗄️',
  description: 'Databases that stay up: the servers they run on, PostgreSQL operations, replication and failover, migrations without downtime, Kafka, managed databases, monitoring and on-call.',
  tracks: [
    { id: 'dbre-theory', title: 'Theory & interviews', description: 'Knowledge checks on storage, databases and reliability. Open any time.' },
    { id: 'dbre-linux', title: 'The database server', description: 'The Linux machine under the database: shell, services, disks and the network' },
    { id: 'dbre-db', title: 'Databases', description: 'PostgreSQL in production: access, backups, replication, failover and migrations' },
    { id: 'dbre-cloud', title: 'Managed databases', description: 'PostgreSQL on Amazon RDS' },
    { id: 'dbre-ops', title: 'Observability & on-call', description: 'Containers, metrics and alerts, SLOs and incidents' },
  ],
  branches: [
    { id: 'dbre-concepts', title: 'Core Concepts', icon: '🧭', track: 'dbre-theory', lessons: ['first-job', 'foundations', 'networking', 'storage-databases', 'sre', 'system-design'] },
    { id: 'dbre-shell', title: 'The Shell', icon: '📁', track: 'dbre-linux', lessons: ['linux-basics', 'files-permissions', 'processes', 'text-processing'] },
    { id: 'dbre-services', title: 'Services & Performance', icon: '🛠️', track: 'dbre-linux', lessons: ['systemd', 'network-tools', 'performance', 'bash-scripting'] },
    { id: 'dbre-admin', title: 'Users, Jobs & Disks', icon: '💽', track: 'dbre-linux', lessons: ['users-sudo', 'cron-logs', 'storage-lvm'] },
    { id: 'dbre-network', title: 'Proxies & Firewalls', icon: '🧱', track: 'dbre-linux', lessons: ['web-servers', 'firewalls'] },
    { id: 'dbre-postgres', title: 'Running PostgreSQL', icon: '🐘', track: 'dbre-db', lessons: ['database-ops'] },
    { id: 'dbre-replication', title: 'Replication & Failover', icon: '🔁', track: 'dbre-db', lessons: ['dbre-replication'] },
    { id: 'dbre-migrations', title: 'Migrations without Downtime', icon: '🧬', track: 'dbre-db', lessons: ['dbre-migrations'] },
    { id: 'dbre-console', title: 'Database Console', icon: '🗄️', track: 'dbre-db', lessons: ['pgadmin-ui'] },
    { id: 'dbre-streaming', title: 'Event Streaming', icon: '📨', track: 'dbre-db', lessons: ['kafka'] },
    { id: 'dbre-rds', title: 'Amazon RDS', icon: '☁️', track: 'dbre-cloud', lessons: ['aws-fundamentals', 'cl-vpc', 'cl-rds'] },
    { id: 'dbre-containers', title: 'Containers & Kubernetes', icon: '📦', track: 'dbre-ops', lessons: ['docker-basics', 'k8s-workloads', 'k8s-services-config', 'k8s-troubleshooting', 'k8s-storage'] },
    { id: 'dbre-observability', title: 'Metrics, Logs & Dashboards', icon: '📈', track: 'dbre-ops', lessons: ['observability', 'grafana-dashboards'] },
    { id: 'dbre-oncall', title: 'SLOs & On-call', icon: '📟', track: 'dbre-ops', lessons: ['sre-slos', 'sre-oncall', 'security', 'incident-response'] },
  ],
  capstones: ['build-a-server', 'three-tier'],
  exams: ['lfcs', 'aws'],
  examSims: ['lfcs-sim'],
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
    { id: 'jr-week1', title: 'Week 1: Orientation', description: 'How the team works, and the words everyone uses' },
    { id: 'jr-month1', title: 'Month 1: The server', description: 'The Linux shell, services, the network and scripts' },
    { id: 'jr-month2', title: 'Month 2: Containers & cloud', description: 'Docker, the first Kubernetes lessons and AWS' },
    { id: 'jr-month3', title: 'Month 3: On call', description: 'Metrics and alerts, security, incidents, then deeper Kubernetes' },
  ],
  branches: [
    { id: 'jr-orientation', title: 'Your First Job', icon: '🌱', track: 'jr-week1' },
    { id: 'jr-concepts', title: 'Core Concepts', icon: '🧭', track: 'jr-week1', lessons: ['foundations', 'networking'] },
    { id: 'jr-shell', title: 'The Shell', icon: '📁', track: 'jr-month1', lessons: ['linux-basics', 'files-permissions', 'processes', 'text-processing'] },
    { id: 'jr-services', title: 'Services, Networks & Scripts', icon: '🛠️', track: 'jr-month1', lessons: ['systemd', 'network-tools', 'performance', 'bash-scripting'] },
    { id: 'jr-containers', title: 'Containers & Kubernetes', icon: '📦', track: 'jr-month2', lessons: ['docker-basics', 'k8s-workloads', 'k8s-services-config', 'k8s-troubleshooting'] },
    { id: 'jr-cloud', title: 'AWS Fundamentals', icon: '☁️', track: 'jr-month2', lessons: ['aws-fundamentals'] },
    { id: 'jr-oncall', title: 'Observability, Security & Incidents', icon: '📟', track: 'jr-month3', lessons: ['observability', 'security', 'incident-response'] },
    { id: 'jr-k8s-more', title: 'More Kubernetes', icon: '⚙', track: 'jr-month3', lessons: ['k8s-storage', 'k8s-scheduling'] },
    { id: 'jr-interviews', title: 'Interview Prep', icon: '🏗️', track: 'jr-month3', lessons: ['system-design'] },
  ],
  capstones: ['build-a-server'],
  exams: ['lfcs'],
};

export const ROADMAPS: Roadmap[] = [DEVOPS, SRE, PLATFORM, CLOUD, LINUX, DEVSECOPS, DBRE, ML_ENGINEER, JUNIOR];
export const DEFAULT_ROADMAP: RoadmapId = 'devops';

export function findRoadmap(id: string | undefined): Roadmap {
  return ROADMAPS.find((r) => r.id === id) ?? DEVOPS;
}

export const isRoadmapId = (id: unknown): id is RoadmapId => ROADMAPS.some((r) => r.id === id);
