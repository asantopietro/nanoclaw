/**
 * Container runtime factory for NanoClaw.
 * Creates the appropriate runtime implementation based on CONTAINER_RUNTIME config.
 */
import { CONTAINER_RUNTIME } from './config.js';
import { DockerRuntime } from './runtime/docker.js';
import { K8sRuntime } from './runtime/k8s.js';
import type { ContainerRuntime } from './runtime/types.js';

export type { ContainerRuntime } from './runtime/types.js';
export type { ContainerInput, ContainerOutput, OnProcessCallback } from './runtime/types.js';

let _runtime: ContainerRuntime | null = null;

export function getRuntime(): ContainerRuntime {
  if (!_runtime) {
    _runtime = CONTAINER_RUNTIME === 'k8s' ? new K8sRuntime() : new DockerRuntime();
  }
  return _runtime;
}

/** @internal - for tests only. */
export function _resetRuntimeForTests(): void {
  _runtime = null;
}
