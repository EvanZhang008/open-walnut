/**
 * Two ways a machine goes on hearing the leader, or starts a plugin again, that the leader's lease rule did not see, with
 * BOTH real sides on one fake clock (backend-lease-machines.ts: the leader's runner and the machine's own module):
 *
 *   - An older machine (a build from before the placement ask: it starts a plugin its lease stopped again from the spec it
 *     kept, 15 s after it hears the leader, while the leader's new spec waits for the install of the leader's build there),
 *     cut off while the leader restarts: the leader no longer knows how old it is. Before the fix the leader took the
 *     plugin over after the lease, and both ran it from 15 s after the heal until the new spec arrived.
 *   - One machine reached under two rows (an SSH row and its host network row): the row the plugin is placed on goes down
 *     while the other stays up. The machine's lease counts any socket bound to this Walnut, so it keeps running the plugin;
 *     before the fix the leader counted that row's silence alone and ran the plugin too, for as long as the other row stayed up.
 *
 * Fake plugins, fake machines; sampled every second.
 */
import fs from 'node:fs'
import { describe, expect, it } from 'vitest'
import { machines } from './backend-lease-machines.js'
import { backendRecordFile } from '../../../src/core/plugins/backend-record.js'

const SECOND = 1_000

/** Steps `seconds` one second at a time. */
async function run(m: Awaited<ReturnType<typeof machines>>, seconds: number): Promise<void> {
  for (let i = 0; i < seconds; i++) await m.step(SECOND)
}

describe('an older machine cut off while the leader restarts', () => {
  it('the leader never runs the plugin while that machine may start it again; after the heal only that machine runs it', async () => {
    // The new spec takes 2 minutes after the heal: the install of the leader's build there goes first.
    const m = await machines({ noAsk: true, specDelayMs: 120 * SECOND })
    await run(m, 20)
    expect(m.running.has('p')).toBe(true)
    m.cut()
    await run(m, 10)
    m.restartLeader()
    await run(m, 300) // far past the lease and its margin
    expect(m.leaderRuns.has('p')).toBe(false)
    expect(m.runner.fellBack('p')).toBeNull()
    // Said as what it waits for, never as a time it will not keep.
    expect(m.runner.silenceHeld('h')).toBe('unasked')
    expect(m.runner.elsewhere('p')).toMatch(/It is not run here until Home PC answers: Walnut there may be an older one, which starts it again by itself when it comes back\. If Home PC is gone for good, remove it or turn it off in Settings > Remote Hosts, with any other row of that machine\./)
    expect(m.runner.elsewhere('p')).not.toMatch(/3 minutes/)
    m.rejoin()
    await run(m, 200)
    expect(m.overlaps).toEqual([])
    expect(m.leaderRuns.has('p')).toBe(false)
  })

  it('the check can see the fault: a leader that trusts the silence takes it over, and both run it after the heal', async () => {
    // Its report claims the ask (what the leader went by before): the leader takes it over, and the old build starts it again.
    const m = await machines({ noAsk: true, claimsAsk: true, specDelayMs: 120 * SECOND })
    await run(m, 20)
    m.cut()
    await run(m, 300)
    expect(m.leaderRuns.has('p')).toBe(true)
    m.rejoin()
    await run(m, 200)
    expect(m.overlaps.length).toBeGreaterThan(0)
  })

  it('a machine that asks first, silent since before the restart: its record says so, and the leader still takes the plugin over after the lease', async () => {
    const m = await machines({ specDelayMs: 120 * SECOND })
    await run(m, 20)
    expect(m.running.has('p')).toBe(true)
    // The record kept that this machine asks before it starts a plugin again.
    const record = JSON.parse(fs.readFileSync(backendRecordFile(m.home), 'utf8')) as Record<string, { asks?: string[] }>
    expect(record.p?.asks).toEqual(['h'])
    m.cut()
    await run(m, 10)
    m.restartLeader()
    await run(m, 300)
    expect(m.leaderRuns.has('p')).toBe(true)
    expect(m.runner.fellBack('p')?.kind).toBe('silent')
    m.rejoin()
    await run(m, 200)
    expect(m.overlaps).toEqual([])
    expect(m.running.has('p')).toBe(false)
  })

  it('an older machine that is no longer one of Walnut\'s: nothing dials it again, so its silence counts after the lease', async () => {
    let inWalnut = true
    const m = await machines({ noAsk: true, inWalnut: () => inWalnut })
    await run(m, 20)
    m.cut()
    await run(m, 300)
    expect(m.leaderRuns.has('p')).toBe(false)
    // Removed in Settings > Remote Hosts (or turned off): Walnut never reaches it again.
    inWalnut = false
    await run(m, 10)
    expect(m.leaderRuns.has('p')).toBe(true)
    expect(m.overlaps).toEqual([])
  })
})

describe('one machine reached under two rows', () => {
  it('the placed row goes down while the other stays up: the machine keeps running the plugin and the leader never takes it over', async () => {
    const m = await machines({ otherRow: true })
    await run(m, 20)
    expect(m.running.has('p')).toBe(true)
    m.cutRow()
    await run(m, 400)
    expect(m.running.has('p')).toBe(true)
    expect(m.leaderRuns.has('p')).toBe(false)
    expect(m.runner.silenceHeld('h')).toBe('link-up')
    expect(m.overlaps).toEqual([])
    // The other row goes down too: now the machine hears nothing, stops it by its lease, and only then the leader runs it.
    m.closeOtherRow()
    await run(m, 300)
    expect(m.running.has('p')).toBe(false)
    expect(m.leaderRuns.has('p')).toBe(true)
    expect(m.overlaps).toEqual([])
  })

  it('the check can see the fault: counting the placed row alone (the wiring before), both run it while the other row is up', async () => {
    const m = await machines({ otherRow: true, rowsApart: true })
    await run(m, 20)
    m.cutRow()
    await run(m, 400)
    expect(m.leaderRuns.has('p')).toBe(true)
    expect(m.running.has('p')).toBe(true)
    expect(m.overlaps.length).toBeGreaterThan(0)
  })
})

describe('an older machine the plugin moves away from, cut off before the spec that drops it arrives', () => {
  it('the leader waits for its answer instead of its lease: that machine would start it again from the spec it kept', async () => {
    const m = await machines({ noAsk: true, specDelayMs: 120 * SECOND })
    await run(m, 20)
    expect(m.running.has('p')).toBe(true)
    m.cut()
    // Picked back here while the machine is cut off: the spec that drops it cannot reach it.
    m.placed.delete('p')
    await run(m, 300)
    expect(m.leaderRuns.has('p')).toBe(false)
    expect(m.runner.elsewhere('p')).toMatch(/only its answer, or removing that machine, ends the wait: Walnut on Home PC may be an older one, which starts it again by itself when it comes back/)
    expect(m.runner.handoverStage('p')).toMatchObject({ stage: 'confirming', unasked: ['Home PC'] })
    m.rejoin()
    await run(m, 200)
    // Its spec arrived and it confirmed the stop: only then the leader runs it.
    expect(m.running.has('p')).toBe(false)
    expect(m.leaderRuns.has('p')).toBe(true)
    expect(m.overlaps).toEqual([])
  })

  it('the check can see the fault: a leader that takes a respec that resolved as delivered runs it, and both run it after the heal', async () => {
    // A reconcile of a host that is not connected resolves at once (host-server/manager.ts: waiting-for-host); the leader
    // before the fix counted that as the drop delivered, so the silence counted and it took the plugin over.
    const m = await machines({ noAsk: true, trustsRespec: true, specDelayMs: 120 * SECOND })
    await run(m, 20)
    m.cut()
    m.placed.delete('p')
    await run(m, 300)
    expect(m.leaderRuns.has('p')).toBe(true)
    m.rejoin()
    await run(m, 200)
    expect(m.overlaps.length).toBeGreaterThan(0)
  })
})
