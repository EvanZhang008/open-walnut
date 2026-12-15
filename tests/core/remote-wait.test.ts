/**
 * A slow tick warns on its OWN time, never on time it spent waiting on another machine.
 *
 * 2026-12-10: "health monitor: check() slow" warned 31 times in an hour while clouddev ran at
 * load 2 per core: every slow tick was its snapshot pull waiting on that host's getState answers
 * (3 to 10 s), with the server's loop free. The host's slowness has its own probe-timeout lines.
 *
 * Guards: the meter counts the union of waits on other machines while nothing waits on this
 * machine's own daemon; a call the work gave up on stops counting; DaemonConnection.send reports
 * into it (so every daemon round trip of a tick counts, whichever phase makes it); the verdict
 * subtracts it but never below the loop's own CPU; the health tick runs under a meter.
 */
import { describe, it, expect, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-remote-wait'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { RemoteWaitMeter, currentRemoteWaitMeter, meterRemoteWait, openRemoteWaitLane, withRemoteWaitMeter } from '../../src/core/remote-wait.js'
import { slowTickVerdict, slowTickWarnMs } from '../../src/core/periodic-task.js'
import { probeWithTimeout } from '../../src/core/session-health-monitor.js'
import { DaemonConnection } from '../../src/providers/daemon-connection.js'

const ROOT = path.resolve(__dirname, '../..')

function clock() {
  let t = 1_000
  return { now: () => t, at: (ms: number) => { t = ms } }
}

function deferred<T>() {
  let resolve!: (v: T) => void
  const promise = new Promise<T>((r) => { resolve = r })
  return { promise, resolve }
}

describe('RemoteWaitMeter', () => {
  it('counts the union of overlapping remote waits once, and per host its calls and slowest answer', () => {
    const c = clock()
    const m = new RemoteWaitMeter(c.now)
    c.at(1_000); const a = m.begin('clouddev')
    c.at(2_000); const b = m.begin('clouddev')
    c.at(4_000); a()
    c.at(5_000); b()
    c.at(9_000); const d = m.begin('olddev')
    c.at(10_000); d()
    expect(m.waitMs()).toBe(4_000 + 1_000)
    expect(m.facts().remoteHosts).toEqual({ clouddev: { calls: 2, slowestMs: 3_000 }, olddev: { calls: 1, slowestMs: 1_000 } })
  })

  it('a wait on this machine\'s own daemon is the tick\'s own time, even beside a remote one', () => {
    const c = clock()
    const m = new RemoteWaitMeter(c.now)
    c.at(1_000); const remote = m.begin('clouddev')
    c.at(2_000); const local = m.begin('__local__')
    c.at(8_000); local()
    c.at(9_000); remote()
    // 1_000 → 2_000 and 8_000 → 9_000 only: the six seconds this machine's daemon took are the tick's.
    expect(m.waitMs()).toBe(2_000)
    expect(m.facts().remoteHosts).toEqual({ clouddev: { calls: 1, slowestMs: 8_000 } })
  })

  it('counts a still-pending call up to now, and up to the close once closed (a late settle adds nothing)', () => {
    const c = clock()
    const m = new RemoteWaitMeter(c.now)
    c.at(1_000); const end = m.begin('clouddev')
    c.at(6_000)
    expect(m.waitMs()).toBe(5_000)
    expect(m.close().remoteWaitMs).toBe(5_000)
    c.at(20_000); end()
    expect(m.waitMs()).toBe(5_000)
    const after = m.begin('clouddev'); c.at(30_000); after()
    expect(m.waitMs()).toBe(5_000)
  })

  it('an end called twice counts once', () => {
    const c = clock()
    const m = new RemoteWaitMeter(c.now)
    const a = m.begin('h'); const b = m.begin('h')
    c.at(2_000); a(); a()
    c.at(3_000)
    expect(m.waitMs()).toBe(2_000) // b still pending: 1_000 → 3_000
    b()
    expect(m.waitMs()).toBe(2_000)
  })
})

describe('meterRemoteWait and lanes', () => {
  it('counts nothing outside a meter, and only another machine inside one', async () => {
    const c = clock()
    const m = new RemoteWaitMeter(c.now)
    expect(await meterRemoteWait('clouddev', async () => 'ok')).toBe('ok')
    await withRemoteWaitMeter(async () => {
      expect(currentRemoteWaitMeter()).toBe(m)
      const d = deferred<string>()
      const p = meterRemoteWait('clouddev', () => d.promise)
      c.at(4_000); d.resolve('ok'); await p
    }, m)
    expect(m.waitMs()).toBe(3_000)
    expect(currentRemoteWaitMeter()).toBeUndefined()
  })

  it('a lane given up stops counting its pending calls and those of lanes opened inside it', async () => {
    const c = clock()
    const m = new RemoteWaitMeter(c.now)
    await withRemoteWaitMeter(async () => {
      const outer = openRemoteWaitLane()!
      const d1 = deferred<void>(); const d2 = deferred<void>()
      let p1!: Promise<void>, p2!: Promise<void>
      outer.run(() => {
        p1 = meterRemoteWait('clouddev', () => d1.promise)
        const inner = openRemoteWaitLane()!
        inner.run(() => { p2 = meterRemoteWait('clouddev', () => d2.promise) })
      })
      c.at(3_000); outer.giveUp()
      c.at(30_000); d1.resolve(); d2.resolve(); await Promise.all([p1, p2])
      // A call started in a given-up lane is not counted at all.
      outer.run(() => { void meterRemoteWait('clouddev', () => new Promise<void>(() => {})) })
      c.at(40_000)
    }, m)
    expect(m.waitMs()).toBe(2_000)
    // Given up is not answered: the host's line says how many hung, not that they were slow.
    expect(m.facts().remoteHosts).toEqual({ clouddev: { calls: 0, slowestMs: 0, givenUp: 2 } })
  })

  it('probeWithTimeout gives its call up at the ceiling: what the tick does next is its own time', async () => {
    process.env.WALNUT_HEALTH_PROBE_TIMEOUT_MS = '20'
    try {
      const c = clock()
      const m = new RemoteWaitMeter(c.now)
      await withRemoteWaitMeter(async () => {
        const never = new Promise<string>(() => {})
        const got = await probeWithTimeout(() => meterRemoteWait('clouddev', () => never), 'fallback', 'test-probe', 's1', 'clouddev')
        expect(got).toBe('fallback')
        // The call still hangs, but the tick stopped waiting: later time is the tick's own.
        c.at(60_000)
        expect(m.waitMs()).toBe(0)
        expect(m.facts().remoteHosts).toEqual({ clouddev: { calls: 0, slowestMs: 0, givenUp: 1 } })
      }, m)
    } finally { delete process.env.WALNUT_HEALTH_PROBE_TIMEOUT_MS }
  })
})

describe('slowTickVerdict', () => {
  const budgetMs = 20_000
  const line = slowTickWarnMs(budgetMs)

  it('a tick slow only from waiting on another machine does not warn; its own time does', () => {
    // The 2026-12-10 shape: 12.7 s wall, about 10 s of it the snapshot pull waiting on clouddev.
    expect(slowTickVerdict({ totalMs: 12_700, budgetMs, remoteWaitMs: 10_000 })).toEqual({ warn: false, ownMs: 2_700 })
    expect(slowTickVerdict({ totalMs: 12_700, budgetMs, remoteWaitMs: 2_000 }).warn).toBe(true)
    expect(slowTickVerdict({ totalMs: line, budgetMs }).warn).toBe(true)
    expect(slowTickVerdict({ totalMs: line - 1, budgetMs }).warn).toBe(false)
  })

  it('a busy loop is the tick\'s own time whatever it waited on', () => {
    expect(slowTickVerdict({ totalMs: 12_000, budgetMs, remoteWaitMs: 11_000, loopCpuMs: 6_000 })).toEqual({ warn: true, ownMs: 6_000 })
  })

  it('keeps a floor for a short interval', () => {
    expect(slowTickVerdict({ totalMs: 1_500, budgetMs: 4_000, floorMs: 2_000 }).warn).toBe(false)
    expect(slowTickVerdict({ totalMs: 2_000, budgetMs: 4_000, floorMs: 2_000 }).warn).toBe(true)
  })
})

describe('DaemonConnection.send reports its wait into the meter of the work that sent it', () => {
  const stubbed = (host: string, answers: Array<{ resolve: (v: unknown) => void }>) => {
    const conn = new DaemonConnection(host, null)
    Object.assign(conn as unknown as Record<string, unknown>, {
      sendAdmitted: () => { const d = deferred<unknown>(); answers.push(d); return d.promise },
    })
    return conn
  }

  it('a command to another host counts once however many overlap; one to this machine does not', async () => {
    const c = clock()
    const m = new RemoteWaitMeter(c.now)
    const answers: Array<{ resolve: (v: unknown) => void }> = []
    const remote = stubbed('devbox', answers)
    const local = stubbed('__local__', answers)
    try {
      await withRemoteWaitMeter(async () => {
        const l = local.send('getState', { sid: 's' })
        await new Promise(r => setImmediate(r))
        c.at(3_000); answers.shift()!.resolve({ ok: true }); await l
        expect(m.waitMs()).toBe(0)
        const a = remote.send('getState', { sid: 'a' })
        const b = remote.send('getState', { sid: 'b' })
        await new Promise(r => setImmediate(r))
        c.at(5_000); answers.shift()!.resolve({ ok: true })
        c.at(7_000); answers.shift()!.resolve({ ok: true })
        await Promise.all([a, b])
      }, m)
      expect(m.waitMs()).toBe(4_000)
      expect(m.facts().remoteHosts.devbox?.calls).toBe(2)
    } finally { remote.disconnect(); local.disconnect() }
  })
})

describe('the health tick runs under a meter (static)', () => {
  const src = fs.readFileSync(path.join(ROOT, 'src/core/session-health-monitor.ts'), 'utf8')
  it('both entries (the periodic tick and check()) go through runTick, which opens the meter', () => {
    // The full tick and a host's 'reaps' tick (idle exit, live limit and the own rows' status pull) both run inside the meter.
    expect(src).toMatch(/private runTick\(ctx: TickContext\): Promise<void> \{\s*return withRemoteWaitMeter\(\(\) => \(this\.phases === 'reaps' \? this\.reapsInner\(ctx\) : this\.checkInner\(ctx\)\)\)/)
    // Each is called only from runTick: no entry skips the meter.
    expect([...src.matchAll(/this\.checkInner\(/g)]).toHaveLength(1)
    expect([...src.matchAll(/this\.reapsInner\(/g)]).toHaveLength(1)
  })
  it('every probeWithTimeout in the tick passes a function, so its calls are given up at the ceiling', () => {
    const calls = [...src.matchAll(/\bprobeWithTimeout\(\s*([^,]{0,12})/g)].map(m => m[1]!.trim())
    expect(calls.length).toBeGreaterThan(3)
    for (const first of calls) expect(first.startsWith('()')).toBe(true)
  })
})
