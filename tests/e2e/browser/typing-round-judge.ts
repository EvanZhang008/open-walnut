/**
 * What becomes of one round of the typing spec, where the decision needs no browser
 * (tests/e2e/browser/typing-holds-list.spec.ts; the cases are tests/web/typing-round-judge.test.ts).
 */

/** Keys all closer than this are one burst to the page (its quiet gap is 1 s). */
export const ONE_BURST_MS = 800

/**
 * How far the key budget is scaled to a slower machine (cpu-reference.ts longTaskBudget): up to
 * three times what is written, so 150 ms for the 50 ms key budget. A round whose reference draw
 * reads slower than that is not judged on time at all: a budget scaled further passes keys no
 * machine he types on would call quick, and a reference that slow is a machine with no core for
 * the page, whatever its load says (review r3 R3-I3b: the scale had no limit). The dev container
 * draws the reference about 1.5 to 2.1 times slower than a fast core (cpu-reference.ts).
 */
export const MAX_BUDGET_SCALE = 3

/** Whether a round's key times are judged: the machine had a core to spare over the reference draw and the typing, and the reference is within the scale. */
export function timeIsJudged(quiet: boolean, referenceMs: number, fastCoreMs: number): boolean {
  return quiet && referenceMs <= fastCoreMs * MAX_BUDGET_SCALE
}

export type GapCause = 'none' | 'runner' | 'page'

/**
 * Who left a gap of ONE_BURST_MS or more between two keys of a round (`none`: no such gap).
 *
 * The runner sends a key only once the page has handled the one before, then waits its own gap
 * (`keyGapMs`). So a page whose main thread was held makes such a gap as well as a runner that
 * stalled, and the two read differently: the key that waited behind the page has a long time of
 * its own (a key's time counts from its event time), about the gap less the runner's wait, and
 * where the engine reports them the page logged a task that long. A gap the runner left has
 * neither. Review r3 R3-I3a: every such gap was put down to the runner, and the round typed again
 * with what it had read thrown away, so a page that stalled its own typing was never red for it.
 */
export function gapCause(r: { widestGapMs: number; worstKeyMs: number; longestTaskMs: number; keyGapMs: number }): GapCause {
  if (r.widestGapMs < ONE_BURST_MS) return 'none'
  // Less the runner's own wait, and as much again for a wait of it that ran late.
  const held = r.widestGapMs - 2 * r.keyGapMs
  return Math.max(r.worstKeyMs, r.longestTaskMs) >= held ? 'page' : 'runner'
}

/**
 * The longest a key of the round took, for gapCause. From the listener a key's own time (`max`)
 * leaves out its wait behind the page, which is what tells a stall of the page from one of the
 * runner: its upper bound keeps it. `upper`: every key's (event-start.ts anchoredUppers), -1 for one
 * with no frame. With no bound known (Infinity) it is the keys' own time.
 */
export function worstKey(max: number, upper: readonly number[], fromListener: number): { worstKeyMs: number; upperMax?: number } {
  if (fromListener === 0) return { worstKeyMs: max }
  const upperMax = Math.round(Math.max(0, ...upper.filter((t) => t >= 0)))
  return { worstKeyMs: Number.isFinite(upperMax) ? upperMax : max, upperMax }
}

/**
 * Whether a round is judged or typed again, and why.
 *  - No gap, and nothing reached the page's task list that the spec did not send: judged.
 *  - A gap the runner left, or frames the spec did not send: typed again. It was not the round
 *    the spec meant to type, with no fault of the page.
 *  - A gap the page made, on a machine whose times are judged: judged. The key that waited is
 *    over the budget, and the round is red for it.
 *  - A gap the page made, on a machine too busy or too slow for its times to be judged: typed
 *    again. Nothing tells the page's own work from the host taking its core away.
 */
export function roundUse(r: { cause: GapCause; timeJudged: boolean; notMeant: boolean }): { judge: true } | { judge: false; why: string } {
  if (r.notMeant) return { judge: false, why: 'the page\'s task list took what the spec did not send' }
  if (r.cause === 'runner') return { judge: false, why: `the runner left a gap of ${ONE_BURST_MS} ms or more between two keys (no key waited that long, and the page logged no task that long)` }
  if (r.cause === 'page' && !r.timeJudged) return { judge: false, why: `the page held a key across a gap of ${ONE_BURST_MS} ms or more, on a machine whose times are not judged (busy, or slower than the budget scales): the page's own work cannot be told from the host's` }
  return { judge: true }
}
