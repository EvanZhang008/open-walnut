import { busyOpenWords } from './daemon-busy-words.js'

export function createDaemonCommandDrain() {
  let closed = false
  let paused = false
  const pending = new Set<Promise<unknown>>()
  const admitted = new Set<Promise<unknown>>()
  const track = <T>(result: T, set: Set<Promise<unknown>>): T => {
    if (result && typeof (result as unknown as PromiseLike<unknown>).then === 'function') {
      const settled = Promise.resolve(result)
      set.add(settled)
      void settled.then(() => set.delete(settled), () => set.delete(settled))
    }
    return result
  }
  const check = () => {
    if (closed || paused) throw new Error('Daemon is shutting down; retry after reconnecting')
  }
  const admit = <T>(work: () => T): T => {
    check()
    return track(work(), admitted)
  }
  return {
    get closed() { return closed || paused },
    get stopping() { return closed },
    /**
     * `except`: accepted work the pause need not wait for (the shutdown after it stops that work).
     * `force` (an overdue update): requests still open (a read, a scan, an MCP call) do not refuse
     * it; the shutdown after it ends them. The commands that change a session are drained either way.
     */
    pause(except?: unknown, opts: { force?: boolean } = {}) {
      check()
      // The refusal counts the requests still open (busyOpenWords), for the asker's answer.
      if (!opts.force && [...admitted].some((work) => !pending.has(work))) throw new Error('The Walnut server here has active operations; retry after they finish' + busyOpenWords([[[...admitted].filter((work) => !pending.has(work)).length, 'request']]))
      paused = true
      return {
        drained: Promise.allSettled([...pending].filter((work) => work !== except)).then(() => {}),
        resume: () => { paused = false },
      }
    },
    admit,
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
      await Promise.allSettled([...pending])
    },
  }
}
