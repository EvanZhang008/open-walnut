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
 */
import { bus, EventNames, type BusEvent } from '../event-bus.js'
import { countForPage, currentReadAsk } from '../hosts/read-progress.js'
import { slowJoinWaitMs } from '../hosts/polled-read-wait.js'

const inflight = new Map<string, Promise<unknown>>()
/** When each host read in flight began, by its promise (joinRead). */
const inflightAt = new Map<Promise<unknown>, number>()
/** The change count when each host read in flight began (historyChangeSeq). */
const inflightSeq = new Map<Promise<unknown>, number>()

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
 * The events after which a session's transcript may have rows a read begun before has not: a turn's
 * end, an error, a system event, the human's line taken by the CLI, the process gone.
 */
const CHANGE_EVENTS = [
  EventNames.SESSION_RESULT, EventNames.SESSION_BATCH_COMPLETED, EventNames.SESSION_ERROR, EventNames.SESSION_SYSTEM_EVENT,
  EventNames.SESSION_USER_LINE, EventNames.SESSION_ENDED,
]
let watching = false
function watchChanges(): void {
  if (watching) return
  watching = true
  bus.subscribe('host-history-inflight', (event: BusEvent) => {
    const sid = (event.data as { sessionId?: unknown } | null)?.sessionId
    if (typeof sid === 'string' && sid) noteSessionHistoryChanged(sid)
  }, { global: true, interest: CHANGE_EVENTS })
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
 * joinable until the starter's `finish` ends.
 */
export async function sharedHostRead<T>(key: string, host: string, start: () => Promise<unknown>, finish: (got: unknown) => Promise<T>, sid?: string): Promise<T> {
  watchChanges()
  const inFlight = inflight.get(key)
  const shared = inFlight && (sid === undefined || (inflightSeq.get(inFlight) ?? -1) >= historyChangeSeq(sid, host)) ? inFlight : undefined
  if (shared) {
    // A page that waits on another's read asked no host itself: its wait is counted apart (PageTally).
    const joinedAt = Date.now()
    try {
      return finish(await joinRead(shared, host))
    } finally {
      countForPage((t) => { t.joins++; t.joinMs += Date.now() - joinedAt })
    }
  }
  const seq = changes
  const run = start()
  inflight.set(key, run)
  inflightAt.set(run, Date.now())
  inflightSeq.set(run, seq)
  try {
    return await finish(await run)
  } finally {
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

/** The change count now: a read that begins now notes it, for the answer it keeps (keepsNewest). */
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
  sessionChange.clear()
  hostChange.clear()
  keptFrom.clear()
  forgottenUpTo = 0
}
