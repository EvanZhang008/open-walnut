import { busyOpenWords } from './daemon-busy-words.js'

/**
 * How long a pause waits for the open requests that do not hold it (`passes`): most are reads
 * answered in milliseconds. One still open when the shutdown after the pause begins is answered the
 * drain's refusal (`cutReads`), which every leader sends again to the next Walnut server
 * (daemon-drain-resend.ts); a pause that is resumed cuts nothing.
 */
export const PASSING_GRACE_MS = 3_000

/**
 * The line a server writes in its own log when it is asked to stop, before it drains, with `why`
 * (daemon-standalone.ts sayWhyItStops). 2026-12-20: a host's server was replaced by an update every
 * two hours and its log ended with no reason; the stop was read as an outage.
 */
export const STOP_LINE = 'the Walnut server here stops'

/**
 * Every reason a healthy server stops for: an ask names one of these, or a signal
 * (stopWhyOfSignal), or the reason of the server it runs inside (stopInProcessDaemon). A crash
 * says none: it writes its own FATAL line and exit breadcrumb.
 */
export const STOP_WHY = {
  update: 'an update: the next build takes over (service.update)',
  updateFailed: 'an update whose preparation failed after it began (service.update)',
  handover: 'a handover to the service of this host (service.handover)',
  ownSpec: 'the service restarts itself: its own follower spec changed',
  trial: 'its trial lifetime ended',
  /** The heartbeat's own exits (daemon-standalone.ts endSelf). */
  takenOver: 'another Walnut server took this dir: its pid file names another process',
  parentGone: 'the process that started it is gone (an isolated dir: a test, a sandbox, a demo)',
  leaseEnded: 'no server it works for reached it for its lease (an isolated dir on a remote host)',
  /** stop() of a runtime inside another process, called with no reason. */
  unnamed: 'the process it runs in stopped it, with no reason given',
} as const

/** A signal's reason: whoever sent it is not known here (a service manager, a deploy script, a person). */
export const stopWhyOfSignal = (signal: 'SIGTERM' | 'SIGINT'): string => `the signal ${signal}`

/** How long a signal that came while the server was still starting waits for that start to end, from when its handler ran. */
export const SIGNAL_START_WAIT_MS = 10_000

/**
 * A process's SIGTERM and SIGINT, handled from before its runtime exists (daemon-standalone.ts
 * runDaemonProcess). 2026-12-20: the handlers went on only once start() had returned, and the port
 * is printed inside it: a parent that read the port and signalled at once ended the process by the
 * signal's default action, with no stop line and no cleanup (35 of 40 tries).
 *
 * A signal the runtime cannot take yet (`requestStop` answers false: it is still starting) is
 * kept and asked again when the start has ended (`started()`), so what that start made is stopped
 * the normal way. A start that does not end within `waitMs` ends the process by that signal, as the
 * signal alone would have (`endBySignal`): a service manager reads a death by SIGTERM as a clean stop
 * and an exit code 143 as a failure to restart.
 */
export function stopOnSignals(port: {
  on(signal: 'SIGTERM' | 'SIGINT', handler: () => void): void
  requestStop(why: string): boolean
  endBySignal(signal: 'SIGTERM' | 'SIGINT'): void
  waitMs?: number
}): { started(): void } {
  let kept: string | null = null
  let giveUp: ReturnType<typeof setTimeout> | null = null
  for (const signal of ['SIGTERM', 'SIGINT'] as const) {
    port.on(signal, () => {
      const why = stopWhyOfSignal(signal)
      // The first signal's reason stands, as the first ask's does (sayWhyItStops).
      if (kept || port.requestStop(why)) return
      kept = why
      giveUp = setTimeout(() => port.endBySignal(signal), port.waitMs ?? SIGNAL_START_WAIT_MS)
      giveUp.unref?.()
    })
  }
  return {
    started() {
      if (giveUp) clearTimeout(giveUp)
      giveUp = null
      const why = kept
      kept = null
      if (why) port.requestStop(why)
    },
  }
}

export interface DaemonCommandDrainOptions {
  /**
   * The commands an open request of does not refuse a pause: the leader's own reads, waits and
   * polls, which its caller sends again to the next Walnut server (daemon-repeatable-commands.ts).
   * Anything else open (a command a person or an agent started) refuses it, as before.
   */
  passes?: (cmd: string) => boolean
  /**
   * The commands that stop at their next checkpoint when a pause is asked, and answer what they did:
   * the task-dir sweeps (daemon-repeatable-commands.ts SWEEP_YIELDS). An open one never refuses a
   * pause; the pause tells it to stop (`stopSignal`) and waits for it like drained work, within the
   * asker's own deadline. 2026-12-12: a dev host's update was refused for an hour because four
   * sweep commands, each running 20 minutes, were open there.
   */
  yields?: (cmd: string) => boolean
}

export function createDaemonCommandDrain(options: DaemonCommandDrainOptions = {}) {
  let closed = false
  let paused = false
  const pending = new Set<Promise<unknown>>()
  const admitted = new Set<Promise<unknown>>()
  /** The command each admitted request runs, when its caller named it, and how to answer it cut. */
  const names = new WeakMap<Promise<unknown>, string>()
  const cuts = new WeakMap<Promise<unknown>, (refusal: Error) => void>()
  /** The reads that only wait for news (daemon-repeatable-commands.ts waitsForNews): no grace is owed them. */
  const waiting = new WeakSet<Promise<unknown>>()
  const track = <T>(result: T, set: Set<Promise<unknown>>, cmd?: string, cut?: (refusal: Error) => void, waits?: boolean): T => {
    if (result && typeof (result as unknown as PromiseLike<unknown>).then === 'function') {
      const settled = Promise.resolve(result)
      set.add(settled)
      if (cmd) names.set(settled, cmd)
      if (cut) cuts.set(settled, cut)
      if (waits && cut) waiting.add(settled)
      void settled.then(() => set.delete(settled), () => set.delete(settled))
    }
    return result
  }
  /** Aborted by every pause and by the shutdown: what a yielding command took at its start (`stopSignal`). */
  let stopAsk = new AbortController()
  const askStop = () => { stopAsk.abort(); stopAsk = new AbortController() }
  const refusal = () => new Error('Daemon is shutting down; retry after reconnecting')
  const check = () => {
    if (closed || paused) throw refusal()
  }
  /**
   * `cmd`: the command `work` runs, so a pause can tell the leader's own reads from work. `cut`
   * answers it with the drain's refusal, for a read a pause no longer waits for: it is the same done
   * twice, so its caller sending it again to the next Walnut server is safe. `waits`: it is a read
   * that only waits for news, so a pause does not wait for it at all (the shutdown cuts it).
   */
  const admit = <T>(work: () => T, cmd?: string, cut?: (refusal: Error) => void, waits?: boolean): T => {
    check()
    return track(work(), admitted, cmd, cut, waits)
  }
  const passes = (work: Promise<unknown>): boolean => {
    const cmd = names.get(work)
    return cmd !== undefined && options.passes?.(cmd) === true
  }
  const yields = (work: Promise<unknown>): boolean => {
    const cmd = names.get(work)
    return cmd !== undefined && options.yields?.(cmd) === true
  }
  /** The requests open now (admitted, not drained work), and of them the ones that hold a pause. */
  const open = () => {
    const all = [...admitted].filter((work) => !pending.has(work))
    return { all, holding: all.filter((work) => !passes(work) && !yields(work)) }
  }
  return {
    get closed() { return closed || paused },
    get stopping() { return closed },
    /** The commands of the open requests that hold a pause, by name (unnamed ones as '?'), for the log. */
    holdingCommands(): string[] {
      return open().holding.map((work) => names.get(work) ?? '?').sort()
    },
    /**
     * `except`: accepted work the pause need not wait for (the shutdown after it stops that work).
     * `force` (an overdue update): requests still open (a read, a scan, an MCP call) do not refuse
     * it; the shutdown after it ends them. The commands that change a session are drained either way.
     * An open request whose command `passes` never refuses it: the pause gives it PASSING_GRACE_MS
     * to finish (none for one that only waits for news), then the shutdown ends it and its caller
     * asks the next Walnut server.
     */
    pause(except?: unknown, opts: { force?: boolean } = {}) {
      check()
      const now = open()
      // The refusal counts the requests still open that hold it (busyOpenWords), for the asker's answer.
      if (!opts.force && now.holding.length) throw new Error('The Walnut server here has active operations; retry after they finish' + busyOpenWords([[now.holding.length, 'request']]))
      paused = true
      // A yielding command (a sweep) stops at its next checkpoint and answers what it did; the pause waits for it.
      const yielding = now.all.filter((work) => yields(work))
      askStop()
      const passing = now.all.filter((work) => passes(work) && !waiting.has(work))
      let graceTimer: ReturnType<typeof setTimeout> | undefined
      const grace = passing.length === 0 ? Promise.resolve() : Promise.race([
        Promise.allSettled(passing).then(() => {}),
        new Promise<void>((resolve) => { graceTimer = setTimeout(resolve, PASSING_GRACE_MS) }),
      ]).finally(() => clearTimeout(graceTimer))
      return {
        drained: Promise.all([Promise.allSettled([...pending].filter((work) => work !== except)), Promise.allSettled(yielding), grace]).then(() => {}),
        resume: () => { paused = false },
      }
    },
    admit,
    /**
     * What a yielding command reads at its checkpoints: aborted by the next pause or shutdown. Taken
     * when the command starts, so a pause resumed before it looked still stops it (the asker tries again).
     */
    stopSignal(): AbortSignal { return stopAsk.signal },
    /**
     * The shutdown begins: every read still open whose command `passes` is answered the drain's
     * refusal now, before its socket closes (a caller that saw no refusal yet would read a closed
     * socket as a failure, not as a swap to wait out). Its work runs on; its own answer goes nowhere
     * (the caller's `cut` sees to that). Answers how many it cut.
     */
    cutReads(): number {
      let cut = 0
      for (const work of [...admitted]) {
        if (pending.has(work) || !passes(work)) continue
        const answer = cuts.get(work)
        if (!answer) continue
        cuts.delete(work)
        cut++
        try { answer(refusal()) } catch { /* its socket is gone */ }
      }
      return cut
    },
    run<T>(work: () => T): T {
      check()
      return track(work(), pending)
    },
    /**
     * `outer` finishes what drained work `inner` started (its answer delivered after it): drained
     * too, so a pause waits for it as it waits for `inner`, and never reads it as an open request.
     * A no-op when `inner` is not drained work.
     */
    follow(inner: unknown, outer: unknown): void {
      if (pending.has(inner as Promise<unknown>)) track(outer, pending)
    },
    /** Every command accepted before this call has settled. Admission stays as it is (demo.quiesce fences it). */
    settle(): Promise<void> {
      return Promise.allSettled([...admitted, ...pending]).then(() => {})
    },
    async close(): Promise<void> {
      closed = true
      askStop()
      await Promise.allSettled([...pending])
    },
  }
}
