# CLAUDE.md

NanoClaw — personal Claude assistant. See [README.md](README.md) for philosophy and setup. See [docs/REQUIREMENTS.md](docs/REQUIREMENTS.md) for architecture decisions.

## Quick Context

Single Node.js process that connects to WhatsApp, routes messages to Claude Agent SDK running in containers (Linux VMs). Each group has isolated filesystem and memory.

## Key Files

| File | Purpose |
|------|---------|
| `src/index.ts` | Orchestrator: state, message loop, agent invocation |
| `src/channels/whatsapp.ts` | WhatsApp connection, auth, send/receive |
| `src/ipc.ts` | IPC watcher and task processing |
| `src/router.ts` | Message formatting and outbound routing |
| `src/config.ts` | Trigger pattern, paths, intervals |
| `src/container-runner.ts` | Spawns agent containers with mounts |
| `src/group-queue.ts` | Concurrency-limited per-group container queue |
| `src/task-scheduler.ts` | Runs scheduled tasks |
| `src/db.ts` | SQLite operations |
| `src/types.ts` | Shared interfaces (Channel, RegisteredGroup, NewMessage) |
| `groups/{name}/CLAUDE.md` | Per-group memory (isolated) |
| `container/skills/agent-browser.md` | Browser automation tool (available to all agents via Bash) |
| `docs/k8s-deployment-feasibility.md` | k8s deployment feasibility assessment for lab1 cluster |

## Architecture

Message flow: WhatsApp -> SQLite -> poll loop (2s) -> trigger gate -> GroupQueue -> container spawn (stdin JSON) -> streaming stdout (sentinels) -> IPC for follow-ups -> idle timeout cleanup.

Two cursors: `lastTimestamp` (global poll dedup) vs `lastAgentTimestamp` (per-group context window). Cursor rolls back on error when no output was sent to user.

IPC: filesystem-based, no network. Atomic writes (`.tmp` + `renameSync`). `_close` sentinel ends container. Path-based authorization (directory = identity).

Container isolation: main group gets project root read-only; non-main get only their folder + `groups/global/` read-only. Secrets via stdin only.

## Skills

| Skill | When to Use |
|-------|-------------|
| `/setup` | First-time installation, authentication, service configuration |
| `/customize` | Adding channels, integrations, changing behavior |
| `/debug` | Container issues, logs, troubleshooting |
| `/update` | Pull upstream NanoClaw changes, merge with customizations, run migrations |

## Development

Run commands directly -- don't tell the user to run them.

```bash
npm run dev          # Run with hot reload
npm run build        # Compile TypeScript
./container/build.sh # Rebuild agent container
```

Service management:
```bash
# macOS (launchd)
launchctl load ~/Library/LaunchAgents/com.nanoclaw.plist
launchctl unload ~/Library/LaunchAgents/com.nanoclaw.plist
launchctl kickstart -k gui/$(id -u)/com.nanoclaw  # restart

# Linux (systemd)
systemctl --user start nanoclaw
systemctl --user stop nanoclaw
systemctl --user restart nanoclaw
```

## Testing

```bash
npm test                                # single pass
npm run test:watch                      # watch mode
npx vitest run src/group-queue.test.ts  # single file
npx vitest run --coverage               # coverage report
```

Test patterns: `_initTestDatabase()` for in-memory DB setup, `vi.useFakeTimers()` for time control, `IpcDeps` interface for dependency injection in IPC tests.

## Code Conventions

- ESM with `.js` extensions on all imports (NodeNext module resolution)
- `@internal` JSDoc tag / `_` prefix for test-only exports
- Structured pino logging: `logger.info({ count }, 'message')`
- Atomic IPC writes: write `.tmp` then `renameSync`

## Container Build Cache

The container buildkit caches the build context aggressively. `--no-cache` alone does NOT invalidate COPY steps — the builder's volume retains stale files. To force a truly clean rebuild, prune the builder then re-run `./container/build.sh`.
