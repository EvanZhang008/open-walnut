/**
 * The admission gate, engaged at config-load time.
 *
 * Playwright loads the config in the runner process AND once per worker process,
 * and it starts the `webServer` plugin before globalSetup — so the runner's config
 * load is the ONLY hook early enough to (a) queue behind another run and (b) reap
 * an orphaned fixture server before `reuseExistingServer` can attach to it.
 *
 * See pw-concurrency.ts for the incident this prevents.
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { assertNoMachineHold } from '../../../src/lib/machine-hold.js'
import { assertNotOnWalnutDevHost } from '../../setup/walnut-dev-host.js'
import {
  acquireSync,
  reapOrphanFixtureServer,
  release,
  startLeaseHeartbeat,
  waitForCapacitySync,
} from './pw-concurrency.js'

/**
 * Workers re-load the config; only the runner may hold the lease. Playwright sets
 * TEST_WORKER_INDEX in workers (workerMain.js), so its absence identifies the runner.
 */
function isWorkerProcess(): boolean {
  return process.env.TEST_WORKER_INDEX !== undefined
}

/**
 * Only gate real test runs. `--list`, `show-report`, codegen and friends load the
 * config too, and must not queue for a port they'll never bind.
 */
function isRealRun(): boolean {
  const argv = process.argv.slice(2)
  if (!argv.includes('test')) return false
  return !argv.some((a) => a === '--list' || a === '--help')
}

let engaged = false

/**
 * Mark this run's processes, so scripts/pw-cleanup.sh reaps only the browsers this
 * repo's runs started (never another agent's Playwright MCP browser, which looks the
 * same): the token goes into the runner's environment, which its workers and every
 * browser they launch inherit, and the runner records its pid under that token. Left
 * unmarked when the record cannot be written; pw-cleanup then only lists the browsers.
 */
function markRun(): void {
  if (process.env.WALNUT_PW_RUN) return
  const token = `${process.pid}-${Date.now()}`
  try {
    const dir = process.env.PW_RUNS_DIR ?? path.join(os.tmpdir(), 'walnut-pw-runs')
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
    fs.writeFileSync(path.join(dir, token), `${process.pid}\n`)
    process.env.WALNUT_PW_RUN = token
  } catch {
    /* unmarked: listed, never reaped */
  }
}

/**
 * `more`: the run's other fixture servers' ports (one per worker slot, pw-fixture-servers.ts), each
 * leased and cleared of debris like `port`, in ascending order, so two runs never wait on each other.
 */
export function engageGate(port: number, more: number[] = []): void {
  if (engaged || isWorkerProcess() || !isRealRun()) return
  engaged = true
  // A walnut-dev host runs its browser tests in its container, never bare on the host
  // (tests/setup/walnut-dev-host.ts): the vitest global setup refuses the same.
  assertNotOnWalnutDevHost()
  // A machine on hold, or in its quiet night, starts no Playwright run (src/lib/machine-hold.ts).
  assertNoMachineHold()
  markRun()
  if (process.env.PW_NO_GATE === '1') return

  const started = Date.now()
  const leases = [port, ...more].map((p) => {
    const lease = acquireSync(p)
    const waited = Math.round((Date.now() - started) / 1000)
    console.log(`[pw-concurrency] holding :${p}${waited > 1 ? ` after ${waited}s in queue` : ''}`)
    // Now that no other run may own the port, any listener still on it is debris
    // from a killed run. Reap before webServer's reuseExistingServer sees it.
    reapOrphanFixtureServer(p)
    return lease
  })

  // Hold off if something ELSE is already saturating the machine (a concurrent
  // vitest suite, Xcode, simulators). Done while holding the lease so we don't
  // lose our place in line, and after the reap so we don't wait on our own debris.
  // A machine still overloaded after the wait ends the run with an error: let the port go
  // first, so the next run in line does not wait on this one's lease.
  try {
    waitForCapacitySync()
  } catch (err) {
    for (const lease of leases) release(lease)
    throw err
  }

  // The full suite (245 tests) can outlive the lease TTL; heartbeat so no other
  // run mistakes a live holder for a dead one and seizes the port mid-run.
  for (const lease of leases) startLeaseHeartbeat(lease)

  // Release on normal exit only — deliberately NO SIGINT/SIGTERM handlers.
  //
  // Registering JS signal handlers here would override Node's default terminate
  // behavior, and the gate's waits are synchronous (Atomics.wait / sync polling):
  // signals are dispatched by the event loop, which a sync loop never reaches, so
  // the handler could not run AND the default kill would be suppressed. Verified:
  // a queued run then ignored SIGTERM entirely and kept its lease.
  //
  // Letting the default kill happen is strictly better — the lease carries our
  // PID, and the next run reclaims any lease whose holder is gone (reapStaleLease),
  // so an abruptly killed run frees the port immediately rather than after the TTL.
  process.once('exit', () => { for (const lease of leases) release(lease) })
}
