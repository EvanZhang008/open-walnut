/**
 * Host reads in flight (sessions/host-history-reads.ts viaHost): concurrent reads of the same reader
 * and arguments share one call to the host, and a page's read that joins one already running longer
 * than a whole request ceiling answers "still loading" sooner (joinRead).
 */
import { countForPage, currentReadAsk } from '../hosts/read-progress.js'
import { slowJoinWaitMs } from '../hosts/polled-read-wait.js'

const inflight = new Map<string, Promise<unknown>>()
/** When each host read in flight began, by its promise (joinRead). */
const inflightAt = new Map<Promise<unknown>, number>()

/**
 * The read of `key`: joins the one in flight, else starts it with `start`; `finish` turns its result
 * into the caller's answer, and the read stays joinable until the starter's `finish` ends.
 */
export async function sharedHostRead<T>(key: string, host: string, start: () => Promise<unknown>, finish: (got: unknown) => Promise<T>): Promise<T> {
  const shared = inflight.get(key)
  if (shared) {
    // A page that waits on another's read asked no host itself: its wait is counted apart (PageTally).
    const joinedAt = Date.now()
    try {
      return finish(await joinRead(shared, host))
    } finally {
      countForPage((t) => { t.joins++; t.joinMs += Date.now() - joinedAt })
    }
  }
  const run = start()
  inflight.set(key, run)
  inflightAt.set(run, Date.now())
  try {
    return await finish(await run)
  } finally {
    inflightAt.delete(run)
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

/** Tests: the host reads under way started `ms` earlier than they did. */
export function _ageHostReadsForTesting(ms: number): void {
  for (const [run, at] of inflightAt) inflightAt.set(run, at - ms)
}

/** Tests: no read is in flight. */
export function _forgetHostReadsInFlightForTesting(): void {
  inflight.clear()
  inflightAt.clear()
}
