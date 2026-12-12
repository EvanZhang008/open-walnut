/**
 * Work nobody awaits, kept in a set until it ends, so a wait (a handover, a shutdown, a test) can
 * wait for it instead of a clock.
 *
 * The one way to do it: `set.add(p); void p.finally(() => set.delete(p))` makes a second promise
 * that rejects when `p` does, and nobody handles that one, so every failure became an unhandled
 * rejection; `p.then(() => set.delete(p))` left a failed `p` in the set for good, and a wait on
 * the set never ended. Guard: tests/utils/in-flight.test.ts.
 */

/** Keep `work` in `set` until it settles, either way, and give it back (its outcome is the caller's). */
export function trackInFlight<P extends Promise<unknown>>(set: Set<P>, work: P): P {
  set.add(work)
  const done = (): void => { set.delete(work) }
  void work.then(done, done)
  return work
}

/** Every work in `set` has settled, including work added while this waited. */
export async function inFlightSettled(set: ReadonlySet<Promise<unknown>>): Promise<void> {
  while (set.size > 0) await Promise.allSettled([...set])
}
