# k8s Deployment Feasibility Assessment

Target: lab1 k3s cluster (2-node, Debian 12, Longhorn, Traefik, Ansible-managed).

## Current Architecture

NanoClaw is a single Node.js process that connects to WhatsApp, routes messages to Claude Code running in ephemeral containers. The orchestrator shells out to `docker run` via `child_process.spawn` to create per-conversation agent containers with isolated filesystem mounts, stdin-based secret delivery, and streaming stdout parsed via sentinel markers. k3s uses containerd, not Docker.

## Approaches Evaluated

**DinD sidecar** -- rejected. Requires a privileged pod, which grants full host access. A compromised agent could escape to the node. Defeats the security purpose of containerized isolation.

**Host containerd socket mount** -- rejected. Mounting the containerd socket into a pod is effectively root on the node. Same blast radius as DinD.

**K8s-native Jobs** -- recommended. The orchestrator creates k8s Jobs via the API instead of spawning Docker processes. Maintains NanoClaw's existing isolation model and adds k8s-native security controls.

## Security Model Comparison

| Current (docker) | K8s-native equivalent | Delta |
|---|---|---|
| `docker run --rm` | Job with `ttlSecondsAfterFinished` | Same ephemeral isolation |
| Non-root container user | `securityContext.runAsNonRoot`, drop all capabilities | Enforced by cluster policy |
| Read-only bind mounts | `readOnly: true` on volume mounts | Same |
| Secrets via stdin | k8s Secret mounted into agent Job | Auditable via k8s audit log |
| No network restriction | NetworkPolicy: egress only to `api.anthropic.com:443` | Stronger |
| Filesystem IPC (path-based auth) | Shared PVC with subPath per group | Same model |
| No resource limits | `resources.limits` on agent pods | Stronger |

## NanoClaw Code Changes Required

| File | Change |
|------|--------|
| `src/container-runner.ts` | Replace `spawn('docker', ['run', ...])` with k8s Job creation via `@kubernetes/client-node`. Replace stdout pipe with k8s log streaming API (sentinel markers preserved). Replace stdin JSON with file on shared PVC (agent reads + deletes on startup). |
| `src/container-runtime.ts` | Replace `docker ps/stop` with k8s API equivalents (list/delete by label). |
| New: `src/k8s-client.ts` | K8s client wrapper (Job CRUD, log streaming, pod status). |
| New: `Dockerfile` | Containerize the orchestrator (Node.js process). |
| `src/config.ts` | Add `CONTAINER_RUNTIME` flag (`docker` vs `k8s`) to preserve existing Docker-based flow. |

**Unchanged:** `index.ts`, `ipc.ts`, `group-queue.ts`, `db.ts`, `router.ts`, WhatsApp channel, skills engine. The IPC filesystem model works as-is on a shared PVC. SQLite works on a PVC. The message flow, cursor system, and queue logic require no changes.

## Secret Handling

The orchestrator does not call the Anthropic API directly. It passes credentials through to the Claude Code CLI running inside agent containers. In k8s, secrets are mounted directly into agent Jobs as k8s Secret volumes. The orchestrator references the Secret by name in the Job spec but never reads the value. This reduces blast radius compared to the current stdin pass-through model -- if the orchestrator is compromised, API keys are not exposed.

## lab1 Ansible Role Scope

Follows existing patterns (gitea, postgresql, etc.):

- **Namespace** for NanoClaw resources
- **RBAC**: ServiceAccount scoped to create/delete Jobs and read pod logs in the nanoclaw namespace only
- **PVC**: local-path, pinned to one node via `nodeSelector` (avoids RWX complexity)
- **Deployment**: NanoClaw orchestrator pod
- **NetworkPolicy**: agent pods egress restricted to `api.anthropic.com:443`
- **PodSecurity**: agent pods non-root, read-only root filesystem, all capabilities dropped
- Agent image pushed to Gitea container registry

## Security Gains

1. **NetworkPolicy** -- agent containers currently have unrestricted network access; k8s restricts egress to the Anthropic API only
2. **Resource limits** -- prevents runaway agents from consuming node resources
3. **K8s audit logging** -- all agent pod creation is auditable
4. **Pod Security Standards** -- enforced at cluster level, not just by convention
5. **RBAC** -- NanoClaw's service account can only create Jobs in its own namespace

## Skills Engine Compatibility

No impact. The skills engine operates at the source code / git level:

- Manages three-way merges between upstream core files, local customizations, and skill patches
- `BASE_INCLUDES` tracks `src/`, `package.json`, `.env.example`, `container/` -- all source files
- `/update` fetches upstream via `git archive`, applies changes, rebases skills on top
- The Ansible role and orchestrator Dockerfile are deployment artifacts outside `BASE_INCLUDES` and will not conflict with upstream syncs

## Open Questions

1. **Log streaming latency** -- k8s log API vs direct stdout pipe; likely negligible for chat-speed interactions but worth benchmarking
2. **Job creation overhead** -- creating a k8s Job is slower than `docker run` (~1-2s added per invocation); acceptable for chat but noticeable
3. **Node pinning vs RWX PVC** -- pinning orchestrator and agent Jobs to one node via `nodeSelector` avoids Longhorn RWX (NFS-backed) complexity; simpler for a 2-node lab
4. **WhatsApp QR auth UX** -- initial setup requires scanning a QR code; in k8s, use `kubectl logs` or `kubectl port-forward` (one-time inconvenience)
5. **Agent image CI** -- currently `./container/build.sh` builds locally; in k3s, needs build + push to Gitea registry (manual or via Gitea Actions pipeline)

## Verdict

Feasible. The refactor is concentrated in two files (`container-runner.ts`, `container-runtime.ts`) plus a new k8s client module and orchestrator Dockerfile. The rest of NanoClaw's architecture is unchanged. The `CONTAINER_RUNTIME` config flag preserves the existing Docker path for non-k8s deployments.
