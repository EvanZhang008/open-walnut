/**
 * Which machine this process runs on, as the write permission's holder id: the machine's one
 * stable id (src/core/machine-id.ts, `~/.local/state/open-walnut/machine-id`, the id the daemons
 * send in their hello), so a machine has one identity.
 *
 * `WALNUT_MACHINE_ID_FILE` names another file, read as it is and never made or rewritten. It is
 * for running two "machines" on one computer (the one-machine rehearsal and its tests, whose ids
 * are readable names, not the 32-hex form the stable id has); nothing in production sets it.
 */
import { createHash } from 'node:crypto'
import path from 'node:path'
import { machineIdFile as stableMachineIdFile } from '../../machine-id.js'

export function machineIdFile(env: NodeJS.ProcessEnv = process.env): string {
  return env.WALNUT_MACHINE_ID_FILE || stableMachineIdFile()
}

/** Where it lives: src/core/machine-id.ts, so a reader outside the switch (the session channel's leader side) loads none of this file. */
export { permitHolderId } from '../../machine-id.js'

/** Where this machine keeps the witness records it serves: src/core/machine-id.ts, so a host's service finds them with nothing of the switch loaded. */
export { witnessRoot } from '../../machine-id.js'

/**
 * The instance lock of this machine's leader process (permit/instance-lock.ts): one server per
 * machine id may hold the write permission. Beside the machine-id file, so the one-machine
 * rehearsal's two "machines" each have their own.
 */
export function leaderInstanceLockPath(env: NodeJS.ProcessEnv = process.env): string {
  return path.join(path.dirname(machineIdFile(env)), 'leader-instance', 'lock')
}

/**
 * Where the standby of a handed-over home (handed-over.ts) says it runs: pid and port, for the
 * switch's side (side.ts) that stops it before a leader starts on that home. Beside the instance
 * lock, never in the home itself: the handed-over home stays byte for byte as it was.
 */
export function standbyServerFile(home: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(path.dirname(machineIdFile(env)), 'leader-instance', `standby-${homeKey(home)}.json`)
}

/** The last readiness check's verdict of the Walnut at `home` (check-verdict.ts): beside the standby's file, never in the home. */
export function checkVerdictFile(home: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(path.dirname(machineIdFile(env)), 'leader-instance', `readiness-${homeKey(home)}.json`)
}

/**
 * Where the command a standby starts for the person at this machine (standby-switch.ts: `walnut leader switch --resume`
 * or `--cancel`) writes its lines: beside the switch jobs' logs, never in the home.
 */
export function standbyCommandLog(home: string, env: NodeJS.ProcessEnv = process.env): string {
  return path.join(path.dirname(machineIdFile(env)), 'leader-switch-jobs', `standby-command-${homeKey(home)}.log`)
}

function homeKey(home: string): string {
  return createHash('sha256').update(path.resolve(home)).digest('hex').slice(0, 16)
}
