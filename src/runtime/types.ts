import { ChildProcess } from 'child_process';
import { ContainerHandle } from '../group-queue.js';
import { RegisteredGroup } from '../types.js';

export interface ContainerOutput {
  status: 'success' | 'error' | 'delta';
  result: string | null;
  newSessionId?: string;
  error?: string;
  delta?: string;
}

export interface ContainerInput {
  prompt: string;
  sessionId?: string;
  groupFolder: string;
  chatJid: string;
  isMain: boolean;
  isScheduledTask?: boolean;
  assistantName?: string;
  secrets?: Record<string, string>;
}

export type OnProcessCallback = (proc: ChildProcess, containerName: string) => void;

export interface ContainerRuntime {
  ensureRunning(): Promise<void>;
  cleanupOrphans(): Promise<void>;
  runAgent(
    group: RegisteredGroup,
    input: ContainerInput,
    onProcess: OnProcessCallback,
    onOutput?: (output: ContainerOutput) => Promise<void>,
  ): Promise<ContainerOutput>;
}
