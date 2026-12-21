/**
 * A test sets its own section switch per case, never for a whole file or describe: this setup sets it again before every case.
 *
 * WALNUT_TEST_SECTION_RERUN=1: every session write section of the run's tests runs its fn twice, the
 * first pass rolled back (session-db.ts _setSectionRerunForTesting), as the session writer will run a
 * section again after a conflict. A run of the session suites with it on finds a section whose second
 * pass gives another result.
 *
 * Two passes are in no regular run (no config, CI job or script sets the variable): only a run that
 * sets WALNUT_TEST_SECTION_RERUN=1 itself. In regular runs this class is guarded by
 * tests/core/session-section-rerun.test.ts, which drives every write section label in src/ with one
 * pass and with two ("every label a section passes in src/ is driven here, or listed in NOT_DRIVEN").
 *
 * The switch is a global (SECTION_RERUN_KEY, read by session-db.ts runsTwiceWhenAsked), set in each
 * file's beforeAll and again before each case, and cleared in its afterAll, so every copy of the store
 * module sees it: a file that resets its modules (vi.resetModules) and imports the store again runs two
 * passes too. A case that sets its own (or none) changes only itself: the next case starts with two
 * passes again. A file that mocks the store whole runs no section. Off when unset: nothing is set.
 *
 * WALNUT_TEST_SECTION_RERUN_SAY=1 as well: each file's afterAll says on stdout how many second passes
 * its sections ran ("[section-rerun] on passes=<n> <file>"), or that the file is in MEASURES_WORK
 * ("measures"). A case that sets its own `between` (session-section-rerun.test.ts) counts its own.
 *
 * Left at one pass: the files in MEASURES_WORK, which count the work a section does (its reads, its
 * calls of a hook, the loop time it takes) or plant a one-time change inside one: two passes do that
 * work twice by design.
 */
import { afterAll, beforeAll, beforeEach, expect } from 'vitest'

export const MEASURES_WORK: Record<string, string> = {
  'tests/core/session-tracker.test.ts': 'counts the survivor checks a retask slice makes (one per pass)',
  'tests/core/session-store-host-batch-cache.test.ts': 'plants one change behind a section\'s back, once: the first pass\'s rollback takes it',
  'tests/core/session-store-prompt-readers.test.ts': 'counts the payload characters a write reads',
  'tests/core/session-store-boot-budget.test.ts': 'times every SQLite call of a leader\'s start against the loop budget',
  'tests/core/session-channel/rows-frame-reads.test.ts': 'counts the row reads of a rows frame',
  'tests/core/session-channel/rows-parts-loop.test.ts': 'times the loop\'s turns while a rows send is applied',
  'tests/core/loop-sqlite-budget.test.ts': 'times every SQLite call on the loop thread against its budget',
}

/** The global the store's sections read (session-db.ts SECTION_RERUN_KEY): every copy of the module sees it. */
export const SECTION_RERUN_KEY = Symbol.for('walnut.test.section-rerun')

if (process.env.WALNUT_TEST_SECTION_RERUN === '1') {
  const file = (): string => expect.getState().testPath ?? '?'
  const on = (): boolean => !Object.keys(MEASURES_WORK).some((f) => file().endsWith(`/${f}`))
  const say = (what: string): void => {
    if (process.env.WALNUT_TEST_SECTION_RERUN_SAY === '1') console.info(`[section-rerun] ${what} ${file()}`)
  }
  // Second passes this file ran (a case that sets its own `between` counts its own).
  let passes = 0
  const counting = { between: () => { passes++ } }
  const set = (): void => { if (on()) (globalThis as Record<symbol, unknown>)[SECTION_RERUN_KEY] = counting }
  beforeAll(() => { passes = 0; set() })
  // Each case starts with two passes: a case before it that set its own switch (or none) set it for itself only.
  beforeEach(set)
  afterAll(() => {
    if (!on()) { say('measures'); return }
    ;(globalThis as Record<symbol, unknown>)[SECTION_RERUN_KEY] = null
    say(`on passes=${passes}`)
  })
}
