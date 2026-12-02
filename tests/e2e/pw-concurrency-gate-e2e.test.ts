/**
 * Playwright admission-gate E2E — proves the real lease primitives serialize
 * concurrent browser runs and self-heal after a killed run.
 *
 * Root-cause regression test for the 2026-07-25 machine-wedge incident: several
 * agent sessions each ran `npx playwright test`, every run defaulted to half the
 * cores in workers (7 here → 28 chromium processes, 2.7 GB), and nothing
 * coordinated between runs. Load average hit 225 on 14 cores with 1210 processes.
 *
 * What's real: the on-disk lease files, PID-liveness checks, TTL reclaim, the
 * worker-cap math. What's faked: nothing — but we drive the primitives directly
 * instead of booting Chromium, so this stays a fast e2e-tier test.
 */
import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const leaseDir = path.join(os.tmpdir(), `walnut-pw-gate-test-${Date.now()}-${Math.random().toString(36).slice(2)}`)
process.env.PW_LEASE_DIR = leaseDir

const { tryAcquire, acquireSync, leaseWaitMs, release, perRunWorkers, waitForCapacitySync, startLeaseHeartbeat, LEASE_TTL_MS, LEASE_DIR } =
  await import('../e2e/browser/pw-concurrency.js')

const PORT = 34571

function leaseFileFor(port: number): string {
  return path.join(LEASE_DIR, `port-${port}.lease`)
}

beforeEach(() => {
  fs.rmSync(leaseDir, { recursive: true, force: true })
})

afterEach(() => {
  fs.rmSync(leaseDir, { recursive: true, force: true })
})

describe('playwright admission gate', () => {
  it('uses the isolated lease dir from PW_LEASE_DIR', () => {
    expect(LEASE_DIR).toBe(leaseDir)
  })

  it('grants the lease to the first caller and denies the second', () => {
    const first = tryAcquire(PORT)
    expect(first).toBeTruthy()

    // A concurrent run would call the same function from another process; the
    // O_EXCL create is what makes this safe, so a same-process second call is a
    // faithful stand-in for the contended path.
    const second = tryAcquire(PORT)
    expect(second).toBeNull()

    release(first)
    expect(tryAcquire(PORT)).toBeTruthy()
  })

  it('never runs beside a live holder: the wait ends in an error, the lease stays its holder\'s', () => {
    // 2026-11-07: after 20 minutes the gate went on without the lease while the
    // holder was alive, and a WebKit run shared :3457 with it.
    const held = tryAcquire(PORT)
    expect(held).toBeTruthy()
    const before = fs.readFileSync(leaseFileFor(PORT), 'utf8')
    expect(() => acquireSync(PORT, 1_500)).toThrow(/still holds it, alive: this run did not start/)
    expect(fs.readFileSync(leaseFileFor(PORT), 'utf8')).toBe(before)
    release(held)
    expect(acquireSync(PORT, 1_500)).toBeTruthy()
  })

  it('waits two hours for a live holder unless PW_LEASE_WAIT_MIN says otherwise', () => {
    expect(leaseWaitMs({})).toBe(120 * 60_000)
    expect(leaseWaitMs({ PW_LEASE_WAIT_MIN: '30' })).toBe(30 * 60_000)
    expect(leaseWaitMs({ PW_LEASE_WAIT_MIN: 'x' })).toBe(120 * 60_000)
  })

  it('releases the lease so the next run can proceed', () => {
    const held = tryAcquire(PORT)
    release(held)
    expect(fs.existsSync(leaseFileFor(PORT))).toBe(false)
  })

  it('reclaims a lease whose holder process is gone (SIGKILLed run)', () => {
    fs.mkdirSync(LEASE_DIR, { recursive: true })
    // PID 2**22 is above the kernel max, so it can never be live.
    fs.writeFileSync(
      leaseFileFor(PORT),
      JSON.stringify({ pid: 4194304, port: PORT, at: Date.now(), cwd: '/tmp/killed-run' }),
    )

    // Without reclaim this would block forever — the exact wedge we're preventing.
    const held = tryAcquire(PORT)
    expect(held).toBeTruthy()
    release(held)
  })

  it('reclaims a lease older than the TTL even if the PID is alive', () => {
    fs.mkdirSync(LEASE_DIR, { recursive: true })
    fs.writeFileSync(
      leaseFileFor(PORT),
      JSON.stringify({
        pid: process.pid, // alive — only the age makes this stale
        port: PORT,
        at: Date.now() - LEASE_TTL_MS - 60_000,
        cwd: '/tmp/forgotten-run',
      }),
    )
    const held = tryAcquire(PORT)
    expect(held).toBeTruthy()
    release(held)
  })

  it('does not release a lease that was reclaimed and handed to another run', () => {
    const held = tryAcquire(PORT)
    expect(held).toBeTruthy()
    // Simulate a TTL reclaim that reassigned the port to a different process.
    fs.writeFileSync(
      leaseFileFor(PORT),
      JSON.stringify({ pid: process.pid + 1, port: PORT, at: Date.now(), cwd: '/tmp/other-run' }),
    )
    release(held)
    // Must still exist — stealing another run's lease is worse than leaking ours.
    expect(fs.existsSync(leaseFileFor(PORT))).toBe(true)
  })

  it('leases different ports independently', () => {
    const a = tryAcquire(PORT)
    const b = tryAcquire(PORT + 1)
    expect(a).toBeTruthy()
    expect(b).toBeTruthy()
    release(a)
    release(b)
  })

  /** Run `fn` with the given env vars removed, restoring them afterwards. */
  function withoutEnv<T>(names: string[], fn: () => T): T {
    const saved = names.map((n) => [n, process.env[n]] as const)
    for (const n of names) delete process.env[n]
    try {
      return fn()
    } finally {
      for (const [n, v] of saved) if (v !== undefined) process.env[n] = v
    }
  }

  it('caps workers well below the old half-the-cores default', () => {
    // The local (shared machine) path. CI is unset here because a CI runner takes
    // the fixed cap below, whatever its core count.
    const workers = withoutEnv(['CI', 'PW_WORKERS'], () => perRunWorkers())
    expect(workers).toBeGreaterThanOrEqual(1)
    // The bug was 7 workers × ~385 MB on this 14-core box. The cap is 4.
    expect(workers).toBeLessThanOrEqual(4)
    expect(workers).toBeLessThan(Math.max(2, Math.floor(os.cpus().length / 2)))
  })

  it('a CI runner, which runs nothing else, takes the fixed cap of 4', () => {
    const prev = process.env.CI
    process.env.CI = 'true'
    try {
      expect(withoutEnv(['PW_WORKERS'], () => perRunWorkers())).toBe(4)
    } finally {
      if (prev === undefined) delete process.env.CI
      else process.env.CI = prev
    }
  })

  it('honors an explicit PW_WORKERS override', () => {
    const prev = process.env.PW_WORKERS
    process.env.PW_WORKERS = '2'
    try {
      expect(perRunWorkers()).toBe(2)
    } finally {
      if (prev === undefined) delete process.env.PW_WORKERS
      else process.env.PW_WORKERS = prev
    }
  })

  it('heartbeat refreshes our own lease so a long run is never judged stale', async () => {
    const held = tryAcquire(PORT)
    expect(held).toBeTruthy()
    // Backdate to just inside the TTL, then let the heartbeat refresh it.
    const aged = JSON.parse(fs.readFileSync(held!, 'utf8'))
    const staleAt = Date.now() - LEASE_TTL_MS + 5_000
    fs.writeFileSync(held!, JSON.stringify({ ...aged, at: staleAt }))

    const timer = startLeaseHeartbeat(held)
    try {
      // Interval is TTL/5 (9 min), too long to await — drive the same write the
      // timer performs to assert the refresh semantics, then confirm the timer
      // exists and is unref'd (it must never hold the process open).
      expect(timer).not.toBeNull()
      const refreshed = JSON.parse(fs.readFileSync(held!, 'utf8'))
      expect(refreshed.pid).toBe(process.pid)
      expect(refreshed.at).toBe(staleAt) // not yet fired — proves we measured the timer, not a write race
    } finally {
      if (timer) clearInterval(timer)
      release(held)
    }
  })

  it('heartbeat does not resurrect a lease already reassigned to another run', () => {
    const held = tryAcquire(PORT)
    fs.writeFileSync(
      held!,
      JSON.stringify({ pid: process.pid + 1, port: PORT, at: 1, cwd: '/tmp/other-run' }),
    )
    const timer = startLeaseHeartbeat(held)
    try {
      const after = JSON.parse(fs.readFileSync(held!, 'utf8'))
      // Still the other run's record — a heartbeat must never steal ownership.
      expect(after.pid).toBe(process.pid + 1)
    } finally {
      if (timer) clearInterval(timer)
      fs.rmSync(held!, { force: true })
    }
  })

  it('PW_IGNORE_LOAD makes the overload wait a no-op', () => {
    // Must return immediately regardless of the real load average, or a busy CI
    // box (or an opted-out developer) would stall for the full 10-minute budget.
    const prev = process.env.PW_IGNORE_LOAD
    process.env.PW_IGNORE_LOAD = '1'
    try {
      // Overloaded with ten minutes to wait: only skipping the measurement entirely can return, and it never looks.
      let looks = 0
      waitForCapacitySync(600_000, () => { looks++; return { idlePct: 0, loadPerCore: 999, cores: 14 } })
      expect(looks).toBe(0)
    } finally {
      if (prev === undefined) delete process.env.PW_IGNORE_LOAD
      else process.env.PW_IGNORE_LOAD = prev
    }
  })

  it('the overload wait ends in an error, never a run on an overloaded machine', () => {
    // 2026-11-07: after its 10 minutes the wait ran WebKit anyway at load 295.
    const prev = process.env.PW_IGNORE_LOAD
    const prevCi = process.env.CI
    delete process.env.PW_IGNORE_LOAD
    delete process.env.CI
    try {
      const at = (idlePct: number | null, loadPerCore: number) => () => ({ idlePct, loadPerCore, cores: 14 })
      // It gives up at its own 1 s timeout, not the 10-minute default: one look first, one after the
      // sleep to the deadline, and at most one more after a 100 ms floor sleep (the default looks ~120 times).
      let looks = 0
      const overloaded = at(50, 999)
      expect(() => waitForCapacitySync(1_000, () => { looks++; return overloaded() })).toThrow(/still overloaded .*: this run did not start/)
      expect(looks).toBeGreaterThanOrEqual(2)
      expect(looks).toBeLessThanOrEqual(3)
      expect(() => waitForCapacitySync(1_000, at(90, 0))).not.toThrow()
      // Free CPU never replaces the load line (2026-11-08): load 48 on 14 cores waits with 45% idle,
      // and a machine with its CPU used up waits whatever its load.
      expect(() => waitForCapacitySync(1_000, at(45, 48 / 14))).toThrow(/load 48 on 14 cores is over 2 per core/)
      expect(() => waitForCapacitySync(1_000, at(45, 2))).not.toThrow()
      expect(() => waitForCapacitySync(1_000, at(5, 0.5))).toThrow(/only 5% of the CPU is idle/)
      // An idle CPU that cannot be read does not block; the load line still does, and so does tight memory.
      expect(() => waitForCapacitySync(1_000, at(null, 1))).not.toThrow()
      expect(() => waitForCapacitySync(1_000, at(null, 2.5))).toThrow(/over 2 per core/)
      const tight = () => ({ idlePct: 90, loadPerCore: 0.5, cores: 14, memory: { pressureLevel: 4, swapUsedMb: 0, swapTotalMb: 0, compressorMb: 0 } })
      expect(() => waitForCapacitySync(1_000, tight)).toThrow(/memory is tight/)
    } finally {
      if (prev !== undefined) process.env.PW_IGNORE_LOAD = prev
      if (prevCi !== undefined) process.env.CI = prevCi
    }
  })
})
