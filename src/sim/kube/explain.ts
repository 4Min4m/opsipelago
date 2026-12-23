/**
 * The schema `kubectl explain` prints: field names, types and required markers as the API defines them, with
 * short descriptions written for the lab (not the API's own text). Covers the kinds lessons use; other kinds
 * say so.
 */

export interface Field {
  /** Type as kubectl prints it: string, integer, boolean, Object, map[string]string, []Container, … */
  type: string;
  desc: string;
  required?: boolean;
  /** A named type's fields (by type name, without the [] prefix). */
}

export interface TypeDef {
  desc: string;
  fields: Record<string, Field>;
}

const f = (type: string, desc: string, required = false): Field => ({ type, desc, ...(required ? { required: true } : {}) });

const MORE = (anchor: string) => `More info: https://kubernetes.io/docs/${anchor}`;

export const TYPES: Record<string, TypeDef> = {
  ObjectMeta: {
    desc: 'ObjectMeta is metadata that all persisted resources must have, which includes all objects users must create.',
    fields: {
      annotations: f('map[string]string', 'Unstructured key/value data that tools and controllers keep on the object. Not used to select objects.'),
      creationTimestamp: f('string', 'When the server created this object (RFC 3339, UTC). Set by the system; read-only.'),
      deletionTimestamp: f('string', 'When the object will be deleted. Set by the server once a graceful deletion was requested; read-only.'),
      finalizers: f('[]string', 'Names of things that must be cleaned up before the object is removed from the registry.'),
      generateName: f('string', 'Prefix the server uses to generate a unique name when name is not given.'),
      generation: f('integer', 'A number the server increases each time the desired state (spec) changes. Read-only.'),
      labels: f('map[string]string', 'Key/value pairs used to organize and select objects (by Services, ReplicaSets, kubectl -l).'),
      managedFields: f('[]ManagedFieldsEntry', 'Which field managers own which fields (server-side apply). Internal bookkeeping.'),
      name: f('string', 'Unique name within a namespace. Required when creating, unless generateName is used. Cannot be updated.'),
      namespace: f('string', 'The namespace the object lives in. Empty for cluster-scoped objects. Cannot be updated.'),
      ownerReferences: f('[]OwnerReference', 'Objects this one depends on; when all owners are deleted, the garbage collector deletes this one.'),
      resourceVersion: f('string', 'Opaque version the server uses for optimistic concurrency and watches. Read-only.'),
      uid: f('string', 'Unique ID of this object in time and space. Set by the server; read-only.'),
    },
  },
  LabelSelector: {
    desc: 'A label selector is a label query over a set of resources. The requirements of matchLabels and matchExpressions are ANDed.',
    fields: {
      matchExpressions: f('[]LabelSelectorRequirement', 'A list of label selector requirements (key, operator, values). All must match.'),
      matchLabels: f('map[string]string', 'Labels that must all be present with these exact values.'),
    },
  },
  LabelSelectorRequirement: {
    desc: 'A selector that contains values, a key, and an operator that relates the key and values.',
    fields: {
      key: f('string', 'The label key the selector applies to.', true),
      operator: f('string', 'How the key relates to the values: In, NotIn, Exists or DoesNotExist.', true),
      values: f('[]string', 'Values for In and NotIn (non-empty); must be empty for Exists and DoesNotExist.'),
    },
  },
  PodTemplateSpec: {
    desc: 'PodTemplateSpec describes the data a pod should have when created from a template.',
    fields: {
      metadata: f('ObjectMeta', 'Metadata of the pods created from this template (their labels must match the selector).'),
      spec: f('PodSpec', 'The desired behavior of the pods.'),
    },
  },
  PodSpec: {
    desc: 'PodSpec is a description of a pod.',
    fields: {
      activeDeadlineSeconds: f('integer', 'Seconds the pod may be active before the system marks it failed and kills its containers.'),
      affinity: f('Affinity', "The pod's scheduling constraints: node affinity, pod affinity and anti-affinity."),
      automountServiceAccountToken: f('boolean', 'Whether a service account token is mounted into the pod automatically.'),
      containers: f('[]Container', 'The containers of the pod. There must be at least one. Cannot be updated.', true),
      dnsPolicy: f('string', 'DNS policy for the pod: ClusterFirst (default), ClusterFirstWithHostNet, Default or None.'),
      enableServiceLinks: f('boolean', "Whether information about Services is put into the pod's environment variables. Defaults to true."),
      ephemeralContainers: f('[]EphemeralContainer', 'Containers added to a running pod for debugging (kubectl debug). Cannot be set at creation.'),
      hostIPC: f('boolean', "Use the host's IPC namespace. Defaults to false."),
      hostNetwork: f('boolean', "Use the host's network namespace: the pod gets the node's IP and ports. Defaults to false."),
      hostPID: f('boolean', "Use the host's PID namespace: the pod sees the node's processes. Defaults to false."),
      hostname: f('string', "The pod's hostname. Defaults to the pod's name."),
      imagePullSecrets: f('[]LocalObjectReference', 'Secrets in the same namespace used to pull images from private registries.'),
      initContainers: f('[]Container', 'Containers that run to completion, one at a time and in order, before the app containers start.'),
      nodeName: f('string', 'Schedule the pod onto this node directly, skipping the scheduler.'),
      nodeSelector: f('map[string]string', "Labels a node must have for the pod to be scheduled there."),
      priorityClassName: f('string', "Name of the PriorityClass that sets the pod's priority (higher priority pods can preempt lower ones)."),
      restartPolicy: f('string', 'Restart policy for all containers: Always (default), OnFailure or Never.'),
      runtimeClassName: f('string', 'The RuntimeClass to run the pod with (for example a sandboxed runtime such as gVisor).'),
      schedulerName: f('string', 'The scheduler that places this pod. Defaults to the default scheduler.'),
      securityContext: f('PodSecurityContext', 'Pod-level security settings and common container settings.'),
      serviceAccount: f('string', 'Deprecated alias for serviceAccountName.'),
      serviceAccountName: f('string', 'The ServiceAccount the pod runs as. Defaults to "default".'),
      shareProcessNamespace: f('boolean', "Share one process namespace between the pod's containers: they see and can signal each other's processes. Defaults to false."),
      subdomain: f('string', 'With hostname, gives the pod the DNS name <hostname>.<subdomain>.<namespace>.svc.<cluster-domain>.'),
      terminationGracePeriodSeconds: f('integer', 'Seconds the pod gets to stop after SIGTERM before it is killed with SIGKILL. Defaults to 30.'),
      tolerations: f('[]Toleration', 'Taints this pod tolerates.'),
      topologySpreadConstraints: f('[]TopologySpreadConstraint', 'How to spread matching pods across zones, nodes or other topology domains.'),
      volumes: f('[]Volume', "Volumes that the pod's containers can mount."),
    },
  },
  Container: {
    desc: 'A single application container that you want to run within a pod.',
    fields: {
      args: f('[]string', "Arguments to the entrypoint; replace the image's CMD. $(VAR) is expanded from the container's environment."),
      command: f('[]string', "Entrypoint array; replaces the image's ENTRYPOINT. Not run in a shell. Cannot be updated."),
      env: f('[]EnvVar', 'Environment variables to set in the container. Cannot be updated.'),
      envFrom: f('[]EnvFromSource', 'Sources (ConfigMaps, Secrets) whose keys all become environment variables. Cannot be updated.'),
      image: f('string', 'Container image name, e.g. nginx:1.27 or registry.example.com/team/app@sha256:…'),
      imagePullPolicy: f('string', 'When to pull the image: Always, Never or IfNotPresent. Defaults to Always for :latest, else IfNotPresent.'),
      lifecycle: f('Lifecycle', 'Actions the kubelet runs after the container starts (postStart) and before it stops (preStop).'),
      livenessProbe: f('Probe', 'Periodic probe of container liveness. The container is restarted if the probe fails. Cannot be updated.'),
      name: f('string', 'Name of the container (a DNS label), unique within the pod. Cannot be updated.', true),
      ports: f('[]ContainerPort', 'Ports the container exposes. Informational: a port not listed here can still be reached.'),
      readinessProbe: f('Probe', 'Periodic probe of container readiness. The pod is removed from Service endpoints while it fails. Cannot be updated.'),
      resources: f('ResourceRequirements', 'Compute resources (CPU, memory) the container requests and may use at most.'),
      securityContext: f('SecurityContext', 'Security options the container runs with; they override the pod-level settings.'),
      startupProbe: f('Probe', 'Probe that must succeed once before liveness and readiness probes start. Gives slow starters time. Cannot be updated.'),
      stdin: f('boolean', 'Keep a buffer for stdin open in the container runtime. Defaults to false.'),
      terminationMessagePath: f('string', 'File the container writes its termination message to. Defaults to /dev/termination-log.'),
      terminationMessagePolicy: f('string', 'File (default) or FallbackToLogsOnError: use the end of the log when the file is empty.'),
      tty: f('boolean', 'Allocate a TTY for the container (needs stdin). Defaults to false.'),
      volumeMounts: f('[]VolumeMount', "Pod volumes to mount into the container's filesystem. Cannot be updated."),
      workingDir: f('string', "The container's working directory. Defaults to the image's WORKDIR."),
    },
  },
  EphemeralContainer: {
    desc: 'A temporary container added to an existing pod for user-initiated activities such as debugging. It has no resource guarantees, is never restarted, and cannot be removed once added.',
    fields: {
      args: f('[]string', "Arguments to the entrypoint; replace the image's CMD."),
      command: f('[]string', "Entrypoint array; replaces the image's ENTRYPOINT."),
      env: f('[]EnvVar', 'Environment variables to set in the container.'),
      image: f('string', 'Container image name.'),
      imagePullPolicy: f('string', 'When to pull the image: Always, Never or IfNotPresent.'),
      name: f('string', 'Name of the ephemeral container, unique among all containers of the pod.', true),
      securityContext: f('SecurityContext', 'Security options the container runs with.'),
      stdin: f('boolean', 'Keep a buffer for stdin open. Defaults to false.'),
      targetContainerName: f('string', "Share this container's process namespace: the debug container sees and can inspect its processes (and its filesystem through /proc/<pid>/root)."),
      tty: f('boolean', 'Allocate a TTY (needs stdin). Defaults to false.'),
      volumeMounts: f('[]VolumeMount', "Pod volumes to mount into the container's filesystem."),
    },
  },
  EnvVar: {
    desc: 'EnvVar represents an environment variable present in a Container.',
    fields: {
      name: f('string', 'Name of the environment variable.', true),
      value: f('string', 'The value. $(VAR) references to earlier variables are expanded. Defaults to "".'),
      valueFrom: f('EnvVarSource', "Where the value comes from (a ConfigMap or Secret key, a pod field). Cannot be used with value."),
    },
  },
  EnvVarSource: {
    desc: "EnvVarSource represents a source for the value of an EnvVar.",
    fields: {
      configMapKeyRef: f('ConfigMapKeySelector', 'A key of a ConfigMap.'),
      fieldRef: f('ObjectFieldSelector', 'A field of the pod: metadata.name, metadata.namespace, spec.nodeName, status.podIP, …'),
      resourceFieldRef: f('ResourceFieldSelector', "A resource of the container: limits.cpu, requests.memory, …"),
      secretKeyRef: f('SecretKeySelector', 'A key of a Secret in the pod\'s namespace.'),
    },
  },
  ConfigMapKeySelector: {
    desc: 'Selects a key from a ConfigMap.',
    fields: {
      key: f('string', 'The key to select.', true),
      name: f('string', 'Name of the ConfigMap.'),
      optional: f('boolean', 'Whether the ConfigMap or its key may be missing.'),
    },
  },
  SecretKeySelector: {
    desc: 'SecretKeySelector selects a key of a Secret.',
    fields: {
      key: f('string', 'The key of the secret to select from.', true),
      name: f('string', 'Name of the Secret.'),
      optional: f('boolean', 'Whether the Secret or its key may be missing.'),
    },
  },
  EnvFromSource: {
    desc: 'EnvFromSource represents the source of a set of ConfigMaps or Secrets.',
    fields: {
      configMapRef: f('ConfigMapEnvSource', 'The ConfigMap to take every key from.'),
      prefix: f('string', 'A prefix added to every variable name.'),
      secretRef: f('SecretEnvSource', 'The Secret to take every key from.'),
    },
  },
  ContainerPort: {
    desc: 'ContainerPort represents a network port in a single container.',
    fields: {
      containerPort: f('integer', "Port number on the pod's IP address (1-65535).", true),
      hostPort: f('integer', 'Port number to expose on the host. Most containers do not need this.'),
      name: f('string', 'A name for the port (IANA_SVC_NAME), unique in the pod; Services and probes can refer to it.'),
      protocol: f('string', 'TCP (default), UDP or SCTP.'),
    },
  },
  Probe: {
    desc: 'Probe describes a health check to be performed against a container to determine whether it is alive or ready to receive traffic.',
    fields: {
      exec: f('ExecAction', 'Run a command in the container; exit code 0 is healthy.'),
      failureThreshold: f('integer', 'Consecutive failures after which the probe counts as failed. Defaults to 3. Minimum value is 1.'),
      grpc: f('GRPCAction', 'Call the gRPC health checking protocol on a port.'),
      httpGet: f('HTTPGetAction', 'Send an HTTP GET; a status from 200 to 399 is healthy.'),
      initialDelaySeconds: f('integer', 'Seconds after the container started before the first probe.'),
      periodSeconds: f('integer', 'How often (in seconds) to run the probe. Defaults to 10. Minimum value is 1.'),
      successThreshold: f('integer', 'Consecutive successes after a failure to count as healthy again. Defaults to 1; must be 1 for liveness and startup.'),
      tcpSocket: f('TCPSocketAction', 'Open a TCP connection to a port; a connection is healthy.'),
      terminationGracePeriodSeconds: f('integer', "Grace period for a container killed by this probe; overrides the pod's terminationGracePeriodSeconds."),
      timeoutSeconds: f('integer', 'Seconds after which the probe times out. Defaults to 1. Minimum value is 1.'),
    },
  },
  ExecAction: {
    desc: 'ExecAction describes a "run in container" action.',
    fields: { command: f('[]string', 'Command line to run inside the container (not in a shell; call one explicitly for pipes). Exit status 0 is healthy.') },
  },
  HTTPGetAction: {
    desc: 'HTTPGetAction describes an action based on HTTP Get requests.',
    fields: {
      host: f('string', 'Host name to connect to. Defaults to the pod IP.'),
      httpHeaders: f('[]HTTPHeader', 'Custom headers to set in the request.'),
      path: f('string', 'Path to access on the HTTP server.'),
      port: f('IntOrString', 'Number or name of the port to access on the container.', true),
      scheme: f('string', 'HTTP (default) or HTTPS.'),
    },
  },
  TCPSocketAction: {
    desc: 'TCPSocketAction describes an action based on opening a socket.',
    fields: {
      host: f('string', 'Host name to connect to. Defaults to the pod IP.'),
      port: f('IntOrString', 'Number or name of the port to access on the container.', true),
    },
  },
  ResourceRequirements: {
    desc: 'ResourceRequirements describes the compute resource requirements.',
    fields: {
      claims: f('[]ResourceClaim', 'Dynamically allocated resources (DRA) used by this container.'),
      limits: f('map[string]Quantity', 'The most of each resource the container may use (memory over it: OOMKilled; CPU over it: throttled).'),
      requests: f('map[string]Quantity', 'The resources the scheduler reserves for the container. Default to the limits when only those are set.'),
    },
  },
  SecurityContext: {
    desc: 'SecurityContext holds security configuration that will be applied to a container.',
    fields: {
      allowPrivilegeEscalation: f('boolean', 'Whether a process can gain more privileges than its parent (no_new_privs). Always true when privileged or with CAP_SYS_ADMIN.'),
      capabilities: f('Capabilities', 'Linux capabilities to add to or drop from the runtime\'s default set.'),
      privileged: f('boolean', 'Run as privileged: like root on the host. Defaults to false.'),
      readOnlyRootFilesystem: f('boolean', "Mount the container's root filesystem read-only. Defaults to false."),
      runAsGroup: f('integer', 'GID to run the entrypoint of the container process.'),
      runAsNonRoot: f('boolean', 'Refuse to start the container if it would run as UID 0.'),
      runAsUser: f('integer', 'UID to run the entrypoint of the container process. Defaults to the image\'s USER.'),
      seccompProfile: f('SeccompProfile', 'The seccomp profile: RuntimeDefault, Localhost or Unconfined.'),
    },
  },
  Capabilities: {
    desc: 'Adds and removes POSIX capabilities from running containers.',
    fields: {
      add: f('[]string', 'Capabilities to add, e.g. NET_ADMIN.'),
      drop: f('[]string', 'Capabilities to drop, e.g. ALL.'),
    },
  },
  SeccompProfile: {
    desc: "SeccompProfile defines a pod/container's seccomp profile settings.",
    fields: {
      localhostProfile: f('string', 'Path of a profile file on the node, relative to the kubelet\'s seccomp directory. Only with type Localhost.'),
      type: f('string', 'RuntimeDefault, Localhost or Unconfined.', true),
    },
  },
  PodSecurityContext: {
    desc: 'PodSecurityContext holds pod-level security attributes and common container settings.',
    fields: {
      fsGroup: f('integer', 'A group that owns the pod\'s volumes and is added to every container\'s processes.'),
      runAsGroup: f('integer', 'GID for the entrypoint of every container.'),
      runAsNonRoot: f('boolean', 'Refuse to start containers that would run as UID 0.'),
      runAsUser: f('integer', 'UID for the entrypoint of every container.'),
      seccompProfile: f('SeccompProfile', 'The seccomp profile for every container.'),
      supplementalGroups: f('[]integer', 'Extra groups for the first process of every container.'),
      sysctls: f('[]Sysctl', 'Namespaced kernel parameters for the pod.'),
    },
  },
  VolumeMount: {
    desc: 'VolumeMount describes a mounting of a Volume within a container.',
    fields: {
      mountPath: f('string', 'Path in the container where the volume is mounted. Must not contain ":".', true),
      name: f('string', 'Must match the name of a volume of the pod.', true),
      readOnly: f('boolean', 'Mount read-only. Defaults to false.'),
      subPath: f('string', "A path inside the volume to mount instead of its root (a single key of a ConfigMap, for example)."),
    },
  },
  Volume: {
    desc: 'Volume represents a named volume in a pod that may be accessed by any container in the pod.',
    fields: {
      configMap: f('ConfigMapVolumeSource', 'A ConfigMap whose keys become files.'),
      emptyDir: f('EmptyDirVolumeSource', 'An empty directory that lives as long as the pod.'),
      hostPath: f('HostPathVolumeSource', 'A file or directory of the node the pod runs on. Mostly for system agents.'),
      name: f('string', 'Name of the volume (a DNS label), unique within the pod; volumeMounts refer to it.', true),
      persistentVolumeClaim: f('PersistentVolumeClaimVolumeSource', 'A PersistentVolumeClaim in the same namespace.'),
      projected: f('ProjectedVolumeSource', 'Several sources (Secrets, ConfigMaps, the downward API, a service account token) in one directory.'),
      secret: f('SecretVolumeSource', 'A Secret whose keys become files.'),
    },
  },
  ConfigMapVolumeSource: {
    desc: 'Adapts a ConfigMap into a volume.',
    fields: {
      defaultMode: f('integer', 'Mode bits of the files, 0000 to 0777 (YAML accepts octal like 0644). Defaults to 0644.'),
      items: f('[]KeyToPath', 'Only these keys, each to its own path. Without it, every key becomes a file named after it.'),
      name: f('string', 'Name of the ConfigMap.'),
      optional: f('boolean', 'Whether the ConfigMap or its keys may be missing.'),
    },
  },
  SecretVolumeSource: {
    desc: 'Adapts a Secret into a volume.',
    fields: {
      defaultMode: f('integer', 'Mode bits of the files. Defaults to 0644.'),
      items: f('[]KeyToPath', 'Only these keys, each to its own path.'),
      optional: f('boolean', 'Whether the Secret or its keys may be missing.'),
      secretName: f('string', "Name of the Secret in the pod's namespace."),
    },
  },
  KeyToPath: {
    desc: 'Maps a string key to a path within a volume.',
    fields: {
      key: f('string', 'The key to project.', true),
      mode: f('integer', 'Mode bits for this file.'),
      path: f('string', 'Relative path of the file to map the key to. May not contain "..".', true),
    },
  },
  EmptyDirVolumeSource: {
    desc: 'Represents an empty directory for a pod.',
    fields: {
      medium: f('string', 'Storage medium: "" (the node\'s disk) or Memory (tmpfs).'),
      sizeLimit: f('Quantity', 'Most local storage the volume may use; the pod is evicted above it.'),
    },
  },
  HostPathVolumeSource: {
    desc: 'Represents a host path mapped into a pod.',
    fields: {
      path: f('string', 'Path of the directory or file on the node.', true),
      type: f('string', 'What must be at the path: "" (no check), DirectoryOrCreate, Directory, FileOrCreate, File, Socket, CharDevice, BlockDevice.'),
    },
  },
  PersistentVolumeClaimVolumeSource: {
    desc: 'References the user\'s PVC in the same namespace.',
    fields: {
      claimName: f('string', 'Name of the PersistentVolumeClaim in the pod\'s namespace.', true),
      readOnly: f('boolean', 'Force the volume read-only. Defaults to false.'),
    },
  },
  Toleration: {
    desc: 'The pod this Toleration is attached to tolerates any taint that matches the triple <key,value,effect> using the matching operator <operator>.',
    fields: {
      effect: f('string', 'Taint effect to match: NoSchedule, PreferNoSchedule or NoExecute. Empty matches all effects.'),
      key: f('string', 'Taint key to match. Empty with operator Exists matches every taint.'),
      operator: f('string', 'Equal (default) or Exists (any value).'),
      tolerationSeconds: f('integer', 'For NoExecute: how long the pod stays bound after the taint appears.'),
      value: f('string', 'Taint value to match (with operator Equal).'),
    },
  },
  DeploymentSpec: {
    desc: 'DeploymentSpec is the specification of the desired behavior of the Deployment.',
    fields: {
      minReadySeconds: f('integer', 'Seconds a new pod must be ready, without crashing, to count as available. Defaults to 0.'),
      paused: f('boolean', 'Paused deployments are not rolled out when the template changes.'),
      progressDeadlineSeconds: f('integer', 'Seconds a rollout may make no progress before it is reported failed (ProgressDeadlineExceeded). Defaults to 600.'),
      replicas: f('integer', 'Number of desired pods. Defaults to 1.'),
      revisionHistoryLimit: f('integer', 'Old ReplicaSets kept for rollbacks. Defaults to 10.'),
      selector: f('LabelSelector', 'Label selector for the pods it manages. Must match the template\'s labels. Immutable.', true),
      strategy: f('DeploymentStrategy', 'How old pods are replaced by new ones.'),
      template: f('PodTemplateSpec', 'Template of the pods to create.', true),
    },
  },
  DeploymentStrategy: {
    desc: 'DeploymentStrategy describes how to replace existing pods with new ones.',
    fields: {
      rollingUpdate: f('RollingUpdateDeployment', 'Rolling update settings. Only with type RollingUpdate.'),
      type: f('string', 'RollingUpdate (default) or Recreate (all old pods are killed before new ones are created).'),
    },
  },
  RollingUpdateDeployment: {
    desc: 'Spec to control the desired behavior of rolling update.',
    fields: {
      maxSurge: f('IntOrString', 'Pods allowed above the desired count during the update (number or percentage). Defaults to 25%.'),
      maxUnavailable: f('IntOrString', 'Pods that may be unavailable during the update (number or percentage). Defaults to 25%.'),
    },
  },
  ServiceSpec: {
    desc: 'ServiceSpec describes the attributes that a user creates on a service.',
    fields: {
      clusterIP: f('string', 'The virtual IP of the Service. Assigned by the system; "None" makes a headless Service.'),
      externalTrafficPolicy: f('string', 'Cluster (default) or Local: whether external traffic may be sent to pods on other nodes.'),
      ports: f('[]ServicePort', 'The ports the Service exposes.'),
      selector: f('map[string]string', 'Labels of the pods the Service sends traffic to. Without it, endpoints are managed by hand.'),
      sessionAffinity: f('string', 'ClientIP (keep a client on one pod) or None (default).'),
      type: f('string', 'ClusterIP (default), NodePort, LoadBalancer or ExternalName.'),
    },
  },
  ServicePort: {
    desc: "ServicePort contains information on service's port.",
    fields: {
      appProtocol: f('string', 'The application protocol (a hint for implementations), e.g. http or kubernetes.io/h2c.'),
      name: f('string', 'Name of the port; required when there is more than one.'),
      nodePort: f('integer', 'The port on every node (NodePort and LoadBalancer). Allocated by the system when not set.'),
      port: f('integer', 'The port the Service listens on.', true),
      protocol: f('string', 'TCP (default), UDP or SCTP.'),
      targetPort: f('IntOrString', "Number or name of the port on the pods. Defaults to the value of port."),
    },
  },
  JobSpec: {
    desc: 'JobSpec describes how the job execution will look like.',
    fields: {
      activeDeadlineSeconds: f('integer', 'Seconds the Job may run before it is failed (DeadlineExceeded) and its pods are killed.'),
      backoffLimit: f('integer', 'Retries before the Job is marked failed. Defaults to 6.'),
      completions: f('integer', 'Successful pods needed for the Job to complete. Defaults to 1.'),
      parallelism: f('integer', 'Most pods the Job runs at once. Defaults to 1.'),
      selector: f('LabelSelector', 'Label query over the Job\'s pods. Usually generated.'),
      suspend: f('boolean', 'Suspend the Job: no new pods are created and running ones are stopped.'),
      template: f('PodTemplateSpec', 'Template of the pods; restartPolicy must be OnFailure or Never.', true),
      ttlSecondsAfterFinished: f('integer', 'Seconds after the Job finished before it (and its pods) is deleted automatically.'),
    },
  },
  CronJobSpec: {
    desc: 'CronJobSpec describes how the job execution will look like and when it will actually run.',
    fields: {
      concurrencyPolicy: f('string', 'Allow (default), Forbid (skip a run while one is active) or Replace (stop the active run).'),
      failedJobsHistoryLimit: f('integer', 'Failed Jobs kept. Defaults to 1.'),
      jobTemplate: f('JobTemplateSpec', 'The Job created at each run.', true),
      schedule: f('string', 'Schedule in Cron format, e.g. "*/5 * * * *".', true),
      startingDeadlineSeconds: f('integer', 'How late (in seconds) a missed run may still start.'),
      successfulJobsHistoryLimit: f('integer', 'Successful Jobs kept. Defaults to 3.'),
      suspend: f('boolean', 'Suspend future runs (running Jobs are not touched). Defaults to false.'),
      timeZone: f('string', 'Time zone of the schedule, e.g. Europe/Berlin. Defaults to the controller manager\'s.'),
    },
  },
  JobTemplateSpec: {
    desc: 'JobTemplateSpec describes the data a Job should have when created from a template.',
    fields: {
      metadata: f('ObjectMeta', 'Metadata of the Jobs created from this template.'),
      spec: f('JobSpec', 'The Job to create.'),
    },
  },
  PersistentVolumeClaimSpec: {
    desc: 'PersistentVolumeClaimSpec describes the common attributes of storage devices and allows a Source for provider-specific attributes.',
    fields: {
      accessModes: f('[]string', 'Wanted access modes: ReadWriteOnce, ReadOnlyMany, ReadWriteMany, ReadWriteOncePod.'),
      resources: f('VolumeResourceRequirements', 'The storage the claim requests (requests.storage).'),
      selector: f('LabelSelector', 'Label query over existing volumes to bind to.'),
      storageClassName: f('string', 'Name of the StorageClass. Empty string: no class (only pre-made volumes). Unset: the default class.'),
      volumeMode: f('string', 'Filesystem (default) or Block.'),
      volumeName: f('string', 'Bind to this PersistentVolume.'),
    },
  },
  VolumeResourceRequirements: {
    desc: 'VolumeResourceRequirements describes the storage resource requirements for a volume.',
    fields: {
      limits: f('map[string]Quantity', 'The most storage allowed.'),
      requests: f('map[string]Quantity', 'The storage requested, e.g. storage: 1Gi.'),
    },
  },
  NetworkPolicySpec: {
    desc: 'NetworkPolicySpec provides the specification of a NetworkPolicy.',
    fields: {
      egress: f('[]NetworkPolicyEgressRule', 'Traffic the selected pods may send (with policyTypes Egress). Empty: none.'),
      ingress: f('[]NetworkPolicyIngressRule', 'Traffic the selected pods may receive (with policyTypes Ingress). Empty: none.'),
      podSelector: f('LabelSelector', 'The pods the policy applies to. Empty ({}) selects every pod in the namespace.', true),
      policyTypes: f('[]string', 'Ingress, Egress or both. Defaults to Ingress (plus Egress when egress rules are given).'),
    },
  },
  NetworkPolicyIngressRule: {
    desc: 'NetworkPolicyIngressRule describes a particular set of traffic that is allowed to the pods matched by a NetworkPolicySpec\'s podSelector.',
    fields: {
      from: f('[]NetworkPolicyPeer', 'Sources allowed (pods, namespaces, IP blocks). Empty: every source.'),
      ports: f('[]NetworkPolicyPort', 'Ports allowed. Empty: every port.'),
    },
  },
  NetworkPolicyEgressRule: {
    desc: 'NetworkPolicyEgressRule describes a particular set of traffic that is allowed out of pods matched by a NetworkPolicySpec\'s podSelector.',
    fields: {
      ports: f('[]NetworkPolicyPort', 'Destination ports allowed. Empty: every port.'),
      to: f('[]NetworkPolicyPeer', 'Destinations allowed. Empty: every destination.'),
    },
  },
  IngressSpec: {
    desc: 'IngressSpec describes the Ingress the user wishes to exist.',
    fields: {
      defaultBackend: f('IngressBackend', 'Where requests that match no rule go.'),
      ingressClassName: f('string', 'Name of the IngressClass (the controller) that serves this Ingress.'),
      rules: f('[]IngressRule', 'Host and path rules.'),
      tls: f('[]IngressTLS', 'TLS settings: hosts and the Secret with their certificate.'),
    },
  },
  IngressRule: {
    desc: 'IngressRule represents the rules mapping the paths under a specified host to the related backend services.',
    fields: {
      host: f('string', 'The host name this rule applies to (may start with a "*." wildcard). Empty: every host.'),
      http: f('HTTPIngressRuleValue', 'The paths of this host.'),
    },
  },
  HTTPIngressRuleValue: {
    desc: 'HTTPIngressRuleValue is a list of http selectors pointing to backends.',
    fields: { paths: f('[]HTTPIngressPath', 'Paths and where they go.', true) },
  },
  HTTPIngressPath: {
    desc: 'HTTPIngressPath associates a path with a backend.',
    fields: {
      backend: f('IngressBackend', 'The Service (and port) requests are sent to.', true),
      path: f('string', 'The path to match, starting with "/".'),
      pathType: f('string', 'Exact, Prefix (by path element) or ImplementationSpecific.', true),
    },
  },
  IngressTLS: {
    desc: 'IngressTLS describes the transport layer security associated with an ingress.',
    fields: {
      hosts: f('[]string', 'Hosts the certificate covers.'),
      secretName: f('string', 'The Secret (type kubernetes.io/tls) holding the certificate and key.'),
    },
  },
};

interface Kind {
  group?: string;
  version: string;
  desc: string;
  fields: Record<string, Field>;
}

const top = (spec: string | null, specDesc: string, extra: Record<string, Field> = {}): Record<string, Field> => ({
  apiVersion: f('string', 'The versioned schema of this representation of an object, e.g. v1 or apps/v1.'),
  kind: f('string', 'The REST resource this object represents, in CamelCase.'),
  metadata: f('ObjectMeta', `Standard object's metadata. ${MORE('reference/using-api/api-concepts/')}`),
  ...(spec ? { spec: f(spec, specDesc) } : {}),
  ...extra,
});

const status = (desc: string) => ({ status: f('Object', `${desc} Written by the system; read-only.`) });

export const KINDS: Record<string, Kind> = {
  Pod: { version: 'v1', desc: 'Pod is a collection of containers that can run on a host. This resource is created by clients and scheduled onto hosts.', fields: top('PodSpec', 'Specification of the desired behavior of the pod.', status('Most recently observed status of the pod.')) },
  Deployment: { group: 'apps', version: 'v1', desc: 'Deployment enables declarative updates for Pods and ReplicaSets.', fields: top('DeploymentSpec', 'Specification of the desired behavior of the Deployment.', status('Most recently observed status of the Deployment.')) },
  Service: { version: 'v1', desc: 'Service is a named abstraction of software service (for example, mysql) consisting of local port (for example 3306) that the proxy listens on, and the selector that determines which pods will answer requests sent through the proxy.', fields: top('ServiceSpec', 'Spec defines the behavior of a service.', status('Most recently observed status of the service.')) },
  ConfigMap: {
    version: 'v1',
    desc: 'ConfigMap holds configuration data for pods to consume.',
    fields: {
      ...top(null, ''),
      binaryData: f('map[string]string', 'Binary values (base64). Keys must not also be in data.'),
      data: f('map[string]string', 'The configuration data as strings.'),
      immutable: f('boolean', 'If true, the data can never be changed (only the object deleted).'),
    },
  },
  Secret: {
    version: 'v1',
    desc: 'Secret holds secret data of a certain type. The total bytes of the values in the Data field must be less than MaxSecretSize bytes.',
    fields: {
      ...top(null, ''),
      data: f('map[string]string', 'The secret values, base64-encoded.'),
      immutable: f('boolean', 'If true, the data can never be changed (only the object deleted).'),
      stringData: f('map[string]string', 'Write-only convenience: plain-text values that are base64-encoded into data on write.'),
      type: f('string', 'Used to handle the secret data programmatically, e.g. Opaque or kubernetes.io/tls.'),
    },
  },
  Job: { group: 'batch', version: 'v1', desc: 'Job represents the configuration of a single job.', fields: top('JobSpec', 'Specification of the desired behavior of a job.', status('Current status of a job.')) },
  CronJob: { group: 'batch', version: 'v1', desc: 'CronJob represents the configuration of a single cron job.', fields: top('CronJobSpec', 'Specification of the desired behavior of a cron job, including the schedule.', status('Current status of a cron job.')) },
  PersistentVolumeClaim: { version: 'v1', desc: "PersistentVolumeClaim is a user's request for and claim to a persistent volume", fields: top('PersistentVolumeClaimSpec', 'The desired characteristics of a volume requested by a pod author.', status('The current information/status of the claim.')) },
  NetworkPolicy: { group: 'networking.k8s.io', version: 'v1', desc: 'NetworkPolicy describes what network traffic is allowed for a set of Pods', fields: top('NetworkPolicySpec', 'Specification of the desired behavior for this NetworkPolicy.') },
  Ingress: { group: 'networking.k8s.io', version: 'v1', desc: 'Ingress is a collection of rules that allow inbound connections to reach the endpoints defined by a backend.', fields: top('IngressSpec', 'Spec is the desired state of the Ingress.', status('Status is the current state of the Ingress.')) },
};

// ------------------------------------------------------------------ rendering

function wrap(text: string, indent: number, width = 80): string[] {
  const out: string[] = [];
  let line = '';
  for (const word of text.split(/\s+/).filter(Boolean)) {
    if (line && indent + line.length + 1 + word.length > width) {
      out.push(' '.repeat(indent) + line);
      line = word;
    } else line = line ? `${line} ${word}` : word;
  }
  if (line) out.push(' '.repeat(indent) + line);
  return out;
}

const typeName = (t: string) => t.replace(/^\[\]/, '');
const sub = (t: string): TypeDef | undefined => TYPES[typeName(t)];

export class ExplainError extends Error {}

/** `kubectl explain KIND[.field.field] [--recursive]` for a kind of the table. */
export function explain(kind: string, path: string[], recursive: boolean): string {
  const def = KINDS[kind];
  if (!def) throw new ExplainError(`opsipelago: kubectl explain knows ${Object.keys(KINDS).join(', ')} in detail; ${kind} is not simulated`);
  let fields: Record<string, Field> = def.fields;
  let field: { name: string; f: Field } | undefined;
  for (const name of path) {
    const fd = fields[name];
    if (!fd) throw new ExplainError(`error: field "${name}" does not exist`);
    field = { name, f: fd };
    fields = sub(fd.type)?.fields ?? {};
  }
  const lines: string[] = [];
  if (def.group) lines.push(`GROUP:      ${def.group}`);
  lines.push(`KIND:       ${kind}`, `VERSION:    ${def.version}`, '');
  if (field) lines.push(`FIELD: ${field.name} <${field.f.type}>`, '');
  lines.push('DESCRIPTION:');
  if (field) {
    lines.push(...wrap(field.f.desc, 4));
    const t = sub(field.f.type);
    if (t) lines.push(...wrap(t.desc, 4));
  } else lines.push(...wrap(def.desc, 4));
  lines.push('    ');
  const names = Object.keys(fields).sort();
  if (names.length) {
    lines.push('FIELDS:');
    if (recursive) lines.push(...tree(fields, 2, new Set()));
    else
      for (const n of names) {
        const fd = fields[n];
        lines.push(`  ${n}\t<${fd.type}>${fd.required ? ' -required-' : ''}`, ...wrap(fd.desc, 4), '');
      }
  }
  return lines.join('\n').replace(/\n*$/, '\n') + (names.length && !recursive ? '\n' : '');
}

function tree(fields: Record<string, Field>, indent: number, seen: Set<string>): string[] {
  const out: string[] = [];
  for (const n of Object.keys(fields).sort()) {
    const fd = fields[n];
    out.push(`${' '.repeat(indent)}${n}\t<${fd.type}>${fd.required ? ' -required-' : ''}`);
    const t = sub(fd.type);
    const key = typeName(fd.type);
    if (t && !seen.has(key)) out.push(...tree(t.fields, indent + 2, new Set([...seen, key])));
  }
  return out;
}
