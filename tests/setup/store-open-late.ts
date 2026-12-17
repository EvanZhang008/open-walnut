/**
 * A test fails when one of this process's SQLite stores failed to open during its run or its
 * teardown because its folder was going or gone (src/lib/store-open-failures.ts): work the test
 * set off and did not wait for, still reading the store while its teardown removed it.
 *
 * The class (2026-12-15): a host-run send's task side (host-judged-send-attachments.test.ts) and a
 * runner's drain after an ACP attach (host-resume-acp-attach.test.ts, acp-attach-mount-runner.test.ts)
 * opened sessions.sqlite as the probe harness removed the folder: "session-db open failed ... disk
 * I/O error", and once the next test's setup failed on it. Those tests passed, so the log line was
 * all that showed it; this hook makes it a failure, in any file. The fix in a test: wait for that
 * work before the store goes (tests/helpers/background-work.ts).
 *
 * A test that breaks a store's open on purpose says so: expectStoreOpenFailures()
 * (tests/helpers/store-open-failures.ts). An open that failed after this check ran is counted in
 * the next test of the worker, so its message names both. It runs after kept-work-end.ts (listed
 * before it: vitest's "stack" order runs a hook registered earlier later), so that work ended first.
 *
 * Read through the module's globalThis key (tests/helpers/store-open-failures.ts), so this file
 * imports nothing of the app.
 */
import { afterEach, beforeEach, expect } from 'vitest'
import { lateStoreOpens, resetStoreOpenFailuresExpected, storeOpenFailuresExpected, storeOpenSeq, storeWorkStartsBefore } from '../helpers/store-open-failures.js'

/** Failures up to here were counted (or came before this file): one after it is this test's, or late work of the test before. */
let seen = storeOpenSeq()
/** The real one, taken before any test can fake timers: a test that ends with fake timers on (its file turns them off in beforeEach) must not hang this hook. */
const nextTurn = globalThis.setImmediate
let previous = ''

beforeEach(() => { resetStoreOpenFailuresExpected() })

afterEach(async () => {
  // A failure logged on the last turn of the teardown is counted here, not in the next test.
  await new Promise((r) => nextTurn(r))
  const name = expect.getState().currentTestName ?? '(unnamed test)'
  const fresh = lateStoreOpens(seen)
  seen = storeOpenSeq()
  const before = previous
  previous = name
  if (fresh.length === 0 || storeOpenFailuresExpected()) return
  throw new Error(
    `a store failed to open while its folder was being removed: ${fresh.map((f) => `${f.store} (${f.file}): ${f.error}, opened from\n${f.stack}\n`
      // Its own frames end where its chain began: the work on that store started just before names the caller.
      + `the ${f.store} store's work started in the 10 s before it, newest first:\n${storeWorkStartsBefore(f.store, f.at, 10_000, 4).map((s) => `[${s.origin}]\n${s.stack}`).join('\n--\n') || '(none noted)'}\n`).join('; ')}. `
    + `Work this test set off still ran after it, or work of the test before it (${before || 'none'}) still ran: `
    + 'wait for it before the store goes (tests/helpers/background-work.ts), or, for a test that breaks the open on purpose, expectStoreOpenFailures()',
  )
})
