/**
 * Where a session daemon keeps its session registry (the write-ahead `sessions.json` that
 * reconcile adopts every live CLI from). The one place that names the file: every reader and
 * writer asks here (ratchet: tests/providers/session-registry-path-ratchet.test.ts).
 *
 * Two places, chosen by the runtime's mode (a `--prewarm-folds` child runs in neither, so the server
 * hands it the file in FOLD_PREWARM_REGISTRY_ENV; any other launcher of it gets the runtime dir):
 *   - a daemon PROGRAM (mode 'start': the server's own spawn, a remote daemon, a test or demo
 *     daemon) keeps it in its runtime dir (`WALNUT_DAEMON_DIR`);
 *   - a host's one SERVICE (mode 'service': the daemon a service manager runs, and the runtime
 *     inside a `serve` or `lead` server) keeps it in its state dir (`WALNUT_DAEMON_STATE_DIR`, the
 *     install root), which outlives a temp cleaner and a reboot.
 *
 * Why one resolver: until 2026-12-15 the server's fold prewarm and its `--prewarm-folds` child
 * each picked the runtime dir themselves, so on a host running one service they read a registry
 * that is not there and prepared nothing, while the log said "fold prewarm done".
 */
import path from 'node:path'

/** The registry's file name: not exported, so a join of it onto a dir of a caller's choosing stays here. */
const SESSION_REGISTRY_NAME = 'sessions.json'

/**
 * The env var naming the registry a `--prewarm-folds` child reads: the server resolved it for the
 * runtime the prewarm is for, and the child runs in no mode of its own that could say.
 */
export const FOLD_PREWARM_REGISTRY_ENV = 'WALNUT_FOLD_PREWARM_REGISTRY'

/** The registry of a host's one service, by its state dir (the install root). */
export function serviceRegistryFile(stateDir: string): string {
  return path.join(stateDir, SESSION_REGISTRY_NAME)
}

/** The registry of a daemon program (mode 'start'), by its runtime dir. */
export function programRegistryFile(daemonDir: string): string {
  return path.join(daemonDir, SESSION_REGISTRY_NAME)
}

/**
 * The registry of a runtime, by its mode: a service with a state dir keeps it there, everything
 * else in its runtime dir. The daemon's own REGISTRY_FILE and every server-side reader use this.
 */
export function sessionRegistryFile(of: { service: boolean; daemonDir: string; stateDir?: string | null }): string {
  return of.service && of.stateDir ? serviceRegistryFile(of.stateDir) : programRegistryFile(of.daemonDir)
}
