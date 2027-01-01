/**
 * A long transfer waits out a dropped link instead of failing on it (2026-11-12: the link to a dev
 * host dropped every few minutes while a task move uploaded, once for 9 minutes, and each drop
 * failed the whole move with "Walnut is not connected to <host> right now").
 *
 * Inside withLinkWait, a daemon command of the transfer client (daemon-transfer-client.ts) that
 * finds no link to its host waits for it to come back, up to the wait's bound, then goes on from
 * that step; a relay resumes from the bytes the receiver already holds, and a link lost under a
 * chunk is not counted as a failed chunk. Outside it nothing changes: one dial, then offline.
 * An engine switch's and a move's reads of the session they replace wait too, for its host alone
 * (withReadWait; sessions/host-history-reads.ts).
 * This server's own stop ends every wait at once (server-stopping.ts). The members that run
 * under it are pinned by tests/core/server-stop-interrupt-ratchet.test.ts.
 */
import { AsyncLocalStorage } from 'node:async_hooks'
import { log } from '../../logging/index.js'
import { isServerStopping } from '../server-stopping.js'
import { linkFailureKind } from '../../providers/link-failure.js'
import { awakeStopwatch as awakeStopwatchOn } from '../../lib/awake-deadline.js'

/** How long a task move waits for a dropped link (the longest drop seen was about 9 minutes). */
export const MOVE_LINK_WAIT_MS = 10 * 60_000

/** How long a move's first step on its new host waits: nothing is copied yet, so a host that stays away gives the task back soon. */
export const FIRST_STEP_LINK_WAIT_MS = 2 * 60_000

/**
 * How long a job's reads of the sessions on `host` wait for that host, over the whole job: `usedMs` is what its
 * waits took so far, so a host that stays away costs the job one bound, never one per read. Its reads of any
 * other host (one the task ran on long ago) are a page's: the job does not depend on them. A page's read
 * has none (it answers a kept copy in seconds). 2026-12-30: the first reopen of a task after a deploy failed
 * with "the host does not answer reads now": its reads ran under a page's 4 s while the host's Walnut server
 * was replaced, and it was back 0.6 s after they gave up.
 */
export interface ReadWait { readonly host: string; readonly ms: number; readonly since: number; usedMs: number; ended?: true; waiters: number; running?: { ms(): number } }

/** How long an engine switch in place waits, in all, for the old session's host to answer reads: under what another pick waits for the switch (engine-switch.ts SWITCH_WAIT_MS). */
export const SWITCH_READ_WAIT_MS = 60_000

const store = new AsyncLocalStorage<{ ms: number; reads: ReadWait | null }>()
let pollMs = 2_000
let wallNow: () => number = () => Date.now()

/** Test-only: the wall clock the bounds read (null: Date.now). Drive lib/sleep-ledger.ts with the same one. */
export function __setLinkWaitClockForTesting(now: (() => number) | null): void { wallNow = now ?? (() => Date.now()) }

/**
 * How long a wait has run while the machine was awake: its bound never runs out in a sleep
 * (2026-11-12: the Mac slept 41 minutes, and on wake both moves in flight failed at once, their
 * 10 minute bounds read on Date.now long gone). The one stopwatch is lib/awake-deadline.ts's, read
 * on this module's clock.
 */
export function awakeStopwatch(jumpMs = Infinity, jumpCountMs = 0): { ms(): number } {
  return awakeStopwatchOn(jumpMs, jumpCountMs, () => wallNow())
}

/** A poll of awaitLink later than this (a poll is pollMs, then one dial) was a sleep: it counts as one poll and one dial. */
const POLL_JUMP_MS = 2 * 60_000
/** The longest the transport (daemon-transfer-client.ts) waits for one dial of a link; defined here, where both read it. */
export const DIAL_WAIT_MS = 20_000

/** Test-only: how often a wait looks again (null: the default). */
export function __setLinkWaitPollForTesting(ms: number | null): void { pollMs = ms ?? 2_000 }

export function linkPollMs(): number { return pollMs }

/** Run `fn` with each transfer command in it waiting up to `ms` for a dropped link to come back. */
export function withLinkWait<T>(ms: number, fn: () => Promise<T>): Promise<T> {
  return store.run({ ms, reads: store.getStore()?.reads ?? null }, fn)
}

/**
 * Run `fn` with its reads of the sessions on `host` waiting, up to `ms` in all, while that host is expected back.
 * What it leaves running once it ended (an event's listener) reads as a page does.
 */
export async function withReadWait<T>(ms: number, host: string, fn: () => Promise<T>): Promise<T> {
  const reads: ReadWait = { host, ms, since: wallNow(), usedMs: 0, waiters: 0 }
  try {
    return await store.run({ ms: store.getStore()?.ms ?? 0, reads }, fn)
  } finally {
    reads.ended = true
  }
}

/** The job the calling code runs in, when it has not ended and reads sessions on `host`. */
function jobOn(host: string): ReadWait | null {
  const w = store.getStore()?.reads
  return w && !w.ended && w.host === host ? w : null
}

/** The read wait the calling code runs under for `host`, with some of its bound left, or null (a page's read). */
export function currentReadWait(host: string): ReadWait | null {
  const w = jobOn(host)
  return w && readWaitLeft(w) > 0 ? w : null
}

/** Whether `host` was out while the calling job ran, long enough for one of its reads or steps to wait for it. */
export function hostWasOutInJob(host: string): boolean {
  return (jobOn(host)?.usedMs ?? 0) > 0
}

/** Whether the calling code is a job that needs `host`'s sessions as they are now, its bound used up or not. */
export function jobReadsOf(host: string): boolean {
  return jobOn(host) !== null
}

const readWaitLeft = (w: ReadWait): number => w.ms - w.usedMs - (w.running?.ms() ?? 0)

/**
 * Wait for `ready` under `w`: true once it says so, false when the bound is used up or `over` says there is
 * nothing to wait for. `nap` waits at most the time it is given, less when something changed. Reads that
 * wait at the same time use the bound once.
 */
export async function awaitReads(w: ReadWait, o: { ready: () => boolean; over: () => boolean; nap: (ms: number) => Promise<unknown>; stopping: () => Error }): Promise<boolean> {
  if (w.waiters++ === 0) w.running = awakeStopwatch(POLL_JUMP_MS, pollMs)
  try {
    for (;;) {
      if (isServerStopping()) throw o.stopping()
      if (o.ready()) return true
      const left = readWaitLeft(w)
      if (left <= 0 || o.over()) return false
      await o.nap(Math.min(pollMs, left))
    }
  } finally {
    if (--w.waiters === 0) { w.usedMs += w.running!.ms(); w.running = undefined }
  }
}

/**
 * Run `fn` outside any link wait: a step with its own deadline keeps it inside a long run (a
 * start's placement, a model endpoint probe), offline at once as before.
 */
export function noLinkWait<T>(fn: () => Promise<T>): Promise<T> {
  return store.run({ ms: 0, reads: null }, fn)
}

/** The wait the calling code runs under, or null. */
export function currentLinkWait(): { ms: number } | null {
  const w = store.getStore()
  return w && w.ms > 0 ? w : null
}

/**
 * The host's links once one is back, or none at the bound. `stopping` makes the error thrown
 * when this server begins its own stop meanwhile.
 */
export async function awaitLink<C>(host: string, ms: number, resolve: (host: string) => Promise<C[]>, stopping: () => Error): Promise<C[]> {
  const waited = awakeStopwatch(POLL_JUMP_MS, pollMs + DIAL_WAIT_MS)
  log.session.info('transfer: no link to the host; waiting for it to come back', { host, waitMs: ms })
  while (waited.ms() < ms) {
    if (isServerStopping()) throw stopping()
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(0, ms - waited.ms()))))
    if (isServerStopping()) throw stopping()
    const conns = await resolve(host)
    if (conns.length > 0) {
      log.session.info('transfer: the link to the host is back; the step goes on', { host, waitedMs: waited.ms() })
      return conns
    }
  }
  log.session.warn('transfer: the link to the host did not come back in time', { host, waitedMs: waited.ms() })
  return []
}

/** The link is down, by the error's kind: a tagged link failure, or a bounded host read's "reconnecting" (remote-read-bound.ts). */
export function linkIsDown(err: unknown): boolean {
  return linkFailureKind(err) !== null || (err as { extra?: { code?: unknown } } | null)?.extra?.code === 'host_reconnecting'
}

/**
 * A step that is no command of the transfer client (it dials by itself and may run twice), under the wait the caller
 * runs in, at most `ms`: tried again while the link is down. 2026-12-29: a move's first step, making the task
 * directory on the new host, failed the whole move at once on a link that was coming back. `away` makes the error
 * thrown at the bound. Outside a link wait it runs once.
 */
export async function overDroppedLink<T>(host: string, ms: number, step: () => Promise<T>, errors: { stopping: () => Error; away: () => Error }): Promise<T> {
  const wait = currentLinkWait()
  if (!wait) return step()
  const bound = Math.min(ms, wait.ms)
  const waited = awakeStopwatch(POLL_JUMP_MS, pollMs + DIAL_WAIT_MS)
  for (let first = true; ; first = false) {
    try {
      return await step()
    } catch (err) {
      if (isServerStopping()) throw errors.stopping()
      if (!linkIsDown(err)) throw err
      if (waited.ms() >= bound) {
        log.session.warn('transfer: the link to the host did not come back in time', { host, waitedMs: waited.ms() })
        throw errors.away()
      }
      if (first) log.session.info('transfer: no link to the host; waiting for it to come back', { host, waitMs: bound })
    }
    await new Promise((r) => setTimeout(r, Math.min(pollMs, Math.max(0, bound - waited.ms()))))
  }
}
