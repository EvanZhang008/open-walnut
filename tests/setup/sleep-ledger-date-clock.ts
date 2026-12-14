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
 */
;(globalThis as { [k: symbol]: boolean | undefined })[Symbol.for('open-walnut.test.sleepLedgerOnDate')] = true
