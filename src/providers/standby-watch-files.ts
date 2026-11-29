/**
 * This machine's files beside its machine id, outside every Walnut home, for the standby watch
 * (daemon-standby-watch.ts) and the leader switch's pointer (core/leader/switch/service-start-hook.ts):
 *
 *   standby-watch.json   the pointer `walnut standby receive init` writes (core/standby/receive.ts):
 *                        `{ v: 1, standbyDir, at }`, the standby folder the leader sends its copy to
 *   standby-watch.pid    the watch the daemon's clock runs: `{ pid, startTime, standbyDir, at }`
 *   standby-watch.log    its output (owner-only, capped)
 *   standby-watch.claim  held while a clock starts it, so two runtimes of one machine never start two
 *
 * And it reads one of the leader switch's: `leader-instance/standby-<hash>.json`, where the standby of a handed-over
 * home says it runs (core/leader/switch/machine-id.ts standbyServerFile). That standby keeps its own watch.
 *
 * One set per machine id file: `WALNUT_MACHINE_ID_FILE` names another (the one-computer rehearsal's two
 * "machines", core/leader/switch/machine-id.ts), else `<HOME>/.local/state/open-walnut`.
 *
 * Imports node:path and node:os only: the daemon bundle, the receive op and the service start hook read it.
 */
import os from 'node:os'
import path from 'node:path'

/** The dir of this machine's id file: where its machine-wide files live. `env.HOME` first (a daemon runtime's own env). */
export function machineStateDir(env: Record<string, string | undefined> = process.env): string {
  const idFile = env.WALNUT_MACHINE_ID_FILE || path.join(env.HOME || os.homedir(), '.local', 'state', 'open-walnut', 'machine-id')
  return path.dirname(idFile)
}

export interface StandbyWatchFiles { pointer: string; pid: string; log: string; claim: string }

export function standbyWatchFiles(env: Record<string, string | undefined> = process.env): StandbyWatchFiles {
  const dir = machineStateDir(env)
  return {
    pointer: path.join(dir, 'standby-watch.json'),
    pid: path.join(dir, 'standby-watch.pid'),
    log: path.join(dir, 'standby-watch.log'),
    claim: path.join(dir, 'standby-watch.claim'),
  }
}

/** Where the standby of a handed-over home writes its pid file (machine-id.ts standbyServerFile: `standby-<16 hex>.json` here). */
export function handedOverStandbyDir(env: Record<string, string | undefined> = process.env): string {
  return path.join(machineStateDir(env), 'leader-instance')
}
export const HANDED_OVER_STANDBY_FILE = /^standby-[0-9a-f]{16}\.json$/

export interface StandbyWatchPointer { v: 1; standbyDir: string; at: string }

/** A pointer unchanged is written again this often (its `at`), so a reader sees the leader still sends. */
export const STANDBY_POINTER_REFRESH_MS = 60 * 60_000

/** The pointer as written, or null: version 1 and an absolute standby folder. Whether the folder exists is the reader's to look. */
export function parseStandbyWatchPointer(text: string): StandbyWatchPointer | null {
  let p: Partial<StandbyWatchPointer> | null
  try { p = JSON.parse(text) as Partial<StandbyWatchPointer> | null } catch { return null }
  if (!p || p.v !== 1 || typeof p.standbyDir !== 'string' || !path.isAbsolute(p.standbyDir) || typeof p.at !== 'string') return null
  return { v: 1, standbyDir: path.resolve(p.standbyDir), at: p.at }
}

/** Whether a pointer already says `standbyDir` and was written within the refresh hour of `now` (then it is not written again). */
export function standbyPointerFresh(held: StandbyWatchPointer | null, standbyDir: string, now: number): boolean {
  if (!held || held.standbyDir !== path.resolve(standbyDir)) return false
  const at = Date.parse(held.at)
  return Number.isFinite(at) && Math.abs(now - at) < STANDBY_POINTER_REFRESH_MS
}
