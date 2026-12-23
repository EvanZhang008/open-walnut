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
 *
 * Strands: work that runs several things at once and awaits them all (the session hooks of one
 * edge, remoteWaitStrands) waits on another machine only while EVERY one of them does (or is
 * done): a hook still running its own code beside another's host call is the work's own time.
 * A strand that started others waits on them, not on its own calls. Work that never splits is one
 * strand, the meter's root, so a tick counts exactly as before.
 *
 * The same stretches are what a bus handler's memory row leaves out of its own growth
 * (observability/bus-handler-memory.ts): a meter given a footprint reader (`mb`) also sums what
 * the process grew inside them (remoteWaitMb). Every call that waits on another machine's
 * Walnut server reports here: DaemonConnection.send and openStream, requestOver (each request
 * over a relayed stream), the host-dialed door's call and the companion listener's call, and a
 * read joined to another's call in flight. Ratchet: tests/core/remote-wait-callers-ratchet.test.ts.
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

/** One strand of a meter's work: its own code, its calls to other machines, the strands it started and awaits. */
export class RemoteWaitStrand {
  remote = 0
  children = 0
  done = false
  constructor(readonly parent: RemoteWaitStrand | null) {}
  /** Running its own code: not done, awaiting no strand of its own and no call to another machine. */
  get busy(): boolean { return !this.done && this.children === 0 && this.remote === 0 }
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
    const cur = store.getStore()
    return store.run({ meter: this.meter, lane: this, strand: cur?.meter === this.meter ? cur.strand : null }, fn)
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
  /** Every host a call went to, answered or not yet (a call still open when the work ends is named too). */
  private readonly asked = new Set<string>()
  private readonly root = new RemoteWaitStrand(null)
  /** Strands running their own code (the root, until it awaits). */
  private busy = 1
  /** The footprint when the current stretch began, and what the process grew in the stretches before (a meter given `mb`). */
  private sinceMb: number | null = null
  private waitedMb = 0

  /**
   * `mb`: the process's footprint in MB (null: unreadable), read only when a stretch truly begins
   * and ends: a call starting or ending inside one never splits it.
   */
  constructor(private readonly now: () => number = Date.now, private readonly mb?: () => number | null) {}

  /** A command to `host` starts; call the returned function once when it settles (or is given up). */
  begin(host: string, strand: RemoteWaitStrand = this.root): (givenUp?: boolean) => void {
    if (this.closed) return () => {}
    const isLocal = host === LOCAL_HOST_KEY
    const t0 = this.now()
    if (!isLocal) this.asked.add(host)
    this.shift(t0, () => {
      if (isLocal) this.local++
      else { this.remote++; this.change(strand, () => { strand.remote++ }) }
    })
    let done = false
    return (givenUp = false) => {
      if (done || this.closed) { done = true; return }
      done = true
      const t1 = this.now()
      this.shift(t1, () => {
        if (isLocal) { this.local--; return }
        this.remote--
        this.change(strand, () => { strand.remote-- })
        const h = this.hosts.get(host) ?? { calls: 0, slowestMs: 0 }
        if (givenUp) h.givenUp = (h.givenUp ?? 0) + 1
        else {
          h.calls++
          h.slowestMs = Math.max(h.slowestMs, t1 - t0)
        }
        this.hosts.set(host, h)
      })
    }
  }

  /** `parent` (the root when null) runs `n` strands and awaits them: it is busy again once they are all done. */
  split(parent: RemoteWaitStrand | null, n: number): RemoteWaitStrand[] {
    const p = parent ?? this.root
    const strands = Array.from({ length: n }, () => new RemoteWaitStrand(p))
    if (this.closed || n === 0) return strands
    this.shift(this.now(), () => {
      this.change(p, () => { p.children += n })
      this.busy += n
    })
    return strands
  }

  /** A strand of split() settled: its later calls keep counting, its own code no longer runs. */
  strandDone(s: RemoteWaitStrand): void {
    if (this.closed || s.done) { s.done = true; return }
    this.shift(this.now(), () => {
      this.change(s, () => { s.done = true })
      const p = s.parent
      if (p) this.change(p, () => { p.children-- })
    })
  }

  /** Remote-only time so far (a stretch still running counts up to now). */
  waitMs(): number {
    return this.waitedMs + (this.since !== null && !this.closed ? this.now() - this.since : 0)
  }

  /**
   * What the process grew inside remote-only stretches so far, in MB, signed: a collection inside
   * one (other work's memory freed) counts against it, so it never inflates the work's own growth
   * outside them. 0 for a meter without `mb`.
   */
  waitMb(): number {
    if (this.since === null || this.closed || this.sinceMb === null || !this.mb) return this.waitedMb
    const mb = this.mb()
    return this.waitedMb + (mb === null ? 0 : mb - this.sinceMb)
  }

  /** The hosts a call went to, its calls still open included. */
  askedHosts(): string[] { return [...this.asked] }

  /** Freeze the meter: later begins and settles change nothing. */
  close(): RemoteWaitFacts {
    if (!this.closed) {
      if (this.since !== null) this.closeStretch(this.now())
      this.closed = true
    }
    return this.facts()
  }

  facts(): RemoteWaitFacts {
    return { remoteWaitMs: this.waitMs(), remoteHosts: Object.fromEntries(this.hosts) }
  }

  /** `fn` changes `s`; the count of busy strands follows. */
  private change(s: RemoteWaitStrand, fn: () => void): void {
    const was = s.busy
    fn()
    if (was !== s.busy) this.busy += s.busy ? 1 : -1
  }

  /** Only waiting on other machines: one at least pending, none to this machine, no strand running its own code. */
  private waiting(): boolean {
    return this.remote > 0 && this.local === 0 && this.busy === 0
  }

  /** Apply `fn`; a stretch begins or ends only when it turns waiting() on or off. */
  private shift(at: number, fn: () => void): void {
    const was = this.since !== null
    fn()
    const is = this.waiting()
    if (!was && is) {
      this.since = at
      this.sinceMb = this.mb?.() ?? null
    } else if (was && !is) this.closeStretch(at)
  }

  private closeStretch(at: number): void {
    this.waitedMs += at - this.since!
    this.since = null
    if (this.mb && this.sinceMb !== null) {
      const mb = this.mb()
      if (mb !== null) this.waitedMb += mb - this.sinceMb
    }
    this.sinceMb = null
  }
}

const store = new AsyncLocalStorage<{ meter: RemoteWaitMeter; lane: RemoteWaitLane | null; strand?: RemoteWaitStrand | null }>()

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

/** Told when a call to another machine (or to this server's own API, ownApiWait) made under it starts and settles, beside whatever meter runs (observability/work-memory.ts). */
export interface RemoteWaitWatcher { run<T>(fn: () => T): T; waitBegan(): void; waitEnded(): void }
const watchers = new AsyncLocalStorage<RemoteWaitWatcher>()

/** Run `fn` (its own code and every await under it) with `watcher` told of its waits. */
export function runUnderRemoteWaitWatcher<T>(watcher: RemoteWaitWatcher, fn: () => T): T { return watchers.run(watcher, fn) }
export function currentRemoteWaitWatcher(): RemoteWaitWatcher | undefined { return watchers.getStore() }

/** Run one command to `host`, counted in the current meter (as this machine's or another's). */
export async function meterRemoteWait<T>(host: string, run: () => Promise<T>): Promise<T> {
  const counted = () => countRemoteWait(host, run)
  return host === LOCAL_HOST_KEY ? counted() : watchedWait(counted)
}

/**
 * Run one call to this server's own API (an op an agent called, ops/executor.ts): the route it runs is
 * work of its own with its own label, so the asker takes no share of what grows meanwhile. Counted in
 * no meter: a slow answer of this server stays the asker's own time.
 */
export function ownApiWait<T>(run: () => Promise<T>): Promise<T> { return watchedWait(run) }

/** `run`, its first stretch as the watched work's own code (a frame or a body put together), the rest as its wait. */
async function watchedWait<T>(run: () => Promise<T>): Promise<T> {
  const watcher = watchers.getStore()
  if (!watcher) return run()
  const answer = watcher.run(run)
  watcher.waitBegan()
  try { return await answer } finally { watcher.waitEnded() }
}

/** Run `fn`, code of the watched work itself inside a call to another machine (the frame it sends once its link is up). */
export function ownPartOfRemoteCall<T>(fn: () => T): T {
  const watcher = watchers.getStore()
  return watcher ? watcher.run(fn) : fn()
}

async function countRemoteWait<T>(host: string, run: () => Promise<T>): Promise<T> {
  const cur = store.getStore()
  if (!cur || cur.lane?.isGivenUp) return run()
  const end = cur.meter.begin(host, cur.strand ?? undefined)
  const tracked = cur.lane ? cur.lane.track(end) : end
  try {
    return await run()
  } finally {
    tracked()
  }
}

/**
 * Run `fn` (its own code and every await under it) under `meter`, which the caller closes: a bus
 * handler's measurement (observability/bus-handler-memory.ts). Unlike withRemoteWaitMeter it
 * returns what `fn` returns as it is (a sync handler stays sync).
 */
export function runUnderRemoteWaitMeter<T>(meter: RemoteWaitMeter, fn: () => T): T {
  return store.run({ meter, lane: null, strand: null }, fn)
}

/**
 * Run `fn` outside any meter: a handler of an event emitted inside some work (a tick's reap, a
 * handler's own emit) is no part of that work, which never awaits it, so neither its calls nor its
 * strands may land in that work's meter. (bus-handler-memory.ts runMeasured, for an unmeasured handler.)
 */
export function outsideRemoteWait<T>(fn: () => T): T {
  const unwatched = watchers.getStore() ? () => watchers.exit(fn) : fn
  return store.getStore() ? store.exit(unwatched) : unwatched()
}

/**
 * Start each of `fns` as a strand of the current work, which awaits them all: the work waits on
 * another machine only while every one of them does. Their promises, in order; outside a meter,
 * just their calls.
 */
export function remoteWaitStrands<T>(fns: ReadonlyArray<() => Promise<T>>): Promise<T>[] {
  const start = (fn: () => Promise<T>): Promise<T> => { try { return fn() } catch (err) { return Promise.reject(err) } }
  const cur = store.getStore()
  if (!cur) return fns.map(start)
  const strands = cur.meter.split(cur.strand ?? null, fns.length)
  return fns.map((fn, i) => store.run({ ...cur, strand: strands[i] }, () => start(fn)).finally(() => cur.meter.strandDone(strands[i])))
}

/** The host a stream reaches (DaemonConnection.openStream names it), for the meter of a request over it. */
const streamHosts = new WeakMap<object, string>()
export function nameStreamHost<S extends object>(stream: S, host: string): S { streamHosts.set(stream, host); return stream }
/** Another machine's server, named when its opener did ('a host' otherwise: never this machine's daemon). */
export function streamHostOf(stream: object): string { return streamHosts.get(stream) ?? 'a host' }
