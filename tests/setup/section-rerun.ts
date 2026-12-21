/**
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
 * WALNUT_TEST_SECTION_RERUN_SAY=1 as well: each file's beforeAll says on stdout whether the setter was
 * turned on in it ("[section-rerun] on <file>"), was not there ("no-setter": the file mocks the store
 * without it, and runs one pass), or the file is in MEASURES_WORK ("measures").
 *
 * Off when unset: nothing is imported. The store module is imported in beforeAll, after the test file
 * registered its mocks, so the test's own instance is the one set; a file that mocks the store whole
 * has no setter and runs as it is.
 *
 * Left at one pass: the files in MEASURES_WORK, which count the work a section does (its reads, its
 * calls of a hook, the loop time it takes) or plant a one-time change inside one: two passes do that
 * work twice by design.
 */
import { afterAll, beforeAll, expect } from 'vitest'

export const MEASURES_WORK: Record<string, string> = {
  'tests/core/session-tracker.test.ts': 'counts the survivor checks a retask slice makes (one per pass)',
  'tests/core/session-store-host-batch-cache.test.ts': 'plants one change behind a section\'s back, once: the first pass\'s rollback takes it',
  'tests/core/session-store-prompt-readers.test.ts': 'counts the payload characters a write reads',
  'tests/core/session-store-boot-budget.test.ts': 'times every SQLite call of a leader\'s start against the loop budget',
  'tests/core/session-channel/rows-frame-reads.test.ts': 'counts the row reads of a rows frame',
  'tests/core/session-channel/rows-parts-loop.test.ts': 'times the loop\'s turns while a rows send is applied',
  'tests/core/loop-sqlite-budget.test.ts': 'times every SQLite call on the loop thread against its budget',
}

/** The store's setter, or nothing where the file mocks the store without it (its mock throws on the name). */
async function setter(): Promise<((o: object | null) => void) | null> {
  const sdb = await import('../../src/core/session-db.js') as { _setSectionRerunForTesting?: (o: object | null) => void }
  try { return typeof sdb._setSectionRerunForTesting === 'function' ? sdb._setSectionRerunForTesting : null } catch { return null }
}

if (process.env.WALNUT_TEST_SECTION_RERUN === '1') {
  const on = (): boolean => {
    const file = expect.getState().testPath ?? ''
    return !Object.keys(MEASURES_WORK).some((f) => file.endsWith(f))
  }
  const say = (what: string): void => {
    if (process.env.WALNUT_TEST_SECTION_RERUN_SAY === '1') console.info(`[section-rerun] ${what} ${expect.getState().testPath ?? '?'}`)
  }
  beforeAll(async () => {
    if (!on()) { say('measures'); return }
    const set = await setter()
    say(set ? 'on' : 'no-setter')
    set?.({})
  })
  afterAll(async () => {
    if (on()) (await setter())?.(null)
  })
}
