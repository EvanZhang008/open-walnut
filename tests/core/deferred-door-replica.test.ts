/**
 * Work a closed door held on a host replica that runs a plugin for its leader (review round 3, N5 and N6):
 *   N5: the replica's doors open only when its leader's presence flips to answering, but a refusal can come while
 *       presence already says answering (the stream's 4 s "no answer" against a 30 s quiet window, a leader with
 *       no permit): held work then waits for a flip that never comes. A bounded retry timer (backoff, capped) runs
 *       it again on its own, and a real opening still runs it at once and resets the backoff.
 *   N6: after a restart of the replica the work held on disk (an unsubscribe) is replayed on the next opening of the
 *       doors, even when the leader was not answering at the moment the plugin loaded.
 * A leader's own permit runs no timer (its runtime notifies). Fake data only.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('deferred-door-replica'))

import { WALNUT_HOME } from '../../src/constants.js'

type Doors = typeof import('../../src/core/leader/switch/doors.js')
type Work = typeof import('../../src/core/deferred-door-work.js')

const FILE = path.join(WALNUT_HOME, 'cache', 'leader-deferred-work.json')

async function boot(): Promise<{ doors: Doors; work: Work }> {
  vi.resetModules()
  return { doors: await import('../../src/core/leader/switch/doors.js'), work: await import('../../src/core/deferred-door-work.js') }
}

/** A host replica whose sends go through its leader: the sender says whether the leader answers now. */
function replicaOf(doors: Doors, open: { now: boolean }): void {
  doors.installReplicaOutwardSender({ begin: async () => {}, report: () => {}, status: async () => 'free', open: () => open.now } as never)
}

let last: { doors: Doors } | null = null
beforeEach(() => { fs.rmSync(WALNUT_HOME, { recursive: true, force: true }); fs.mkdirSync(WALNUT_HOME, { recursive: true }) })
afterEach(() => {
  vi.useRealTimers()
  last?.doors._forgetDoorsOpenedListenersForTesting()
  last?.doors.installReplicaOutwardSender(null)
  last = null
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
})

describe('N5: held work on a replica is tried again on its own, bounded', () => {
  it('runs again after a growing wait while the doors stay shut, up to a cap, and a real opening resets the wait', async () => {
    vi.useFakeTimers()
    const p = await boot(); last = p
    replicaOf(p.doors, { now: false })
    const waits: number[] = []
    let t0 = Date.now()
    let stillRefused = true
    const work = () => { waits.push(Date.now() - t0); t0 = Date.now(); if (stillRefused) p.doors.holdUntilDoorsOpen('mail-move:acct', work) }
    p.doors.holdUntilDoorsOpen('mail-move:acct', work)
    await vi.advanceTimersByTimeAsync(40 * 60_000)
    // 15 s, 30 s, 60 s, 120 s, then the cap, every time the work was refused again.
    expect(waits.slice(0, 5)).toEqual([15_000, 30_000, 60_000, 120_000, 240_000])
    expect(Math.max(...waits)).toBeLessThanOrEqual(5 * 60_000) // wall-clock-ok: vi.useFakeTimers: the waits are the fake clock's
    expect(waits.length).toBeGreaterThan(5)
    // The leader answers: it opens at once, and the work, passing now, is not held again.
    stillRefused = false
    const before = waits.length
    p.doors.notifyOutwardDoorsOpened()
    expect(waits.length).toBe(before + 1)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(waits.length).toBe(before + 1)
  })

  it('work held again only after an await (a replay reads its file first) still waits longer each time', async () => {
    vi.useFakeTimers()
    const p = await boot(); last = p
    replicaOf(p.doors, { now: false })
    const waits: number[] = []
    let t0 = Date.now()
    const work = async () => {
      waits.push(Date.now() - t0); t0 = Date.now()
      await Promise.resolve()
      p.doors.holdUntilDoorsOpen('mail-move:acct', work)
    }
    p.doors.holdUntilDoorsOpen('mail-move:acct', work)
    await vi.advanceTimersByTimeAsync(20 * 60_000)
    // The wait grows as for work held again at once. Before, the backoff asked whether it was held
    // again before the work had run, so every wait read as the first: 15 s each time.
    expect(waits.slice(0, 5)).toEqual([15_000, 30_000, 60_000, 120_000, 240_000])
  })

  it('a leader with its own permit runs no timer: its runtime notifies, and nothing else retries', async () => {
    vi.useFakeTimers()
    const p = await boot(); last = p
    p.doors.setOutwardDoorChecker(() => {}, () => false)
    const fn = vi.fn()
    p.doors.holdUntilDoorsOpen('k', fn)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(fn).not.toHaveBeenCalled()
    p.doors.setOutwardDoorChecker(null)
  })

  it('work that passes the second time ends the retrying: no timer is left', async () => {
    vi.useFakeTimers()
    const p = await boot(); last = p
    replicaOf(p.doors, { now: false })
    const fn = vi.fn()
    p.doors.holdUntilDoorsOpen('k', fn)
    await vi.advanceTimersByTimeAsync(60 * 60_000)
    expect(fn).toHaveBeenCalledTimes(1)
  })
})

describe('N6: work held on disk when a replica restarts is replayed when the doors open', () => {
  it('the leader not answering when the plugin loads: the entry waits, then runs once at the next opening', async () => {
    const entries = [{ kind: 'mail-unsubscribe', key: 'mail-unsubscribe:acct:1', payload: { url: 'https://example.invalid/u' }, at: '2026-11-30T00:00:00Z' }]
    fs.mkdirSync(path.dirname(FILE), { recursive: true })
    fs.writeFileSync(FILE, JSON.stringify({ version: 1, entries }))
    const p = await boot(); last = p
    const open = { now: false }
    replicaOf(p.doors, open)
    const run = vi.fn(async () => {})
    p.work.registerDeferredReplay('mail-unsubscribe', run)
    // The file is read (what the load found held), and nothing ran while the leader was away.
    expect((await p.work.readDeferredDoorWork()).map((e) => e.key)).toEqual(['mail-unsubscribe:acct:1'])
    expect(run).not.toHaveBeenCalled()
    // The leader answers: the opening replays it. (Opened until it ran: the subscription follows the read.)
    open.now = true
    await vi.waitFor(() => { p.doors.notifyOutwardDoorsOpened(); expect(run).toHaveBeenCalledTimes(1) }, { timeout: 5000 })
    expect(run).toHaveBeenCalledWith({ url: 'https://example.invalid/u' })
  })

  it('with nothing held, loading the plugin subscribes nothing and starts no timer', async () => {
    vi.useFakeTimers()
    const p = await boot(); last = p
    replicaOf(p.doors, { now: false })
    // Count what registering starts, not what boot or another module left behind: clear first, then look after the
    // module's own file read has settled (a timer of anything else is cleared, one the registration starts is counted).
    vi.clearAllTimers()
    p.work.registerDeferredReplay('mail-unsubscribe', async () => {})
    await p.work.readDeferredDoorWork()
    await vi.advanceTimersByTimeAsync(0)
    expect(vi.getTimerCount()).toBe(0)
  })
})
