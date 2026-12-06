/**
 * Which side resumes a host-run session that a restart killed: the host that runs it, or its leader.
 * Exactly one, across releases on either side:
 *
 *   both new      the host recovers its own rows; the leader refuses them (judged-elsewhere) and only
 *                 holds the hand-back for the host's word (session-auto-recover.ts awaitHostWord).
 *   old host      (its report names no SESSION_RESTART_RECOVERY_CAP) the leader recovers its rows as it
 *                 always did. Until the host's first report says which it is, a loss waits for that word.
 *   old leader    (its config copy names no LEADER_HOST_RECOVERY_CAP) it recovers every session itself,
 *                 the host's too, so the host stands down from recovering its own rows: no double resume.
 *
 * Sync answers, from what each side last heard (leader-boot.ts look on each host report; the host's
 * restart-recovery step in session-channel/host-resend.ts on its config copy).
 */
import type { SessionRecord } from '../types.js'
import { judgedHereRecords } from './judge-of.js'
import { judgedByHost, thisHostKey } from './session-row-owner.js'

/** On the leader: each host's last word (true: it recovers its own rows). Absent: not heard yet. */
const hostSays = new Map<string, boolean>()
/** On the leader: losses of a host's rows that wait for its first word (whenHostRecoveryKnown). */
const waiters = new Map<string, Set<() => void>>()
/** On a host: its leader says it leaves the host's own rows to the host. */
let leaderLeaves = false

/** A host's report, made while its service runs, said whether it recovers its own rows. */
export function noteHostRecoversRestarts(host: string, on: boolean): void {
  if (!host) return
  hostSays.set(host, on)
  const w = waiters.get(host)
  waiters.delete(host)
  for (const fn of w ?? []) {
    try { fn() } catch { /* one waiter never stops the others */ }
  }
}

/** What the leader knows of `host`: it recovers its own rows, it is an older host, or not heard yet. */
export function hostRecoveryOf(host: string | null | undefined): 'recovers' | 'old' | 'unknown' {
  const v = host ? hostSays.get(host) : undefined
  return v === undefined ? 'unknown' : v ? 'recovers' : 'old'
}

/** Run `fn` once `host`'s first word is heard. Returns its removal. */
export function whenHostRecoveryKnown(host: string, fn: () => void): () => void {
  let set = waiters.get(host)
  if (!set) waiters.set(host, (set = new Set()))
  set.add(fn)
  return () => { waiters.get(host)?.delete(fn) }
}

/** On a host: the leader's config copy says (or stopped saying) it leaves own rows to the host. */
export function noteLeaderLeavesRecovery(on: boolean): void {
  leaderLeaves = on
}

export function leaderLeavesRecoveryToHost(): boolean {
  return leaderLeaves
}

/**
 * Is this death another side's to recover? On a host: a row it only copies, any row while it stands
 * down, and its own rows while its leader is an older one that recovers them itself. On the leader:
 * a host's row, unless that host is known to be an older one (then the leader recovers it, as before).
 */
export function recoveryJudgedElsewhere(record: Pick<SessionRecord, 'judge' | 'host'>): boolean {
  const here = judgedHereRecords([record]).length > 0
  if (thisHostKey()) return !here || !leaderLeaves
  if (here || !judgedByHost(record)) return false
  return hostRecoveryOf(record.host) !== 'old'
}

/** Tests. */
export function _resetRestartRecoverySideForTesting(): void {
  hostSays.clear()
  waiters.clear()
  leaderLeaves = false
}
