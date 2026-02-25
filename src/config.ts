import os from 'os';
import path from 'path';

import { readEnvFile } from './env.js';

// Read config values from .env (falls back to process.env).
// Secrets are NOT read here — they stay on disk and are loaded only
// where needed (container-runner.ts) to avoid leaking to child processes.
const envConfig = readEnvFile([
  'ASSISTANT_NAME',
  'ASSISTANT_HAS_OWN_NUMBER',
]);

export const ASSISTANT_NAME =
  process.env.ASSISTANT_NAME || envConfig.ASSISTANT_NAME || 'Hal';
export const ASSISTANT_HAS_OWN_NUMBER =
  (process.env.ASSISTANT_HAS_OWN_NUMBER || envConfig.ASSISTANT_HAS_OWN_NUMBER) === 'true';
export const POLL_INTERVAL = 2000;
export const SCHEDULER_POLL_INTERVAL = 60000;

// Absolute paths needed for container mounts
const PROJECT_ROOT = process.cwd();
const HOME_DIR = process.env.HOME || os.homedir();

// Mount security: allowlist stored OUTSIDE project root, never mounted into containers
export const MOUNT_ALLOWLIST_PATH = path.join(
  HOME_DIR,
  '.config',
  'nanoclaw',
  'mount-allowlist.json',
);
export const STORE_DIR = path.resolve(PROJECT_ROOT, 'store');
export const GROUPS_DIR = path.resolve(PROJECT_ROOT, 'groups');
export const DATA_DIR = path.resolve(PROJECT_ROOT, 'data');
export const MAIN_GROUP_FOLDER = 'main';

export const CONTAINER_IMAGE =
  process.env.CONTAINER_IMAGE || 'nanoclaw-agent:latest';
export const CONTAINER_TIMEOUT = parseInt(
  process.env.CONTAINER_TIMEOUT || '1800000',
  10,
);
export const CONTAINER_MAX_OUTPUT_SIZE = parseInt(
  process.env.CONTAINER_MAX_OUTPUT_SIZE || '10485760',
  10,
); // 10MB default
export const IPC_POLL_INTERVAL = 1000;
export const IDLE_TIMEOUT = parseInt(
  process.env.IDLE_TIMEOUT || '1800000',
  10,
); // 30min default — how long to keep container alive after last result
export const MAX_CONCURRENT_CONTAINERS = Math.max(
  1,
  parseInt(process.env.MAX_CONCURRENT_CONTAINERS || '5', 10) || 5,
);

function escapeRegex(str: string): string {
  return str.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

export const TRIGGER_PATTERN = new RegExp(
  `^@${escapeRegex(ASSISTANT_NAME)}\\b`,
  'i',
);

// --- Kubernetes deployment config ---
export const CONTAINER_RUNTIME: 'docker' | 'k8s' =
  (process.env.CONTAINER_RUNTIME as 'docker' | 'k8s') || 'docker';
export const K8S_NAMESPACE = process.env.K8S_NAMESPACE || 'nanoclaw';
export const K8S_SECRET_NAME = process.env.K8S_SECRET_NAME || 'nanoclaw-agent-secrets';
export const K8S_PVC_NAME = process.env.K8S_PVC_NAME || 'nanoclaw-data';
export const K8S_SERVICE_ACCOUNT = process.env.K8S_SERVICE_ACCOUNT || 'nanoclaw-orchestrator';
export const K8S_REGISTRY_SECRET = process.env.K8S_REGISTRY_SECRET || '';
export const K8S_NODE_SELECTOR: Record<string, string> | undefined =
  process.env.K8S_NODE_SELECTOR ? JSON.parse(process.env.K8S_NODE_SELECTOR) : undefined;
export const K8S_AGENT_NODE_SELECTOR: Record<string, string> | undefined =
  process.env.K8S_AGENT_NODE_SELECTOR ? JSON.parse(process.env.K8S_AGENT_NODE_SELECTOR) : undefined;
export const K8S_AGENT_RESOURCE_LIMITS = {
  cpu: process.env.K8S_AGENT_CPU_LIMIT || '2',
  memory: process.env.K8S_AGENT_MEMORY_LIMIT || '4Gi',
};

// Timezone for scheduled tasks (cron expressions, etc.)
// Uses system timezone by default
export const TIMEZONE =
  process.env.TZ || Intl.DateTimeFormat().resolvedOptions().timeZone;

// --- Gitea integration (forwarded to agent containers) ---
export const GITEA_HOST = process.env.GITEA_HOST || '';
export const GITEA_USER = process.env.GITEA_USER || '';
export const GITEA_GIT_NAME = process.env.GITEA_GIT_NAME || '';
export const GITEA_GIT_EMAIL = process.env.GITEA_GIT_EMAIL || '';

// --- API channel config ---
export const API_PORT = parseInt(process.env.API_PORT || '0', 10);
export const API_KEY = process.env.API_KEY || '';
export const API_DEFAULT_GROUP = process.env.API_DEFAULT_GROUP || 'main';
