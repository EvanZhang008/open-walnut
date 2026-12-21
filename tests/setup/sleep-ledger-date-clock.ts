/**
 * Every test runs the sleep ledger (src/lib/sleep-ledger.ts) on Date alone: the ledger counts the
 * growth of wall minus monotonic time between two looks as sleep, and a test that moves Date
 * (vi.setSystemTime, fake timers that leave process.hrtime real, a Date.now spy) moves only the wall.
 *
 * 2026-12-14: an earlier test's session read began to look at the ledger (its worker deadline), so
 * the side thread idle sweep test's jump from 10:00 to 11:00 read as an hour asleep and went red.
 *
 * Set through a globalThis key the ledger reads when its module loads, so a copy loaded after
 * vi.resetModules starts on Date too, and this file imports nothing of the app. A test about sleep
 * installs clocks of its own (__resetSleepLedgerForTest); one that wants the machine's clocks asks for
 * REAL_SLEEP_CLOCKS. Held by tests/setup/sleep-ledger-date-clock.test.ts.
 *
 * For the same reason a failed trigger check in a test is never put down to the test machine's own
 * starving (src/core/cron/server-machine-record.ts): a loaded CI box records starved holds while a
 * test's server boots, and a check the test expects to count would read as host_starved. A test about
 * it passes its own starved spans.
 */
;(globalThis as { [k: symbol]: boolean | undefined })[Symbol.for('open-walnut.test.sleepLedgerOnDate')] = true
;(globalThis as { [k: symbol]: boolean | undefined })[Symbol.for('open-walnut.test.noMachineStarvedForChecks')] = true
