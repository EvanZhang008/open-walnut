/**
 * Who runs and judges a session (docs/plan/one-service-every-host.md, phase 2): the one question
 * every leader-side gate asks before it acts on a session.
 *
 *   'host'    the session's row says `judge: 'host'` and its host is not this server: that host's
 *             own service assembles, runs and judges it. The leader keeps a copy (the channel
 *             applies it), forwards commands, and does none of the session's own work: no
 *             resend, respawn, recovery, snapshot repair or turn-end queue drain.
 *   'here'    this server runs and judges it, with the session classes and the session port on its
 *             own data. On the leader that is (1) its own machine's sessions: the leader IS their
 *             host, and they run the very code a host's service runs for its own sessions
 *             (ClaudeCodeSession / SessionRunner / AcpSession, the same runtime link, the same
 *             resend family), only with no channel between the judge and the leader, since they are
 *             one process (tests/providers/session-classes-one-path.test.ts keeps the classes free
 *             of a branch for them); and (2) the sessions of an ssh host whose service does not
 *             judge them (not upgraded, or its switch off): the leader reads their lines over the
 *             daemon link, the one path phase 4 removes.
 *
 * Until 2026-11-24 'here' was called 'legacy', which read as if the leader's own machine's
 * sessions took an old path; the value is never stored (a row says only `judge: 'host'` or
 * nothing), so the rename changes no data.
 *
 * For a start (no session yet): 'host' when the switch is on for that host (session-channel/switch.ts
 * hostRunsSessionsFor) and its service names SESSION_JUDGE_CAP; the leader side
 * (session-channel/leader-side.ts) installs that probe. With nothing installed, and on every server whose store never applied a
 * host's channel, every answer is 'here' at the cost of one small query once.
 */
import { anyChannelCursor, hostJudgedRuntimesInStore, sessionJudgeInStore, sessionTaskAndEngineInStore } from '../session-db.js'
import { isAcpEngine } from '../agents/engine-registry.js'
import { judgedByHost, rowOwnedHere, thisHostKey } from './session-row-owner.js'
import type { SessionRecord } from '../types.js'

export type Judge = 'host' | 'here'

/** Sessions known to be a host's (a start it answered, a row the channel applied): sid -> host. */
const known = new Map<string, string>()
/** Rows seen in the store that are not a host's; bounded, cleared when full. */
const hereRows = new Set<string>()
const HERE_MEMO_MAX = 20_000
/** Sessions this host replica runs for its leader (taskSideOnLeader said so); bounded, cleared when full. */
const ownHere = new Set<string>()
/**
 * Sessions taken back from their host (forgetHostJudged): the store's row may still say the host's
 * for a moment (takeStartBack writes it back after its awaits), so a read in between learns nothing
 * from it. Cleared when the row reads as this server's, or the host's start or row is noted again.
 */
const takenBack = new Set<string>()
/**
 * Sessions being taken back from their host right now (providers/host-handover.ts takeStartBack,
 * from its first step to its last), counted: two take-backs of one session can overlap. Until the
 * take-back wrote this server's row back, that row still says the host's, and a write of the
 * session's own fields here is left out as the host's (session-row-owner.ts ownedPartOf). So judgeOf
 * keeps answering 'host' for it, and a step on the session waits for the take-back's end
 * (sessions/host-judged-controls.ts waitOutHandOver) instead of going this server's own way on a
 * row it cannot write yet (2026-12-25: a mode picked in that moment was answered as saved and was
 * saved nowhere). judgingHostOf answers null from the first step on, as before: no host is asked
 * for the session any more.
 */
const takingBack = new Map<string, number>()
/**
 * ACP worker runtime id -> its host-judged session (the session command gate maps a runtime-keyed
 * command with it). Kept where host rows are learned and forgotten, never by a store scan on a send.
 */
const runtimeSessions = new Map<string, string>()
/** sid -> its runtime id, or null for a session that has none and never will (a native engine's). */
const runtimeOfSid = new Map<string, string | null>()
/** Did this store ever apply a host's channel? null: not asked yet. */
let anyCursor: boolean | null = null
/** A host replica whose leader is an older Walnut without the session channel judges none of its own rows (session-channel/old-leader-watch.ts). */
let standsDown = false

/**
 * The leader side's answer for a start on `host`: true (its own service runs it), the host key of
 * the service that runs it (another name of the same machine, whose service goes by that name),
 * or false / null (this server judges it).
 */
type StartProbe = (host: string) => boolean | string | null
let startProbe: StartProbe | null = null

/** Installed by the leader side: does `host`'s service run and judge sessions now (switch on, capability named, linked)? */
export function setHostJudgeProbe(probe: StartProbe | null): void {
  startProbe = probe
}

/**
 * The host key whose service would run a new session started on `host`, or null (this server would): `host`
 * itself, or the name its machine's one service goes by when `host` is another name of that
 * machine (an ssh row of a box that joined the host network: one daemon, one service).
 */
export function hostServiceKeyOf(host: string | undefined): string | null {
  if (!host || host === '__local__' || !startProbe) return null
  try {
    const a = startProbe(host)
    return a === true ? host : typeof a === 'string' && a !== '' && a !== '__local__' ? a : null
  } catch { return null }
}

/** The leader learned that `sid` is `host`'s (its start answered, the channel wrote its row, a rename). */
export function noteHostJudged(sid: string, host: string): void {
  if (!sid || !host) return
  known.set(sid, host)
  hereRows.delete(sid)
  takenBack.delete(sid)
  anyCursor = true
  learnRuntime(sid)
}

/**
 * A start the leader handed to a host did not go (or a deleted row): `sid` is not that host's after
 * all. Its row may still say so until the take-back writes it (see takenBack).
 */
export function forgetHostJudged(sid: string): void {
  known.delete(sid)
  if (takenBack.size >= HERE_MEMO_MAX) takenBack.clear()
  takenBack.add(sid)
  const rt = runtimeOfSid.get(sid)
  if (rt) runtimeSessions.delete(rt)
  runtimeOfSid.delete(sid)
}

/** The ACP runtime of a host-judged session, read once its row names one (one row by its key). */
function learnRuntime(sid: string): void {
  if (runtimeOfSid.has(sid)) return
  let row: ReturnType<typeof sessionTaskAndEngineInStore>
  try { row = sessionTaskAndEngineInStore(sid) } catch { return }
  if (!row) return
  if (row.acpRuntimeId) {
    if (runtimeSessions.size >= HERE_MEMO_MAX) runtimeSessions.clear()
    runtimeSessions.set(row.acpRuntimeId, sid)
    runtimeOfSid.set(sid, row.acpRuntimeId)
  } else if (!isAcpEngine((row.engine ?? undefined) as SessionRecord['engine'])) {
    // A native session has no worker, ever; an ACP one without its runtime yet is read again at its next row.
    if (runtimeOfSid.size >= HERE_MEMO_MAX) runtimeOfSid.clear()
    runtimeOfSid.set(sid, null)
  }
}

/** The host-judged session whose ACP worker is `runtimeId`, or null. A map lookup: no store read. */
export function hostJudgedSessionOfRuntime(runtimeId: string): string | null {
  return (runtimeId && runtimeSessions.get(runtimeId)) || null
}

/**
 * At the leader side's boot: the runtimes of the host-judged ACP sessions the store holds (one read,
 * off any send), so a runtime-keyed command is mapped before anything else learned its session.
 */
export function seedHostJudgedRuntimes(): Promise<number> {
  const seed = seedFromStore()
  // What a command waits for: the seed, or HOST_JUDGED_SEED_WAIT_MS, whichever is first; then it is
  // mapped against what the map holds, as before the seed read off the loop.
  let timer: ReturnType<typeof setTimeout> | undefined
  const bounded: Promise<void> = Promise.race([
    seed.then(() => {}, () => {}),
    new Promise<void>((resolve) => { timer = setTimeout(resolve, HOST_JUDGED_SEED_WAIT_MS); timer.unref?.() }),
  ]).finally(() => { clearTimeout(timer); if (seeding === bounded) seeding = null })
  seeding = bounded
  lastSeed = seed
  return seed
}

let lastSeed: Promise<number> | null = null
/** Tests: the last seed's own read (not the bounded wait commands get), or null when none ran. */
export function _hostJudgedSeedForTesting(): Promise<number> | null { return lastSeed }

/** The longest a runtime-keyed command waits for the boot's seed (session-command-gate.ts runtimeMapFor). */
export const HOST_JUDGED_SEED_WAIT_MS = 10_000

async function seedFromStore(): Promise<number> {
  let rows: Array<{ sid: string; host: string; runtimeId: string }>
  // Read off the loop (it reads the payload of every row with a host); applied in one step.
  try { rows = await hostJudgedRuntimesInStore() } catch { return 0 }
  const here = thisHostKey()
  let n = 0
  for (const r of rows) {
    // A session learned while the read ran (learnRuntime) is known as it stands now, not as read.
    if (!r.host || r.host === here || takenBack.has(r.sid) || runtimeOfSid.has(r.sid)) continue
    runtimeSessions.set(r.runtimeId, r.sid)
    runtimeOfSid.set(r.sid, r.runtimeId)
    n++
  }
  return n
}

/** The boot's seed while it reads, bounded by HOST_JUDGED_SEED_WAIT_MS (a runtime-keyed command waits for it: no map yet means no session found), else null. */
let seeding: Promise<void> | null = null
export function hostJudgedRuntimesSeeding(): Promise<void> | null { return seeding }

/** The host whose service judges `sid`, or null (this server judges it, or no such row). */
export function judgingHostOf(sid: string): string | null {
  if (!sid) return null
  const k = known.get(sid)
  if (k !== undefined) return k
  if (hereRows.has(sid)) return null
  if (anyCursor === null) {
    try { anyCursor = anyChannelCursor() } catch { return null }
  }
  if (!anyCursor) return null
  let row: ReturnType<typeof sessionJudgeInStore>
  try { row = sessionJudgeInStore(sid) } catch { return null }
  // No row yet (a start in flight): never remembered, it may be a host's a moment later.
  if (!row) return null
  const here = thisHostKey()
  if (row.judgedByHost && row.host && row.host !== here) {
    // Taken back: its row is written back to the leader's in a moment (forgetHostJudged).
    if (takenBack.has(sid)) return null
    known.set(sid, row.host)
    learnRuntime(sid)
    return row.host
  }
  takenBack.delete(sid)
  if (hereRows.size >= HERE_MEMO_MAX) hereRows.clear()
  hereRows.add(sid)
  return null
}

/** Can any session of this store be a host's (a host's start answered, or its channel applied here)? judgingHostOf's own memo. */
export function hostJudgedRowsMayExist(): boolean {
  if (known.size > 0) return true
  if (anyCursor === null) {
    try { anyCursor = anyChannelCursor() } catch { return false }
  }
  return anyCursor
}

/** A take-back of `sid` from its host begins (`underWay`) or has ended (see takingBack). */
export function noteTakeBack(sid: string, underWay: boolean): void {
  const n = (takingBack.get(sid) ?? 0) + (underWay ? 1 : -1)
  if (n > 0) takingBack.set(sid, n)
  else takingBack.delete(sid)
}

/** Is `sid` being taken back from its host, its row here not written back yet (noteTakeBack)? */
export function takeBackUnderWay(sid: string): boolean {
  return takingBack.has(sid)
}

/**
 * Who judges this existing session. A session being taken back from its host still reads 'host'
 * until its row here is this server's again (see takingBack).
 */
export function judgeOf(sid: string): Judge {
  return judgingHostOf(sid) !== null || takingBack.has(sid) ? 'host' : 'here'
}

/**
 * On a host replica that runs its sessions: is `sid` one of them (its row this host's own,
 * session-row-owner.ts rowOwnedHere)? Its task side (the task's phase, its session links) is the
 * leader's, done from the facts this host sends (session-channel/leader-tasks.ts, and the leader's
 * own turn-end handlers on the facts it re-emits), so a write of it here is skipped, never tried:
 * the task store here is a read-only copy. Outside the session classes (their port answers it,
 * session-channel/host-port.ts) each such write passes one of three gates that ask this:
 * applySessionPhase (phase.ts), the session-link writer (task-manager.ts), and the session hooks'
 * dispatcher (the leader runs them on the facts it re-emits). Always false on the leader (no host
 * key), at no cost.
 */
export function taskSideOnLeader(sid: string | null | undefined): boolean {
  const here = thisHostKey()
  if (!sid || !here) return false
  if (ownHere.has(sid)) return true
  let row: ReturnType<typeof sessionJudgeInStore>
  try { row = sessionJudgeInStore(sid) } catch { return false }
  const own = rowOwnedHere(row ? { judge: row.judgedByHost ? 'host' : undefined, host: row.host ?? undefined } : null, here)
  // A row this host made stays its own; asked on every event of its session (the hooks, a stream's phase).
  if (own) {
    if (ownHere.size >= HERE_MEMO_MAX) ownHere.clear()
    ownHere.add(sid)
  }
  return own
}

/** Who judges the session of a record the caller holds (a boot scan): the same rule, no lookup. */
export function judgeOfRecord(rec: Pick<SessionRecord, 'judge' | 'host'> | null | undefined): Judge {
  return judgedByHost(rec) && !rowOwnedHere(rec, thisHostKey()) ? 'host' : 'here'
}

/**
 * Does this server run and judge `sid` itself? On the leader: every session but a host's (judgeOf
 * 'here'). On a host replica that runs its sessions: only its own rows (taskSideOnLeader); a
 * copied row is its leader's (or another host's) to judge, never this one's. The resend, respawn
 * and recovery family asks this on both sides, so each session has exactly one of them acting.
 */
export function judgedHere(sid: string): boolean {
  return thisHostKey() ? !standsDown && taskSideOnLeader(sid) : judgeOf(sid) === 'here'
}

/** The records this server runs and judges itself (a boot scan): judgedHere, from the record alone. */
export function judgedHereRecords<R extends Pick<SessionRecord, 'judge' | 'host'>>(recs: readonly R[]): R[] {
  const here = thisHostKey()
  if (here) return standsDown ? [] : recs.filter((r) => rowOwnedHere(r, here))
  return recs.filter((r) => judgeOfRecord(r) === 'here')
}

/**
 * A host replica stands down (true) or judges its own rows again (false): its leader is an older
 * Walnut that judges every session itself (session-channel/old-leader-watch.ts). Its rows stay its
 * own (taskSideOnLeader is unchanged: their task side is still never written here); only judging them
 * stops. Nothing on a leader, which has no host key.
 */
export function setHostStandsDown(on: boolean): void {
  standsDown = on
}

export function hostStandsDown(): boolean {
  return standsDown
}

/** The session a bus event is about (its data's sessionId), if any. */
export function sessionOfEvent(event: { data: unknown }): string | undefined {
  const sid = (event.data as { sessionId?: unknown } | null | undefined)?.sessionId
  return typeof sid === 'string' && sid ? sid : undefined
}

/**
 * A bus handler for the sessions this server runs and judges itself (judgedHere): on the leader an
 * event of a host-judged session (a fact its host sent) is skipped, since its host did that
 * session's own work already; on a host an event of a copied row is skipped. The resend, respawn
 * and recovery subscribers take their handler through this.
 */
export function judgedHereOnly<E extends { data: unknown }, R>(handler: (event: E) => R): (event: E) => R | undefined {
  return (event: E) => {
    const sid = sessionOfEvent(event)
    if (sid && !judgedHere(sid)) return undefined
    return handler(event)
  }
}

/**
 * Who would judge a new session on `host`. A start on this machine ('' or '__local__') is 'here':
 * the leader is that machine's host and runs it on the one host-side path (see the header).
 */
export function judgeOfStart(host: string | undefined): Judge {
  return hostServiceKeyOf(host) !== null ? 'host' : 'here'
}

/** Rows this host gave back to its leader: whose they are is read again, never from the memo. */
export function forgetJudgedHere(sids: readonly string[]): void {
  for (const sid of sids) ownHere.delete(sid)
}

export function _resetJudgeOfForTesting(): void {
  known.clear()
  hereRows.clear()
  ownHere.clear()
  takenBack.clear()
  takingBack.clear()
  runtimeSessions.clear()
  runtimeOfSid.clear()
  seeding = null
  lastSeed = null
  anyCursor = null
  startProbe = null
  standsDown = false
}
