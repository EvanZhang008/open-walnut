/**
 * How long a piece of periodic work waited on ANOTHER machine's Walnut server, and on
 * nothing of its own.
 *
 * A health tick's wall time is mostly awaited daemon round trips. When a remote host is
 * loaded (clouddev at load 2 per core on 2026-12-10), its answers take seconds, and the
 * tick's slow line warned about the host as if the tick itself were slow: 31 warns an
 * hour, each one its snapshot pull waiting on that host's getState answers while the loop
 * was free. A slow host is already reported by its own probe-timeout and stall lines.
 *
 * A meter runs around a tick (AsyncLocalStorage), and DaemonConnection.send reports each
 * command into the meter of the work that sent it. The meter keeps the time at least one
 * command to another machine was pending while none to this machine's own daemon was:
 * a wait on this machine's daemon is the tick's own cost, even beside a remote one.
 * Overlapping remote calls count once (a union, never a sum).
 *
 * A call the work gave up on (a probe past its ceiling, a phase past its deadline) stops
 * counting when it is given up (RemoteWaitLane.giveUp): the tick no longer waits for it,
 * so what the tick does next is its own time.
 *
 * Known limit: the tick's own awaits that are not daemon commands (a file read, a file lock)
 * made while a remote call is pending count as remote wait, and they cost no loop CPU, so the
 * CPU floor of slowTickVerdict does not catch them either. Such a tick logs at info with its
 * remoteWaitMs and phases, so it stays findable; the event-loop monitor still catches a loop
 * that is held.
 */

import { AsyncLocalStorage } from 'node:async_hooks'
import { LOCAL_HOST_KEY } from './host-model-catalog.js'

export interface RemoteWaitHost {
  /** Calls that answered (or failed) while the work still waited. */
  calls: number
  slowestMs: number
  /** Calls the work gave up on before they answered. */
  givenUp?: number
}

export interface RemoteWaitFacts {
  /** Time a command to another machine was pending and none to this machine was. */
  remoteWaitMs: number
  /** Per host, its answered calls, slowest answer and calls given up (only hosts that were asked). */
  remoteHosts: Record<string, RemoteWaitHost>
}

/** Calls started inside one lane; giving it up stops counting all of them. */
export class RemoteWaitLane {
  private readonly ends = new Set<(givenUp?: boolean) => void>()
  private readonly children = new Set<RemoteWaitLane>()
  private givenUp = false

  /** A lane opened inside another is given up with it (a probe inside a phase that overran). */
  constructor(readonly meter: RemoteWaitMeter, parent: RemoteWaitLane | null = null) {
    if (parent) {
      if (parent.givenUp) this.givenUp = true
      else parent.children.add(this)
    }
  }

  /** Run `fn` with its commands in this lane. */
  run<T>(fn: () => T): T {
    return store.run({ meter: this.meter, lane: this }, fn)
  }

  /** The work stopped waiting: its calls still pending stop counting, later ones never start. */
  giveUp(): void {
    if (this.givenUp) return
    this.givenUp = true
    for (const end of [...this.ends]) end(true)
    this.ends.clear()
    for (const child of [...this.children]) child.giveUp()
    this.children.clear()
  }

  get isGivenUp(): boolean { return this.givenUp }

  /** @internal */
  track(end: (givenUp?: boolean) => void): () => void {
    this.ends.add(end)
    return () => { this.ends.delete(end); end() }
  }
}

export class RemoteWaitMeter {
  private remote = 0
  private local = 0
  /** When the current remote-only stretch began, or null when none runs. */
  private since: number | null = null
  private waitedMs = 0
  private closed = false
  private readonly hosts = new Map<string, RemoteWaitHost>()

  constructor(private readonly now: () => number = Date.now) {}

  /** A command to `host` starts; call the returned function once when it settles (or is given up). */
  begin(host: string): (givenUp?: boolean) => void {
    if (this.closed) return () => {}
    const isLocal = host === LOCAL_HOST_KEY
    const t0 = this.now()
    this.settle(t0)
    if (isLocal) this.local++
    else this.remote++
    this.reopen(t0)
    let done = false
    return (givenUp = false) => {
      if (done || this.closed) { done = true; return }
      done = true
      const t1 = this.now()
      this.settle(t1)
      if (isLocal) this.local--
      else {
        this.remote--
        const h = this.hosts.get(host) ?? { calls: 0, slowestMs: 0 }
        if (givenUp) h.givenUp = (h.givenUp ?? 0) + 1
        else {
          h.calls++
          h.slowestMs = Math.max(h.slowestMs, t1 - t0)
        }
        this.hosts.set(host, h)
      }
      this.reopen(t1)
    }
  }

  /** Remote-only time so far (a stretch still running counts up to now). */
  waitMs(): number {
    return this.waitedMs + (this.since !== null && !this.closed ? this.now() - this.since : 0)
  }

  /** Freeze the meter: later begins and settles change nothing. */
  close(): RemoteWaitFacts {
    if (!this.closed) {
      this.settle(this.now())
      this.closed = true
    }
    return this.facts()
  }

  facts(): RemoteWaitFacts {
    return { remoteWaitMs: this.waitMs(), remoteHosts: Object.fromEntries(this.hosts) }
  }

  private settle(at: number): void {
    if (this.since !== null) { this.waitedMs += at - this.since; this.since = null }
  }

  private reopen(at: number): void {
    if (this.remote > 0 && this.local === 0) this.since = at
  }
}

const store = new AsyncLocalStorage<{ meter: RemoteWaitMeter; lane: RemoteWaitLane | null }>()

/** Run `fn` under `meter` (a new one by default); the meter is closed when `fn` settles. */
export async function withRemoteWaitMeter<T>(fn: (meter: RemoteWaitMeter) => Promise<T>, meter = new RemoteWaitMeter()): Promise<T> {
  try {
    return await store.run({ meter, lane: null }, () => fn(meter))
  } finally {
    meter.close()
  }
}

/** The meter of the work running now, if any. */
export function currentRemoteWaitMeter(): RemoteWaitMeter | undefined {
  return store.getStore()?.meter
}

/** A lane of the current meter for work the caller may give up on; none outside a meter. */
export function openRemoteWaitLane(): RemoteWaitLane | null {
  const cur = store.getStore()
  return cur ? new RemoteWaitLane(cur.meter, cur.lane) : null
}

/** Run one command to `host`, counted in the current meter (as this machine's or another's). */
export async function meterRemoteWait<T>(host: string, run: () => Promise<T>): Promise<T> {
  const cur = store.getStore()
  if (!cur || cur.lane?.isGivenUp) return run()
  const end = cur.meter.begin(host)
  const tracked = cur.lane ? cur.lane.track(end) : end
  try {
    return await run()
  } finally {
    tracked()
  }
}
