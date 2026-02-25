/**
 * Kubernetes API wrapper for NanoClaw.
 * Manages agent Jobs when CONTAINER_RUNTIME=k8s.
 */
import * as k8s from '@kubernetes/client-node';
import { PassThrough, Readable } from 'stream';

import {
  CONTAINER_IMAGE,
  GITEA_GIT_EMAIL,
  GITEA_GIT_NAME,
  GITEA_HOST,
  GITEA_USER,
  K8S_AGENT_NODE_SELECTOR,
  K8S_AGENT_RESOURCE_LIMITS,
  K8S_NAMESPACE,
  K8S_PVC_NAME,
  K8S_REGISTRY_SECRET,
  K8S_SECRET_NAME,
  K8S_SERVICE_ACCOUNT,
  TIMEZONE,
} from './config.js';
import { logger } from './logger.js';

let batchApi: k8s.BatchV1Api;
let coreApi: k8s.CoreV1Api;
let logApi: k8s.Log;
let kc: k8s.KubeConfig;

export function initK8sClient(): void {
  kc = new k8s.KubeConfig();
  kc.loadFromDefault(); // in-cluster when running in pod, ~/.kube/config otherwise
  batchApi = kc.makeApiClient(k8s.BatchV1Api);
  coreApi = kc.makeApiClient(k8s.CoreV1Api);
  logApi = new k8s.Log(kc);
  logger.info('Kubernetes client initialized');
}

export async function ensureK8sAccess(namespace: string): Promise<void> {
  try {
    await batchApi.listNamespacedJob({ namespace, limit: 1 });
    logger.info({ namespace }, 'Kubernetes API reachable, Job permissions verified');
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new Error(`Cannot access Kubernetes API in namespace ${namespace}: ${msg}`);
  }
}

export interface AgentJobSpec {
  name: string;
  namespace: string;
  groupFolder: string;
  isMain: boolean;
  volumeMounts: K8sVolumeMount[];
  activeDeadlineSeconds?: number;
  env?: Array<{ name: string; value: string }>;
}

export interface K8sVolumeMount {
  containerPath: string;
  pvcSubPath: string;
  readOnly: boolean;
}

export async function createAgentJob(spec: AgentJobSpec): Promise<void> {
  const volumeMounts: k8s.V1VolumeMount[] = spec.volumeMounts.map((m) => ({
    name: 'data',
    mountPath: m.containerPath,
    subPath: m.pvcSubPath,
    readOnly: m.readOnly,
  }));

  const envVars: k8s.V1EnvVar[] = [
    { name: 'TZ', value: TIMEZONE },
    { name: 'NANOCLAW_INPUT_MODE', value: 'file' },
    ...(spec.env || []).map((e) => ({ name: e.name, value: e.value })),
  ];

  // Inject secrets from k8s Secret as env vars (optional — user provides one or both)
  const secretEnvVars: k8s.V1EnvVar[] = [
    {
      name: 'ANTHROPIC_API_KEY',
      valueFrom: { secretKeyRef: { name: K8S_SECRET_NAME, key: 'ANTHROPIC_API_KEY', optional: true } },
    },
    {
      name: 'CLAUDE_CODE_OAUTH_TOKEN',
      valueFrom: { secretKeyRef: { name: K8S_SECRET_NAME, key: 'CLAUDE_CODE_OAUTH_TOKEN', optional: true } },
    },
    {
      name: 'GITEA_TOKEN',
      valueFrom: { secretKeyRef: { name: K8S_SECRET_NAME, key: 'GITEA_TOKEN', optional: true } },
    },
  ];

  // Gitea integration env vars (non-secret, forwarded from orchestrator config)
  if (GITEA_HOST) {
    envVars.push(
      { name: 'GITEA_HOST', value: GITEA_HOST },
      { name: 'GITEA_USER', value: GITEA_USER },
      ...(GITEA_GIT_NAME ? [{ name: 'GITEA_GIT_NAME', value: GITEA_GIT_NAME }] : []),
      ...(GITEA_GIT_EMAIL ? [{ name: 'GITEA_GIT_EMAIL', value: GITEA_GIT_EMAIL }] : []),
    );
  }

  const job: k8s.V1Job = {
    apiVersion: 'batch/v1',
    kind: 'Job',
    metadata: {
      name: spec.name,
      namespace: spec.namespace,
      labels: {
        'app.kubernetes.io/name': 'nanoclaw-agent',
        'app.kubernetes.io/managed-by': 'nanoclaw',
        'nanoclaw/role': 'agent',
      },
    },
    spec: {
      ttlSecondsAfterFinished: 60,
      backoffLimit: 0,
      activeDeadlineSeconds: spec.activeDeadlineSeconds,
      template: {
        metadata: {
          labels: {
            'app.kubernetes.io/name': 'nanoclaw-agent',
            'app.kubernetes.io/managed-by': 'nanoclaw',
            'nanoclaw/role': 'agent',
          },
        },
        spec: {
          serviceAccountName: K8S_SERVICE_ACCOUNT,
          restartPolicy: 'Never',
          ...(K8S_REGISTRY_SECRET && { imagePullSecrets: [{ name: K8S_REGISTRY_SECRET }] }),
          ...(K8S_AGENT_NODE_SELECTOR && { nodeSelector: K8S_AGENT_NODE_SELECTOR }),
          securityContext: {
            runAsNonRoot: true,
            runAsUser: 1000,
            runAsGroup: 1000,
            fsGroup: 1000,
          },
          containers: [
            {
              name: 'agent',
              image: CONTAINER_IMAGE,
              env: [...envVars, ...secretEnvVars],
              volumeMounts: [
                ...volumeMounts,
                {
                  name: 'ca-certificates',
                  mountPath: '/etc/ssl/certs/ca-certificates.crt',
                  readOnly: true,
                },
              ],
              resources: {
                limits: {
                  cpu: K8S_AGENT_RESOURCE_LIMITS.cpu,
                  memory: K8S_AGENT_RESOURCE_LIMITS.memory,
                },
                requests: {
                  cpu: '250m',
                  memory: '512Mi',
                },
              },
            },
          ],
          volumes: [
            {
              name: 'data',
              persistentVolumeClaim: { claimName: K8S_PVC_NAME },
            },
            {
              name: 'ca-certificates',
              hostPath: { path: '/etc/ssl/certs/ca-certificates.crt', type: 'File' },
            },
          ],
        },
      },
    },
  };

  await batchApi.createNamespacedJob({ namespace: spec.namespace, body: job });
  logger.info({ jobName: spec.name, namespace: spec.namespace }, 'Agent Job created');
}

async function waitForJobPod(
  jobName: string,
  namespace: string,
  timeoutMs: number = 120000,
): Promise<string> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const { items } = await coreApi.listNamespacedPod({
      namespace,
      labelSelector: `job-name=${jobName}`,
    });
    if (items && items.length > 0) {
      const pod = items[0];
      const phase = pod.status?.phase;
      if (phase === 'Running' || phase === 'Succeeded' || phase === 'Failed') {
        return pod.metadata!.name!;
      }
    }
    await new Promise((r) => setTimeout(r, 2000));
  }
  throw new Error(`Timed out waiting for pod of Job ${jobName}`);
}

export async function streamJobLogs(
  jobName: string,
  namespace: string,
): Promise<Readable> {
  const podName = await waitForJobPod(jobName, namespace);
  logger.debug({ jobName, podName }, 'Pod ready, streaming logs');

  // Log API writes into a Writable; use PassThrough so callers can read from it
  const passThrough = new PassThrough();

  const abortController = await logApi.log(namespace, podName, 'agent', passThrough, {
    follow: true,
    pretty: false,
  });

  // Store abort controller so callers can cancel if needed
  (passThrough as PassThrough & { _k8sAbort?: AbortController })._k8sAbort = abortController;

  return passThrough;
}

export async function deleteJob(name: string, namespace: string): Promise<void> {
  try {
    await batchApi.deleteNamespacedJob({
      name,
      namespace,
      body: { propagationPolicy: 'Background' },
    });
    logger.debug({ jobName: name, namespace }, 'Job deleted');
  } catch (err) {
    const status = (err as { response?: { statusCode?: number } })?.response?.statusCode;
    if (status === 404) {
      logger.debug({ jobName: name }, 'Job already deleted');
      return;
    }
    logger.warn({ jobName: name, err }, 'Failed to delete Job');
  }
}

export async function cleanupOrphanedJobs(namespace: string): Promise<void> {
  try {
    const { items } = await batchApi.listNamespacedJob({
      namespace,
      labelSelector: 'app.kubernetes.io/managed-by=nanoclaw',
    });
    const active = (items || []).filter(
      (j) => !j.status?.completionTime && !j.status?.failed,
    );
    for (const job of active) {
      const name = job.metadata?.name;
      if (name) {
        await deleteJob(name, namespace);
      }
    }
    if (active.length > 0) {
      logger.info(
        { count: active.length, names: active.map((j) => j.metadata?.name) },
        'Cleaned up orphaned k8s Jobs',
      );
    }
  } catch (err) {
    logger.warn({ err }, 'Failed to clean up orphaned k8s Jobs');
  }
}
