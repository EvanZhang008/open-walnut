/**
 * Collapse a burst of "something changed, reload" signals into ONE reload.
 *
 * A plugin update arrives as several signals within a second: one WS `plugin:runtime-changed`
 * per plugin the server reloaded, the client's own plugins-changed event after the POST, and
 * the caller's direct reload. Each used to fetch the same three lists again (11 GETs for one
 * Update, N2-10). Requests made while the timer is pending share one run; a request made while
 * a run is in flight schedules exactly one more run after it, so a change that lands mid-fetch
 * is still read, but never more than once.
 */
import { isPageHidden, onPageVisible } from './page-visibility'

export interface CoalescedRefresh {
  /** Ask for a reload; resolves when a reload that started after this call has finished. */
  request(): Promise<void>
  /** Drop a pending timer, and a wait for a hold's release (unmount). An in-flight run finishes on its own. */
  cancel(): void
}

/**
 * Coalescers of one group wait while a change the page itself makes is in flight (holdRefreshes).
 * The server announces such a change on the socket while it runs, and the page reloads again
 * when the change's own answer comes; spread over more than one window (a loaded server), those
 * signals cost a reload each. Held, they are kept and run once after the answer.
 */
const groups = new Map<string, { holds: number; wakes: Set<() => void> }>()
const groupOf = (name: string) => {
  let g = groups.get(name)
  if (!g) { g = { holds: 0, wakes: new Set() }; groups.set(name, g) }
  return g
}

/** The longest a hold stands: a change whose answer never comes does not stop the lists' reloads. */
export const REFRESH_HOLD_MAX_MS = 30_000

/**
 * Hold every coalescer of `group` until the returned release is called (or REFRESH_HOLD_MAX_MS
 * passes): requests meanwhile are kept, and run one reload `delayMs` after the release, so a
 * signal that trails the change's answer joins it.
 */
export function holdRefreshes(group: string): () => void {
  const g = groupOf(group)
  g.holds++
  let released = false
  const release = () => {
    if (released) return
    released = true
    clearTimeout(cap)
    g.holds--
    if (g.holds > 0) return
    const wakes = [...g.wakes]
    g.wakes.clear()
    for (const wake of wakes) wake()
  }
  const cap = setTimeout(release, REFRESH_HOLD_MAX_MS)
  return release
}

export function coalesceRefresh(run: () => Promise<void>, delayMs = 250, opts: { group?: string; shownOnly?: boolean | (() => boolean) } = {}): CoalescedRefresh {
  let timer: ReturnType<typeof setTimeout> | null = null
  let inFlight: Promise<void> | null = null
  let pending: { promise: Promise<void>; resolve: () => void } | null = null
  /** `shownOnly` (or a function asked each time, true for now): the wait for the page to show again.
   *  A hidden page reads nothing for its readers, so a request made while hidden resolves only after
   *  the page shows and the run ends. */
  let shownWait: (() => void) | null = null

  /** Held: the release wakes this coalescer (wake), which then runs what was asked. */
  const held = () => {
    if (opts.shownOnly && isPageHidden() && (opts.shownOnly === true || opts.shownOnly())) {
      shownWait ??= onPageVisible(() => { shownWait?.(); shownWait = null; wake() })
      return true
    }
    if (!opts.group || (groups.get(opts.group)?.holds ?? 0) === 0) return false
    groupOf(opts.group).wakes.add(wake)
    return true
  }
  const wake = () => {
    if (pending && timer === null && !inFlight) timer = setTimeout(fire, delayMs)
  }

  const settle = () => {
    const waiters = pending
    pending = null
    inFlight = run().catch(() => undefined).finally(() => {
      inFlight = null
      waiters?.resolve()
      // A request that arrived during the run wants a read that started AFTER its change.
      if (pending && timer === null && !held()) timer = setTimeout(fire, 0)
    })
  }

  const fire = () => {
    timer = null
    if (inFlight) return // `finally` above re-arms once the run ends
    if (held()) return // the release wakes it
    settle()
  }

  return {
    request() {
      if (!pending) {
        let resolve: () => void = () => undefined
        const promise = new Promise<void>((r) => { resolve = r })
        pending = { promise, resolve }
      }
      if (timer === null && !inFlight && !held()) timer = setTimeout(fire, delayMs)
      return pending.promise
    },
    cancel() {
      if (timer !== null) clearTimeout(timer)
      timer = null
      // Nor does a hold's release run it for an unmounted page.
      if (opts.group) groups.get(opts.group)?.wakes.delete(wake)
      shownWait?.()
      shownWait = null
    },
  }
}
