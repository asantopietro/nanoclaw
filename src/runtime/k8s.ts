/**
 * Kubernetes container runtime for NanoClaw.
 * Runs agent containers as k8s Jobs instead of local Docker containers.
 */
import { ChildProcess } from 'child_process';
import fs from 'fs';
import path from 'path';
import { Readable } from 'stream';

import {
  CONTAINER_MAX_OUTPUT_SIZE,
  CONTAINER_TIMEOUT,
  DATA_DIR,
  IDLE_TIMEOUT,
  K8S_NAMESPACE,
} from '../config.js';
import { resolveGroupFolderPath, resolveGroupIpcPath } from '../group-folder.js';
import {
  AgentJobSpec,
  K8sVolumeMount,
  cleanupOrphanedJobs,
  createAgentJob,
  deleteJob,
  ensureK8sAccess,
  initK8sClient,
  streamJobLogs,
} from '../k8s-client.js';
import { logger } from '../logger.js';
import { RegisteredGroup } from '../types.js';
import { ContainerInput, ContainerOutput, ContainerRuntime, OnProcessCallback } from './types.js';

const OUTPUT_START_MARKER = '---NANOCLAW_OUTPUT_START---';
const OUTPUT_END_MARKER = '---NANOCLAW_OUTPUT_END---';

function buildK8sVolumeMounts(
  group: RegisteredGroup,
  isMain: boolean,
): K8sVolumeMount[] {
  const mounts: K8sVolumeMount[] = [];

  mounts.push({
    containerPath: '/workspace/group',
    pvcSubPath: `groups/${group.folder}`,
    readOnly: false,
  });

  if (!isMain) {
    mounts.push({
      containerPath: '/workspace/global',
      pvcSubPath: 'groups/global',
      readOnly: true,
    });
  }

  mounts.push({
    containerPath: '/home/node/.claude',
    pvcSubPath: `data/sessions/${group.folder}/.claude`,
    readOnly: false,
  });

  mounts.push({
    containerPath: '/workspace/ipc',
    pvcSubPath: `data/ipc/${group.folder}`,
    readOnly: false,
  });

  mounts.push({
    containerPath: '/app/src',
    pvcSubPath: `data/sessions/${group.folder}/agent-runner-src`,
    readOnly: false,
  });

  return mounts;
}

interface SentinelCallbacks {
  onOutput: (output: ContainerOutput) => void;
  onActivity: () => void;
}

function parseSentinelStream(
  stream: Readable,
  callbacks: SentinelCallbacks,
): { getAccumulated: () => string } {
  let accumulated = '';
  let truncated = false;
  let parseBuffer = '';

  stream.on('data', (data) => {
    const chunk = data.toString();

    if (!truncated) {
      const remaining = CONTAINER_MAX_OUTPUT_SIZE - accumulated.length;
      if (chunk.length > remaining) {
        accumulated += chunk.slice(0, remaining);
        truncated = true;
      } else {
        accumulated += chunk;
      }
    }

    parseBuffer += chunk;
    let startIdx: number;
    while ((startIdx = parseBuffer.indexOf(OUTPUT_START_MARKER)) !== -1) {
      const endIdx = parseBuffer.indexOf(OUTPUT_END_MARKER, startIdx);
      if (endIdx === -1) break;

      const jsonStr = parseBuffer
        .slice(startIdx + OUTPUT_START_MARKER.length, endIdx)
        .trim();
      parseBuffer = parseBuffer.slice(endIdx + OUTPUT_END_MARKER.length);

      try {
        const parsed: ContainerOutput = JSON.parse(jsonStr);
        callbacks.onActivity();
        callbacks.onOutput(parsed);
      } catch (err) {
        logger.warn({ error: err }, 'Failed to parse streamed output chunk');
      }
    }
  });

  return { getAccumulated: () => accumulated };
}

export class K8sRuntime implements ContainerRuntime {
  async ensureRunning(): Promise<void> {
    initK8sClient();
    await ensureK8sAccess(K8S_NAMESPACE);
  }

  async cleanupOrphans(): Promise<void> {
    await cleanupOrphanedJobs(K8S_NAMESPACE);
  }

  async runAgent(
    group: RegisteredGroup,
    input: ContainerInput,
    onProcess: OnProcessCallback,
    onOutput?: (output: ContainerOutput) => Promise<void>,
  ): Promise<ContainerOutput> {
    const startTime = Date.now();
    const namespace = K8S_NAMESPACE;

    const safeName = group.folder.replace(/[^a-zA-Z0-9-]/g, '-');
    const jobName = `nanoclaw-${safeName}-${Date.now()}`;

    // Prepare IPC input file (k8s agents read from file instead of stdin)
    const groupIpcDir = resolveGroupIpcPath(group.folder);
    for (const sub of ['input', 'messages', 'tasks']) {
      const dir = path.join(groupIpcDir, sub);
      fs.mkdirSync(dir, { recursive: true });
      fs.chmodSync(dir, 0o777);
    }

    const containerInputForFile: ContainerInput = { ...input };
    delete containerInputForFile.secrets;
    const inputFilePath = path.join(groupIpcDir, 'input', '_container_input.json');
    const tempInputPath = `${inputFilePath}.tmp`;
    fs.writeFileSync(tempInputPath, JSON.stringify(containerInputForFile), { mode: 0o666 });
    fs.renameSync(tempInputPath, inputFilePath);

    const groupDir = resolveGroupFolderPath(group.folder);
    const logsDir = path.join(groupDir, 'logs');
    fs.mkdirSync(logsDir, { recursive: true });
    fs.chmodSync(groupDir, 0o777);
    fs.chmodSync(logsDir, 0o777);

    const groupSessionsDir = path.join(DATA_DIR, 'sessions', group.folder, '.claude');
    fs.mkdirSync(groupSessionsDir, { recursive: true });
    fs.chmodSync(path.join(DATA_DIR, 'sessions', group.folder), 0o777);
    fs.chmodSync(groupSessionsDir, 0o777);
    const settingsFile = path.join(groupSessionsDir, 'settings.json');
    if (!fs.existsSync(settingsFile)) {
      fs.writeFileSync(settingsFile, JSON.stringify({
        env: {
          CLAUDE_CODE_EXPERIMENTAL_AGENT_TEAMS: '1',
          CLAUDE_CODE_ADDITIONAL_DIRECTORIES_CLAUDE_MD: '1',
          CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0',
        },
      }, null, 2) + '\n');
    }

    const skillsSrc = path.join(process.cwd(), 'container', 'skills');
    const skillsDst = path.join(groupSessionsDir, 'skills');
    if (fs.existsSync(skillsSrc)) {
      for (const skillDir of fs.readdirSync(skillsSrc)) {
        const srcDir = path.join(skillsSrc, skillDir);
        if (!fs.statSync(srcDir).isDirectory()) continue;
        fs.cpSync(srcDir, path.join(skillsDst, skillDir), { recursive: true });
      }
    }

    const agentRunnerSrc = path.join(process.cwd(), 'container', 'agent-runner', 'src');
    const groupAgentRunnerDir = path.join(DATA_DIR, 'sessions', group.folder, 'agent-runner-src');
    if (!fs.existsSync(groupAgentRunnerDir) && fs.existsSync(agentRunnerSrc)) {
      fs.cpSync(agentRunnerSrc, groupAgentRunnerDir, { recursive: true });
    }

    const k8sMounts = buildK8sVolumeMounts(group, input.isMain);
    const configTimeout = group.containerConfig?.timeout || CONTAINER_TIMEOUT;
    const activeDeadlineSeconds = Math.ceil(
      Math.max(configTimeout, IDLE_TIMEOUT + 30_000) / 1000,
    );

    const envVars: Array<{ name: string; value: string }> = [];
    if (input.sessionId) {
      envVars.push({ name: 'NANOCLAW_SESSION_ID', value: input.sessionId });
    }
    envVars.push({ name: 'NANOCLAW_GROUP_FOLDER', value: input.groupFolder });
    envVars.push({ name: 'NANOCLAW_CHAT_JID', value: input.chatJid });
    envVars.push({ name: 'NANOCLAW_IS_MAIN', value: input.isMain ? '1' : '0' });

    const jobSpec: AgentJobSpec = {
      name: jobName,
      namespace,
      groupFolder: group.folder,
      isMain: input.isMain,
      volumeMounts: k8sMounts,
      activeDeadlineSeconds,
      env: envVars,
    };

    logger.info(
      { group: group.name, jobName, namespace, isMain: input.isMain },
      'Creating k8s agent Job',
    );

    try {
      await createAgentJob(jobSpec);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error({ group: group.name, jobName, err }, 'Failed to create k8s Job');
      return { status: 'error', result: null, error: `Failed to create Job: ${msg}` };
    }

    // Notify caller of the container name for queue tracking
    onProcess(null as unknown as ChildProcess, jobName);

    let logStream: Readable;
    try {
      logStream = await streamJobLogs(jobName, namespace);
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      logger.error({ group: group.name, jobName, err }, 'Failed to stream Job logs');
      await deleteJob(jobName, namespace).catch(() => {});
      return { status: 'error', result: null, error: `Failed to stream logs: ${msg}` };
    }

    return new Promise((resolve) => {
      let newSessionId: string | undefined;
      let hadStreamingOutput = false;
      let timedOut = false;
      let outputChain = Promise.resolve();

      const { getAccumulated } = parseSentinelStream(logStream, {
        onOutput: (parsed) => {
          if (parsed.newSessionId) {
            newSessionId = parsed.newSessionId;
          }
          hadStreamingOutput = true;
          if (onOutput) {
            outputChain = outputChain.then(() => onOutput(parsed));
          }
        },
        onActivity: () => {
          resetTimeout();
        },
      });

      const killOnTimeout = () => {
        timedOut = true;
        logger.error({ group: group.name, jobName }, 'k8s Job timeout, deleting');
        deleteJob(jobName, namespace).catch(() => {});
      };

      const timeoutMs = Math.max(configTimeout, IDLE_TIMEOUT + 30_000);
      let timeout = setTimeout(killOnTimeout, timeoutMs);

      const resetTimeout = () => {
        clearTimeout(timeout);
        timeout = setTimeout(killOnTimeout, timeoutMs);
      };

      logStream.on('end', () => {
        clearTimeout(timeout);
        const duration = Date.now() - startTime;

        if (timedOut && hadStreamingOutput) {
          logger.info(
            { group: group.name, jobName, duration },
            'k8s Job timed out after output (idle cleanup)',
          );
          outputChain.then(() => {
            resolve({ status: 'success', result: null, newSessionId });
          });
          return;
        }

        if (timedOut) {
          resolve({
            status: 'error',
            result: null,
            error: `k8s Job timed out after ${configTimeout}ms`,
          });
          return;
        }

        if (onOutput) {
          outputChain.then(() => {
            logger.info(
              { group: group.name, jobName, duration, newSessionId },
              'k8s Job completed (streaming mode)',
            );
            resolve({ status: 'success', result: null, newSessionId });
          });
          return;
        }

        const stdout = getAccumulated();
        try {
          const startIdx = stdout.indexOf(OUTPUT_START_MARKER);
          const endIdx = stdout.indexOf(OUTPUT_END_MARKER);
          let jsonLine: string;
          if (startIdx !== -1 && endIdx !== -1 && endIdx > startIdx) {
            jsonLine = stdout.slice(startIdx + OUTPUT_START_MARKER.length, endIdx).trim();
          } else {
            const lines = stdout.trim().split('\n');
            jsonLine = lines[lines.length - 1];
          }
          resolve(JSON.parse(jsonLine));
        } catch (err) {
          resolve({
            status: 'error',
            result: null,
            error: `Failed to parse k8s Job output: ${err instanceof Error ? err.message : String(err)}`,
          });
        }
      });

      logStream.on('error', (err) => {
        clearTimeout(timeout);
        logger.error({ group: group.name, jobName, err }, 'k8s log stream error');
        resolve({
          status: 'error',
          result: null,
          error: `Log stream error: ${err.message}`,
        });
      });
    });
  }
}
