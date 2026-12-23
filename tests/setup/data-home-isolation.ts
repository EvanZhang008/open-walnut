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
  // The disk floor's ledger of running heavy writers (src/core/disk-reserve.ts and
  // scripts/lib/disk-floor.sh): this worker's own, never the machine's, where a real deploy's or
  // drill's line would refuse a test's writer and a test's line would hold a real one back.
  if (!process.env.WALNUT_DISK_RESERVE_DIR) process.env.WALNUT_DISK_RESERVE_DIR = `${dataHome}/.disk-floor-ledger`
  // Nor the disk line this machine sets for its test runs (disk-floor.env): the defaults, everywhere.
  if (!process.env.WALNUT_DISK_FLOOR_ENV) process.env.WALNUT_DISK_FLOOR_ENV = `${dataHome}/.disk-floor.env`
  // Gone with the worker; global-setup's sweep reclaims the rest by dead pid.
  process.on('exit', () => {
    try { fs.rmSync(dataHome, { recursive: true, force: true }) } catch { /* best effort */ }
  })
}
