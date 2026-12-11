/**
 * Per-worker data home (OPEN_WALNUT_HOME). Loaded inside every vitest worker before any test
 * module is imported: by runtime-dir-isolation.ts in the configs that load that, and directly
 * by the other configs' setupFiles. Before constants.ts is imported, which freezes WALNUT_HOME.
 *
 * One home per worker, so one per test file, never the runner's (which every file of the run
 * would share) and never a dir the caller chose itself (runtime-dir-choice.ts processDataHome).
 * The home keeps state across server restarts on purpose (the update hold clocks, update
 * records), and a shared one let a file read the clocks an earlier file or run left
 * (2026-12-11: daemon-net-update.test.ts failed 19 tests on a second run).
 */
import fs from 'node:fs'
import os from 'node:os'
import { processDataHome } from './runtime-dir-choice.js'

const dataHome = processDataHome(process.env.OPEN_WALNUT_HOME, process.pid, os.tmpdir())
if (dataHome) {
  // Emptied first: the name is this pid's, but a worker killed by a signal skips its exit hook,
  // so a home of an earlier process with the same pid can still be there until a sweep.
  fs.rmSync(dataHome, { recursive: true, force: true })
  fs.mkdirSync(dataHome, { recursive: true })
  process.env.OPEN_WALNUT_HOME = dataHome
  // Gone with the worker; global-setup's sweep reclaims the rest by dead pid.
  process.on('exit', () => {
    try { fs.rmSync(dataHome, { recursive: true, force: true }) } catch { /* best effort */ }
  })
}
