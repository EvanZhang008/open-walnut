/**
 * A request to a daemon that is shutting down for a swap waits for the next daemon and is sent
 * again, so a person never sees the swap (2026-11-10: a 6.6 MB attachment failed at 0% with
 * "internal daemon error handling upload.part: Daemon is shutting down; retry after
 * reconnecting" and a Retry button, in the second the Mac's daemon was being replaced, and
 * triggers.configure, host.slice, fs.read and replica.sync were refused in the same second).
 *
 * Two cases, told apart by what the daemon could have done:
 *  - Refused (`isDaemonDrainRefusal`): the daemon's command drain refuses before it runs a byte of
 *    the command (daemon-command-drain.ts `admit`), so sending it again is safe for every command
 *    but the few that are about the old daemon itself (DRAIN_RESEND_EXEMPT). One more says those
 *    words after it began: a read still open when the daemon shuts down (`cutReads`), which is one
 *    of the same done twice (REPEATABLE_READS), so sending it again is safe too.
 *  - Lost (the link closed while the reply was on its way): the command may have run, so only one
 *    that is the same done twice is sent again (RESEND_AFTER_LOST). A command that changes a
 *    session is drained before the old daemon stops, so its reply is not lost. With no swap known
 *    of, a lost read fails at once, for its caller has another way (this server's copy); one that
 *    has none (RESEND_AFTER_ANY_LOSS) waits for its link whatever cut it.
 *
 * Both stay inside the caller's own timeout (capped at DRAIN_RESEND_MAX_MS), counted from the first
 * try, then answer what the last try got: a caller that gives up at 20 s still hears at 20 s.
 * DaemonConnection.send and the cloud bridge's bridgeRequest use it; the guard
 * (tests/providers/daemon-drain-resend-guard.test.ts) lists every command the daemon handles.
 */

import { REPEATABLE_COMMANDS } from './daemon-repeatable-commands.js'

/** The most a request waits for the next daemon, whatever its own timeout. An overdue swap restarts the old daemon within about a minute. */
export const DRAIN_RESEND_MAX_MS = 3 * 60_000

/** A request with no link re-checks the swap this often, so a swap that ended (or failed) ends its wait. */
export const DRAIN_WAIT_SLICE_MS = 5_000

/** The least time between two tries: a link that reads up while its socket is still closing never spins the loop. */
const MIN_GAP_MS = 50

/** How often a refused request is tried again on the same link while the daemon there still drains. */
export const DRAIN_RETRY_EVERY_MS = 1_000

/** After the last refusal a swap counts as under way this long: a draining daemon closes its socket within its 45 s shutdown cap. */
export const DRAIN_SWAP_WINDOW_MS = 60_000

// The drain's own words (daemon-command-drain.ts), case and all, as a host says them today and as
// a later version may: the gateway's lowercase line is another path's.
const DRAIN_WORDS = /Daemon is shutting down; retry after reconnecting|The Walnut server here is shutting down; retry after reconnecting/

/** The daemon refused the command because it is shutting down (it ran nothing of it). */
export function isDaemonDrainRefusal(reply: unknown): boolean {
  if (!reply || typeof reply !== 'object') return false
  const r = reply as { ok?: unknown; error?: unknown; errorKind?: unknown }
  if (r.ok === true) return false
  return r.errorKind === 'daemon_draining' || (typeof r.error === 'string' && DRAIN_WORDS.test(r.error))
}

/** Commands answered as they are when the daemon drains, each with why. */
export const DRAIN_RESEND_EXEMPT: Readonly<Record<string, string>> = {
  ping: 'a liveness probe: the answer of the Walnut server there now is the point, and the next one asks the next Walnut server',
  hello: 'the handshake of this link; a new link says hello to the new Walnut server itself',
  'follower.hello': 'the handshake of a follower link; the new link makes its own',
  'service.handover': 'the swap itself asks the old Walnut server to hand over; its refusal is the answer the swap acts on',
  'service.update': 'the swap itself asks the old Walnut server; its refusal is the answer the swap acts on',
}

/**
 * Commands the same done twice (a read, a whole setting pushed again), sent again when the link
 * closed under them during a swap: one table with the host's update pause, which does not wait for
 * them (daemon-repeatable-commands.ts).
 */
export const RESEND_AFTER_LOST = REPEATABLE_COMMANDS

/**
 * Reads only the host can answer, each with why: sent again once the link is back, whatever closed it, where it
 * redials by itself (SwapLink.redials). Every other one fails at once outside a swap, so that its caller goes on
 * with what it has. 2026-12-27: a host's server stopped its own walnut-net first, so its link closed 7 ms after
 * the stop began, before any refusal could say a swap was on, and each open wait on a run there was answered 503.
 */
export const RESEND_AFTER_ANY_LOSS: Readonly<Record<string, string>> = {
  'exec.read': "a run's output and end are on its host alone, and the caller is there to wait for them",
}

/**
 * Commands that start work under an id the host keeps on disk, each with the capability of a host that
 * does: sent again when the link closed under them in a swap, for the next Walnut server there answers
 * the same id with the run its predecessor started (`job_exists`), never a second one. An older host
 * forgets its runs when it restarts, so there the loss stands.
 * 2026-12-27 14:46:08Z: a host_exec refused twice by a dev host's old Walnut server went a third time
 * as that server closed its sockets, and was answered 503 at once, 1.2 s into a 15 s wait.
 */
export const RESEND_LOST_BY_ID: Readonly<Record<string, string>> = {
  'exec.run': 'host-exec-detach-v1',
}

/**
 * The error (or the last refusal) of a request no Walnut server took: each try was refused by a draining one or found no link,
 * and none was lost on its way. Nothing of it ran (host-exec.ts ask reads it).
 */
const untaken = new WeakSet<object>()
export function markNeverTaken<E extends object>(err: E): E { untaken.add(err); return err }
export function neverTaken(err: unknown): boolean { return !!err && typeof err === 'object' && untaken.has(err) }

/** Whether `cmd` is sent again after `failure` (refused by a draining daemon, or its reply lost in a swap). */
export function resendsAfter(cmd: string, failure: 'refused' | 'lost'): boolean {
  if (Object.hasOwn(DRAIN_RESEND_EXEMPT, cmd)) return false
  return failure === 'refused' || Object.hasOwn(RESEND_AFTER_LOST, cmd)
}

/** One link to one host's daemon, as the resend loop needs it. */
export interface SwapLink<R> {
  /**
   * Send the command once on the link as it is now, waiting at most `timeoutMs` for its answer.
   * `spentMs`: the time since the first try; a later try sends `paramsAfter(cmd, params, spentMs)`.
   */
  once(timeoutMs: number, spentMs: number): Promise<R>
  /** What a thrown failure says of the link: none (`no-link`), closed under the command (`lost`), or anything else (null). */
  failure(err: unknown): 'no-link' | 'lost' | null
  /** The server the last try went to has this capability (a link that cannot tell leaves it out). */
  had?(capability: string): boolean
  /** A swap of this host's daemon is under way: a refusal seen in the window, or a swap its daemon or this server announced. */
  swapUnderway(): boolean
  /** A drain refusal came back. */
  noteRefusal(): void
  /** Resolves once a link of this host is up (`fresh`: comes up anew), or after `ms`. */
  waitLink(ms: number, fresh?: boolean): Promise<void>
  /**
   * The link that closed under the last try is up again or on its way back by itself: a command of
   * RESEND_AFTER_ANY_LOSS waits for it, no swap needed. A link left out, or one nobody redials, waits only in a swap.
   */
  redials?(): boolean
  /** The request starts to wait out a swap (once per request), for the log. */
  onWait?(why: 'refused' | 'no-link' | 'lost'): void
}

const pause = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms))

/**
 * Each command's fields that say how long the daemon may hold it, in ms from when it arrives
 * (host-exec-core.ts read, host-mcp-core.ts tools, call and result). A command not here holds
 * nothing a resend must shorten.
 */
export const HELD_FOR_FIELDS: Readonly<Record<string, readonly string[]>> = {
  'exec.read': ['wait', 'by'],
  'mcp.tools': ['wait'],
  'mcp.call': ['wait'],
  'mcp.result': ['wait'],
}

/**
 * A command sent again `spentMs` after its first try: what it may hold, less what the wait for the
 * next daemon took. The caller's own timeout runs from the first try, so a resend that asked the
 * daemon for its whole hold again waited there for nobody once the caller gave up: 2026-12-19
 * 04:29Z, three waits on one clouddev job were resent through a swap with their whole minute, the
 * server's reads of them ended before they did, and the same callers' next reads were refused
 * busy (that job's 4 waits held) until 04:30:26 (alarm host.busy{cap=host-side}).
 */
export function paramsAfter<P extends Record<string, unknown>>(cmd: string, params: P, spentMs: number): P {
  // Every caller of resendThroughSwap sends its tries through this: tests/providers/daemon-drain-resend-guard.test.ts.
  const fields = Object.hasOwn(HELD_FOR_FIELDS, cmd) ? HELD_FOR_FIELDS[cmd]! : []
  if (!(spentMs > 0) || fields.length === 0) return params
  let out: P | null = null
  for (const f of fields) {
    const v = params[f]
    if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) continue
    out ??= { ...params }
    ;(out as Record<string, unknown>)[f] = Math.max(1, Math.round(v - spentMs))
  }
  return out ?? params
}

/**
 * Send `cmd` through a daemon swap: a refusal is sent again on the next daemon (or on this one
 * once it stops draining), and so is a command whose link was gone or closed under it while
 * the swap runs, when `resendsAfter` allows it. One of RESEND_AFTER_ANY_LOSS is sent again after
 * any loss, once its link is back. All of it inside `timeoutMs` (capped at `maxMs`)
 * from the first try; each later try waits only for what is left of it.
 */
export async function resendThroughSwap<R>(cmd: string, link: SwapLink<R>, timeoutMs: number, maxMs = DRAIN_RESEND_MAX_MS): Promise<R> {
  if (Object.hasOwn(DRAIN_RESEND_EXEMPT, cmd)) return link.once(timeoutMs, 0)
  const t0 = Date.now()
  const deadline = t0 + Math.min(maxMs, timeoutMs)
  let told = false
  let mayHaveArrived = false
  // Lost once, and only the host can answer it: it waits for its link whatever cut it.
  let repeats = false
  const wait = async (why: 'refused' | 'no-link' | 'lost', ms: number, fresh: boolean) => {
    if (!told) { told = true; link.onWait?.(why) }
    const at = Date.now()
    await link.waitLink(ms, fresh)
    const spent = Date.now() - at
    if (spent < MIN_GAP_MS) await pause(MIN_GAP_MS - spent)
  }
  for (let attempt = 0; ; attempt++) {
    const budget = attempt === 0 ? timeoutMs : Math.max(1, deadline - Date.now())
    let result: R
    try {
      result = await link.once(budget, attempt === 0 ? 0 : Date.now() - t0)
    } catch (err) {
      const left = deadline - Date.now()
      const kind = link.failure(err)
      if (kind === 'lost' && Object.hasOwn(RESEND_AFTER_ANY_LOSS, cmd)) repeats = true
      const again = left > MIN_GAP_MS && (link.swapUnderway() || (repeats && link.redials?.() === true))
        && (kind === 'no-link' || (kind === 'lost' && (resendsAfter(cmd, 'lost') || (Object.hasOwn(RESEND_LOST_BY_ID, cmd) && link.had?.(RESEND_LOST_BY_ID[cmd]!) === true))))
      if (kind !== 'no-link') mayHaveArrived = true
      if (!again) {
        if (!mayHaveArrived && err && typeof err === 'object') untaken.add(err)
        throw err
      }
      // In slices: a swap that ended or failed meanwhile ends the wait at the next look.
      await wait(kind === 'lost' ? 'lost' : 'no-link', Math.min(left, DRAIN_WAIT_SLICE_MS), false)
      continue
    }
    const left = deadline - Date.now()
    if (!isDaemonDrainRefusal(result)) return result
    if (left <= MIN_GAP_MS) {
      if (!mayHaveArrived) untaken.add(result as object)
      return result
    }
    link.noteRefusal()
    await wait('refused', Math.min(DRAIN_RETRY_EVERY_MS, left), true)
  }
}

const linkWaiters = new Map<string, Set<() => void>>()
/** Until when each link's announced swap counts. */
const swapsExpected = new Map<string, number>()

/**
 * The daemon behind link `key` is about to be replaced (a restart for its update; it said so
 * itself with SWAP_AHEAD_EVENT, daemon-repeatable-commands.ts, or this server started it): a gap in its
 * link within `forMs` is the swap. Ends when a link of `key` comes up, or with `clearDaemonSwap`.
 */
export function expectDaemonSwap(key: string, forMs = DRAIN_SWAP_WINDOW_MS): void { swapsExpected.set(key, Date.now() + forMs) }

/** The announced swap did not happen (refused, or it failed): a gap is no swap again. */
export function clearDaemonSwap(key: string): void { swapsExpected.delete(key) }

/** A swap of `key`'s daemon was announced, is still within its time, and no link came up since. */
export function daemonSwapExpected(key: string): boolean {
  const until = swapsExpected.get(key)
  return until !== undefined && Date.now() < until
}

/** Resolves when `wakeHostLink(key)` runs or after `ms`, whichever is first; at once when `up()` already holds. */
export function waitHostLink(key: string, ms: number, up: () => boolean): Promise<void> {
  if (up()) return Promise.resolve()
  return new Promise<void>((resolve) => {
    let waiters = linkWaiters.get(key)
    if (!waiters) { waiters = new Set(); linkWaiters.set(key, waiters) }
    const holder = waiters
    const done = () => {
      clearTimeout(timer)
      holder.delete(done)
      if (holder.size === 0 && linkWaiters.get(key) === holder) linkWaiters.delete(key)
      resolve()
    }
    const timer = setTimeout(done, Math.max(0, ms))
    timer.unref?.()
    holder.add(done)
  })
}

/** A link of `key` came up: every request waiting on it tries again. */
export function wakeHostLink(key: string): void {
  swapsExpected.delete(key)
  const waiters = linkWaiters.get(key)
  if (!waiters) return
  for (const done of [...waiters]) done()
}
