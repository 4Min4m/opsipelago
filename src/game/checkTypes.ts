/**
 * The names of every check type and the pack that evaluates it. Names only: this file is part of
 * the always-loaded core, the evaluators live with their simulators.
 */
import type { PackId } from '../sim/registry';
import type { Check } from './types';

/** Evaluated by the core (`validators.ts`). */
export const CORE_CHECK_TYPES = [
  'fileExists', 'fileMissing', 'fileContains', 'fileMode', 'fileOwner', 'cwd', 'varEquals',
  'processRunning', 'processAbsent', 'commandUsed', 'outputContains', 'anyOf', 'not', 'onHost', 'onCluster',
  'httpResponds', 'portState', 'dnsAnswer', 'nginxUpstream', 'pyCheck', 'sudoCan', 'commandResult', 'serviceActive', 'serviceEnabled', 'diskUsageBelow', 'inodeUsageBelow',
] as const;

export const DOCKER_CHECK_TYPES = [
  'containerRunning', 'containerAbsent', 'containerPort', 'containerEnv', 'containerMount', 'containerNetwork',
  'containerInspect', 'containerFile', 'imageExists', 'imageInspect', 'volumeExists', 'networkExists',
] as const;

export const GIT_CHECK_TYPES = ['gitRepo', 'gitBranch', 'gitHead', 'gitClean', 'gitCommit', 'gitFile', 'gitHistory', 'gitTracked', 'gitRemote', 'gitStash'] as const;

export const KUBE_CHECK_TYPES = ['kubeResource', 'kubePods', 'kubeRollout', 'kubeEndpoints', 'kubeAvailability', 'meshSplit', 'meshSidecars', 'kubeHttp', 'kubeIngress', 'gatewayHttp', 'kubeCanI', 'kubeSecretEncrypted', 'kubeAdmission', 'helmRelease', 'kubeVolumeFile', 'argoApp', 'argoPassword', 'kubeToken', 'kyvernoResult', 'routeHttp', 'podScc', 'openshiftUser', 'openshiftBuild', 'imageTag', 'pipelineRun', 'clusterVersion', 'machineConfigPool', 'operatorInstalled', 'nodeFile'] as const;

export const CI_CHECK_TYPES = ['ciRun', 'registryImage', 'pullRequest', 'branchProtection', 'gitlabProject', 'jenkinsBuild', 'jenkinsJob', 'jenkinsCredential', 'jenkinsNode'] as const;

export const INFRA_CHECK_TYPES = ['packageInstalled', 'ansibleRun', 'awsResource', 'awsHttp', 'tfState', 'tfNoChanges', 'awsRunRate', 'awsBudget', 'awsTagged', 'awsImage', 'awsCan', 'awsReach', 'awsLbHttp'] as const;

export const OPS_CHECK_TYPES = ['promqlMatches', 'logqlMatches', 'traceqlMatches', 'tracesIngested', 'alertState', 'amRoute', 'amAlert', 'amSilence', 'amNotified', 'ruleLoaded', 'trivyClean', 'configClean', 'secretsClean', 'awsKey', 'reachable', 'sshdSetting', 'certFile', 'certbotCert', 'tlsServed', 'imageSigned', 'crossplaneReady', 'grafanaDatasource', 'grafanaDashboard', 'grafanaPassword', 'grafanaAlertRule', 'grafanaContactPoint', 'grafanaNotification', 'grafanaSilence', 'grafanaRoute'] as const;

export const ML_CHECK_TYPES = ['mlRun', 'mlModel', 'dvcTracked', 'dvcStage', 'modelPredicts', 'modelDrift', 'llmReply', 'llmServer'] as const;

export const STORAGE_CHECK_TYPES = ['mountedFs', 'bootMount', 'bootClean', 'lvmVolume', 'swapActive', 'fsInfo', 'raidArray', 'luksDevice', 'nfsExport'] as const;

export const PLATFORM_CHECK_TYPES = ['vaultStatus', 'vaultSecret', 'vaultCan', 'vaultAppRole', 'vaultUser', 'pgQuery', 'pgConnect', 'pgadminServer', 'pgadminPref', 'kafkaTopic', 'kafkaGroup', 'kafkaHealthy', 'kafkaMessages', 'redisKey', 'redisKeys', 'redisConfig'] as const;

/** Which pack evaluates which check types (CI lives in the kube pack, servers/AWS/Terraform in cloud). */
export const PACK_CHECK_TYPES: Record<PackId, readonly string[]> = {
  git: GIT_CHECK_TYPES,
  docker: DOCKER_CHECK_TYPES,
  kube: [...KUBE_CHECK_TYPES, ...CI_CHECK_TYPES],
  cloud: INFRA_CHECK_TYPES,
  ops: OPS_CHECK_TYPES,
  ml: ML_CHECK_TYPES,
  platform: PLATFORM_CHECK_TYPES,
  storage: STORAGE_CHECK_TYPES,
};

export function packOfCheck(type: string): PackId | undefined {
  return (Object.keys(PACK_CHECK_TYPES) as PackId[]).find((id) => PACK_CHECK_TYPES[id].includes(type));
}

export const ALL_CHECK_TYPES = [
  ...CORE_CHECK_TYPES, ...DOCKER_CHECK_TYPES, ...GIT_CHECK_TYPES, ...KUBE_CHECK_TYPES, ...CI_CHECK_TYPES, ...INFRA_CHECK_TYPES, ...OPS_CHECK_TYPES, ...ML_CHECK_TYPES, ...PLATFORM_CHECK_TYPES, ...STORAGE_CHECK_TYPES,
] as readonly Check['type'][];
