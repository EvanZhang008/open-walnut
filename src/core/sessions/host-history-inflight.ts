/**
 * Host reads in flight (sessions/host-history-reads.ts viaHost): concurrent reads of the same reader
 * and arguments share one call to the host, and a page's read that joins one already running longer
 * than a whole request ceiling answers "still loading" sooner (joinRead).
 *
 * A read joins only a read that began after its session last changed (historyChangeSeq): a turn's end,
 * an error or a system event of the session, or its host's link coming back (rows were written while
 * it was away and no event said so). 2026-12-12 (the 11-02 bug on the leader): a delta asked because a
 * turn ended joined a read that began before the turn's last rows were written, and answered without
 * them; nothing asked again.
 *
 * The same rule lets a whole answer stand for a little while: an answer the host gave in the last
 * FRESH_ANSWER_MS, to a read begun after the session's last change, answers the next read of the
 * same reader and arguments with no ask (freshHostAnswer), never while the session has a turn in
 * flight (its rows are being written, and a client that opens mid-turn takes the stream from now on).
 * 2026-12-12 fixture: after a reconnect each read that started after the previous one finished asked
 * the host again, 8 asks per session where every answer was `same`.
 */
import { bus, EventNames, type BusEvent } from '../event-bus.js'
import { countForPage, currentReadAsk } from '../hosts/read-progress.js'
import type { HostAnswerTiming } from './host-history-answer.js'
import { slowJoinWaitMs } from '../hosts/polled-read-wait.js'
import { meterRemoteWait } from '../remote-wait.js'

const inflight = new Map<string, Promise<unknown>>()
/** When each host read in flight began, by its promise (joinRead). */
const inflightAt = new Map<Promise<unknown>, number>()
/** The change count when each host read in flight began (historyChangeSeq). */
const inflightSeq = new Map<Promise<unknown>, number>()
/** What the host said it spent on each answer to a read in flight, as they come. */
const inflightSpent = new WeakMap<Promise<unknown>, HostAnswerTiming[]>()

/** The host's own time in a read, for the page that started it and each that joined it (none said: none counted). */
function countHostTime(spent: HostAnswerTiming[]): void {
  if (spent.length > 0) countForPage((page) => {
    for (const t of spent) {
      page.hostReadMs = (page.hostReadMs ?? 0) + t.readMs
      page.hostEncodeMs = (page.hostEncodeMs ?? 0) + t.encodeMs
      if (t.fileBytes !== undefined) page.fileBytes = t.fileBytes
      if (t.readMarks) page.readMarks = () => t.readMarks!
    }
  })
}

/** Changes counted this run; each change of a session or a host takes the next number. */
let changes = 0
/** The number of each session's last change, at most CHANGES_KEPT sessions (newest last). */
const sessionChange = new Map<string, number>()
const CHANGES_KEPT = 4096
/** The newest change number forgotten with its session: a session not listed changed no later. */
let forgottenUpTo = 0
/** The number of each host's link's last return. */
const hostChange = new Map<string, number>()

/**
 * The events after which a session's transcript may have rows a read begun before has not (a turn's
 * end, an error, a system event, the human's line taken by the CLI, the process gone), and the status
 * change that starts or ends a turn (running: rows are being written until it ends).
 */
export const HISTORY_CHANGE_EVENTS = [
  EventNames.SESSION_RESULT, EventNames.SESSION_BATCH_COMPLETED, EventNames.SESSION_ERROR, EventNames.SESSION_SYSTEM_EVENT,
  EventNames.SESSION_USER_LINE, EventNames.SESSION_ENDED, EventNames.SESSION_STATUS_CHANGED,
]
/** Sessions with a turn in flight (their last status change said `running`). */
const turnsInFlight = new Set<string>()
/**
 * The last process status seen of each session (a status change, or its record when none came yet),
 * at most CHANGES_KEPT sessions: one whose status this run never saw may be mid-turn (a leader started
 * during a turn hears no change until it ends), and no answer of moments ago stands for it.
 */
const statusSeen = new Map<string, unknown>()
function noteStatus(sid: string, status: unknown): void {
  statusSeen.delete(sid)
  statusSeen.set(sid, status)
  if (status === 'running') turnsInFlight.add(sid)
  else turnsInFlight.delete(sid)
  while (statusSeen.size > CHANGES_KEPT) {
    const oldest = statusSeen.keys().next().value!
    statusSeen.delete(oldest)
    turnsInFlight.delete(oldest)
  }
}
/** Learns `sid`'s process status from its record once, when no status change of it came this run. */
export async function knowTurnState(sid: string): Promise<void> {
  // Heard from here on: a turn that starts after the row is read is a change event.
  watchChanges()
  if (statusSeen.has(sid)) return
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js')
    const status = (await getSessionByClaudeId(sid))?.process_status
    // A status change that came meanwhile is newer than the record.
    if (!statusSeen.has(sid)) noteStatus(sid, status)
  } catch { /* unknown: none stands for it */ }
}
/** Whether no turn of `sid` runs, as its last process status says (undefined: none seen in this run, knowTurnState). */
export function knownIdle(sid: string): boolean | undefined {
  return statusSeen.has(sid) ? !turnsInFlight.has(sid) : undefined
}
let watching = false
function watchChanges(): void {
  if (watching) return
  watching = true
  bus.subscribe('host-history-inflight', (event: BusEvent) => {
    const data = event.data as { sessionId?: unknown; process_status?: unknown } | null
    const sid = data?.sessionId
    if (typeof sid !== 'string' || !sid) return
    if (event.name === EventNames.SESSION_STATUS_CHANGED) {
      // Only a turn starting or ending is a change: a status snapshot of the same process state
      // (its activity, a prompt) writes no rows, and would keep reads from joining mid-turn.
      const same = statusSeen.has(sid) && statusSeen.get(sid) === data?.process_status
      noteStatus(sid, data?.process_status)
      if (same) return
    }
    noteSessionHistoryChanged(sid)
  }, { global: true, interest: HISTORY_CHANGE_EVENTS })
}

/** How long a whole answer of the host stands for the next read of it (freshHostAnswer). */
export const FRESH_ANSWER_MS = 2_000
const FRESH_ANSWERS_KEPT = 512
/** FRESH_ANSWER_MS, but for tests of the host's own answers (each read there is asked of it). */
let freshAnswerMs = FRESH_ANSWER_MS
/**
 * The last whole answer of each key: its version (the answer itself is the one kept, under the kept
 * answers' budget), the change count its read began at, when it came, and whether it holds each
 * row's asides (asked only while this server draws hidden parts).
 */
const freshAnswers = new Map<string, { version: string; seq: number; at: number; asides: boolean }>()

/** The host answered `key` (whole, or `same`) to a read begun at change count `seq`. */
export function noteHostAnswer(key: string, version: string, seq: number, asides: boolean): void {
  const now = Date.now()
  freshAnswers.delete(key)
  freshAnswers.set(key, { version, seq, at: now, asides })
  for (const [k, e] of freshAnswers) {
    if (freshAnswers.size <= FRESH_ANSWERS_KEPT && now - e.at < freshAnswerMs) break
    freshAnswers.delete(k)
  }
}

/** Whether `key` has an answer of moments ago noted (freshHostAnswer says whether it stands). */
export function hasFreshAnswer(key: string): boolean {
  return freshAnswers.has(key)
}

/**
 * The version of the host's answer of `key` from the last FRESH_ANSWER_MS, when its read began after
 * `sid` last changed, `sid` is known to have no turn in flight, and it was asked with the same asides
 * (`asides`); else undefined (ask the host).
 */
export function freshHostAnswer(key: string, sid: string, host: string, asides: boolean): { version: string } | undefined {
  const e = freshAnswers.get(key)
  if (!e) return undefined
  if (Date.now() - e.at >= freshAnswerMs || e.seq < historyChangeSeq(sid, host) || !statusSeen.has(sid) || turnsInFlight.has(sid)) {
    freshAnswers.delete(key)
    return undefined
  }
  return e.asides === asides ? { version: e.version } : undefined
}

/** Tests of the host's answers: how long one stands for the next read (0: never; FRESH_ANSWER_MS: as served). */
export function _setFreshAnswerMsForTesting(ms: number): void {
  freshAnswerMs = ms
}

/** `sid`'s transcript may have moved on (its turn ended, it erred): no read begun before this is joined. */
export function noteSessionHistoryChanged(sid: string): void {
  sessionChange.delete(sid)
  sessionChange.set(sid, ++changes)
  while (sessionChange.size > CHANGES_KEPT) {
    const [oldest, at] = sessionChange.entries().next().value!
    sessionChange.delete(oldest)
    forgottenUpTo = Math.max(forgottenUpTo, at)
  }
}

/** The change count of each session's last in-place rewind, at most CHANGES_KEPT sessions (newest last). */
const rewoundAt = new Map<string, number>()

/**
 * `sid` was rewound in place (session-history.ts invalidateSessionHistoryCaches): its transcript's
 * bytes are the same and their meaning is not. A read begun before this answers with the turn that
 * was taken back, so beside not being joined (as after any change) its answer is not kept either
 * (beganBeforeRewind): a kept answer is what a failed read falls back to.
 */
export function noteSessionHistoryRewound(sid: string): void {
  noteSessionHistoryChanged(sid)
  rewoundAt.delete(sid)
  rewoundAt.set(sid, changes)
  if (rewoundAt.size > CHANGES_KEPT) rewoundAt.delete(rewoundAt.keys().next().value!)
}

/** Whether a read of `sid` begun at change count `seq` (changesNow) began before its last rewind. */
export function beganBeforeRewind(sid: string, seq: number): boolean {
  const at = rewoundAt.get(sid)
  return at !== undefined && seq < at
}

/** `host`'s link came back: rows of any of its sessions may have been written meanwhile. */
export function noteHostLinkBack(host: string): void {
  hostChange.set(host, ++changes)
}

/** The number of the last change of `sid` on `host` (a read begun at this count or later may be joined). */
export function historyChangeSeq(sid: string, host: string): number {
  // Counted from the first ask of it on (the route's key asks before any host read has started).
  watchChanges()
  return Math.max(sessionChange.get(sid) ?? forgottenUpTo, hostChange.get(host) ?? 0)
}

/**
 * The read of `key`: joins the one in flight (for `sid`, only one begun after its last change), else
 * starts it with `start`; `finish` turns its result into the caller's answer, and the read stays
 * joinable until the starter's `finish` ends. `start` notes in `spent` what the host said of its time.
 */
export async function sharedHostRead<T>(key: string, host: string, start: (spent: HostAnswerTiming[]) => Promise<unknown>, finish: (got: unknown) => Promise<T>, sid?: string): Promise<T> {
  watchChanges()
  const inFlight = inflight.get(key)
  const shared = inFlight && (sid === undefined || (inflightSeq.get(inFlight) ?? -1) >= historyChangeSeq(sid, host)) ? inFlight : undefined
  if (shared) {
    // A page that waits on another's read asked no host itself: its wait is counted apart (PageTally).
    // It waits on that host all the same (core/remote-wait.ts): the call is the other read's.
    const joinedAt = Date.now()
    try {
      return finish(await meterRemoteWait(host, () => joinRead(shared, host)))
    } finally {
      countForPage((t) => { t.joins++; t.joinMs += Date.now() - joinedAt })
      countHostTime(inflightSpent.get(shared) ?? [])
    }
  }
  const seq = changes
  const spent: HostAnswerTiming[] = []
  const run = start(spent)
  inflight.set(key, run)
  inflightAt.set(run, Date.now())
  inflightSeq.set(run, seq)
  inflightSpent.set(run, spent)
  try {
    return await finish(await run)
  } finally {
    countHostTime(spent)
    inflightAt.delete(run)
    inflightSeq.delete(run)
    if (inflight.get(key) === run) inflight.delete(key)
  }
}

/**
 * A page's read (ReadAsk preferCopy, with a ceiling) that joins a host read already running longer
 * than a whole request ceiling answers "still loading" by the shorter join ceiling (polled-read-wait.ts
 * slowJoinWaitMs), and the read goes on for whoever asks next. This is the host-judged half of
 * remote-read-bound.ts joinCeiling: a page's delta poll is no shared bound read, but its host read is
 * the same one the full polls join. Any other read waits for the run as before.
 */
async function joinRead(run: Promise<unknown>, host: string): Promise<unknown> {
  const ask = currentReadAsk()
  const at = inflightAt.get(run)
  const waitMs = ask?.preferCopy && ask.answerByAt !== undefined && at !== undefined ? slowJoinWaitMs(at, ask.answerByAt) : null
  if (waitMs === null) return run
  let timer: ReturnType<typeof setTimeout> | undefined
  const late = new Promise<typeof LATE>((resolve) => { timer = setTimeout(() => resolve(LATE), waitMs) })
  const got = await Promise.race([run, late]).finally(() => clearTimeout(timer))
  if (got !== LATE) return got
  const [{ HostStillLoadingError }, { hostDisplayNameFor }] = await Promise.all([import('../hosts/remote-read-bound.js'), import('../hosts/host-display-name.js')])
  throw new HostStillLoadingError(host, await hostDisplayNameFor(host))
}
const LATE = Symbol('late')

/** The change count now: a read that begins now notes it, for the answer it keeps (keepsNewest, noteHostAnswer). */
export function changesNow(): number {
  watchChanges()
  return changes
}

/** The change count each kept answer's read began at, at most CHANGES_KEPT keys (newest last). */
const keptFrom = new Map<string, number>()
/**
 * Whether the whole answer of `key` from a read begun at change count `seq` is the one to keep: no
 * read begun later kept one already. Two reads of a key run at once when the second began after the
 * session changed (it does not join the first), and the first may end last.
 */
export function keepsNewest(key: string, seq: number): boolean {
  const had = keptFrom.get(key)
  if (had !== undefined && had > seq) return false
  keptFrom.delete(key)
  keptFrom.set(key, seq)
  if (keptFrom.size > CHANGES_KEPT) keptFrom.delete(keptFrom.keys().next().value!)
  return true
}

/** Tests: the host reads under way started `ms` earlier than they did. */
export function _ageHostReadsForTesting(ms: number): void {
  for (const [run, at] of inflightAt) inflightAt.set(run, at - ms)
}

/** Tests: no read is in flight. */
export function _forgetHostReadsInFlightForTesting(): void {
  inflight.clear()
  inflightAt.clear()
  inflightSeq.clear()
  freshAnswers.clear()
  turnsInFlight.clear()
  statusSeen.clear()
  sessionChange.clear()
  hostChange.clear()
  keptFrom.clear()
  rewoundAt.clear()
  forgottenUpTo = 0
}
