/**
 * Fails a run with PW_EVENT_START_TRIAL set, at its end (event-start-trial.ts, trialTeardown). Plain
 * CommonJS: Playwright loads it the same on Node, where the suite runs, and on bun, where the unit
 * test runs it.
 */
module.exports = function teardown() {
  throw new Error(`TRIAL RUN, no verdict: PW_EVENT_START_TRIAL=${process.env.PW_EVENT_START_TRIAL} moved every input's start, so nothing this run passed or skipped counts. It ends as a failure whatever its tests did`)
}
