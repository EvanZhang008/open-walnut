/**
 * Where the Mac-shaped run's unix sockets go, built from the names the world itself uses, so a work dir (and B's root)
 * can be judged before anything starts: a unix socket path holds 103 bytes at most (macOS's sun_path with its NUL).
 *
 * Run 312589 (2026-12-06) was given a work dir one byte too long for A's leader relay socket; the driver found it only after
 * the Mac had been staged and its agent had dialed in. The driver now checks every path here first (leader-switch-rehearsal.ts),
 * picks a short work dir itself when none is given, and tests/e2e/leader-switch-mac-fake-ports.test.ts fails when a run makes
 * a socket longer than the longest one listed here (a new socket this list does not cover).
 *
 * No imports beyond node and pure name helpers: the driver loads it before it reads anything else.
 */
import fs from 'node:fs'
import path from 'node:path'
import crypto from 'node:crypto'
import { RELAY_SOCKET_MAX_BYTES, leaderRelaySocketPath } from '../../src/lib/leader-relay-names.js'
import { hostCallSocketPath } from '../../src/providers/host-call-token-core.js'
import { GATEWAY_SOCKET_FILENAME } from '../../src/providers/gateway-core.js'
import { psSocketOf } from './mac-ps-broker.js'

export const SOCKET_MAX_BYTES = RELAY_SOCKET_MAX_BYTES
/** What a work dir the driver picks leaves free under SOCKET_MAX_BYTES for the longest socket of the run. */
export const PICKED_MARGIN_BYTES = 4

/** The folder of one run under the work dir: its start time (fixed length). */
export const runStamp = (d: Date = new Date()): string => d.toISOString().replace(/[:.]/g, '-')
/** Under a run's folder: rehearsal (a)/(b) between machines (leader-switch-rehearsal.ts `--remote`). */
export const REMOTE_DIR = 'remote'
/** Under REMOTE_DIR: the Mac-shaped world (remote-rehearsal.ts rehearseMacShaped). */
export const MAC_WORLD_DIR = 'mac'
/** Under a world's root: one folder per machine of this computer (remote-world.ts buildRemoteWorld). */
export const MACHINES_DIR = 'machines'
/** A machine's daemon folder (remote-world.ts: each machine's daemon runs there). */
export const machineDaemonDir = (machineDir: string): string => path.join(machineDir, 'daemon')
/** B's machine folder under its root on the other machine (real-world.ts, mac-dial.ts agentEnvFor and runLockPort). */
export const bMachineDir = (root: string): string => `${root.replace(/\/+$/, '')}/machine`

/** The sockets a daemon makes in its folder (each name has a fixed length): its leader relay, its host-call entry, its gateway. */
export function daemonSockets(daemonDir: string): string[] {
  return [leaderRelaySocketPath(daemonDir, 'any'), hostCallSocketPath(path, crypto, daemonDir, 'any'), path.join(path.resolve(daemonDir), GATEWAY_SOCKET_FILENAME)]
}

/** The machines of the Mac-shaped world that run on this computer (B is on the other machine). */
const HERE = ['a', 'h'] as const

/** Every socket of a Mac-shaped run: `here` under its run folder `work` (A's side), `there` under B's root. */
export function macRunSockets(work: string, bRoot: string): { here: string[]; there: string[] } {
  const machines = path.join(path.resolve(work), REMOTE_DIR, MAC_WORLD_DIR, MACHINES_DIR)
  return { here: HERE.flatMap((k) => daemonSockets(machineDaemonDir(path.join(machines, k)))), there: [...daemonSockets(machineDaemonDir(bMachineDir(bRoot))), psSocketOf(bRoot)] }
}

export const longest = (paths: readonly string[]): { path: string; bytes: number } =>
  paths.map((p) => ({ path: p, bytes: Buffer.byteLength(p) })).reduce((a, b) => (b.bytes > a.bytes ? b : a), { path: '', bytes: 0 })

/** Why the run folder `work` or a root of B is too deep for a socket of the run (the byte count and the path), or null. */
export function socketRoomProblem(work: string, bRoots: readonly string[]): string | null {
  for (const root of bRoots) {
    const s = macRunSockets(work, root)
    for (const [side, list] of [['this computer, under the work dir', s.here], [`B's root ${root}`, s.there]] as const) {
      const l = longest(list)
      if (l.bytes > SOCKET_MAX_BYTES) return `${l.bytes} bytes (at most ${SOCKET_MAX_BYTES}): ${l.path} (${side})`
    }
  }
  return null
}

/**
 * A short work dir the driver makes itself (0700): `/tmp/` and four letters, so the longest socket of A's side stays
 * PICKED_MARGIN_BYTES under the limit with the run folder `stamp` under it. Throws when it does not (the layout grew).
 */
export function pickWorkRoot(stamp: string, rnd: () => number = Math.random): string {
  const letters = 'abcdefghijklmnopqrstuvwxyz0123456789'
  for (let i = 0; i < 200; i++) {
    const dir = `/tmp/${Array.from({ length: 4 }, () => letters[Math.floor(rnd() * letters.length)]).join('')}`
    const l = longest(macRunSockets(path.join(dir, stamp), '/').here)
    if (l.bytes > SOCKET_MAX_BYTES - PICKED_MARGIN_BYTES) throw new Error(`a picked work dir leaves the longest socket at ${l.bytes} bytes, over ${SOCKET_MAX_BYTES - PICKED_MARGIN_BYTES}: ${l.path}`)
    try { fs.mkdirSync(dir, { mode: 0o700 }); return dir } catch (err) { if ((err as NodeJS.ErrnoException).code !== 'EEXIST') throw err }
  }
  throw new Error('no free short work dir under /tmp')
}
