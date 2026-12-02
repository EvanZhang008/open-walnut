/**
 * The handover of a plugin whose sends nothing counts (an installed one): it is stopped on the machine
 * that runs it, that is confirmed, and only then does it start on the other, so it never runs on two
 * machines at once (src/core/plugins/backend-handover.ts, backend-runner.ts). A built-in plugin
 * counts every send through the leader's ledger and may overlap for a moment, as before. Fake hosts,
 * a fake host link and fake plugins only: the runner's own records are what is asserted.
 */
import { describe, expect, it } from 'vitest'
import { handoverStep, stopConfirmed } from '../../../src/core/plugins/backend-handover.js'
import type { BackendHostView } from '../../../src/core/plugins/backend-placement.js'
import { noteBackendWroteSecret } from '../../../src/core/plugins/backend-record.js'
import { world } from './backend-handover-world.js'

const fresh = () => true

describe('the rule', () => {
  it('a plugin placed on a host starts there only once the leader stopped and every other machine confirmed', () => {
    expect(handoverStep({ target: 'h', leaderStopped: false, unconfirmed: [], targetLabel: 'Home Mac' }))
      .toMatchObject({ may: false, stopLeader: true, stage: 'stopping-here', why: expect.stringContaining('stopping here first, then starts on Home Mac') })
    expect(handoverStep({ target: 'h', leaderStopped: true, unconfirmed: [{ host: 'a', label: 'Old Mac' }], targetLabel: 'Home Mac' }))
      .toEqual({ may: false, stopLeader: false, stage: 'confirming', waitingOn: ['Old Mac'], why: 'It waits for Old Mac to confirm it stopped there, then starts on Home Mac (about 3 minutes if it does not answer).' })
    expect(handoverStep({ target: 'h', leaderStopped: true, unconfirmed: [] })).toEqual({ may: true, stopLeader: false, why: '', stage: 'go', waitingOn: [] })
    // Back here: only the machines that ran it have to confirm.
    expect(handoverStep({ target: null, leaderStopped: true, unconfirmed: [{ host: 'a', label: 'Old Mac' }, { host: 'h', label: 'Home Mac' }] }).why)
      .toBe('It waits for Old Mac and Home Mac to confirm it stopped there (about 3 minutes if it does not answer): Walnut never runs it on two machines at once.')
    expect(handoverStep({ target: null, leaderStopped: false, unconfirmed: [] })).toEqual({ may: true, stopLeader: false, why: '', stage: 'go', waitingOn: [] })
  })

  // Review round 1, finding 5 (the whole class): while a machine's link stays up, the leader never counts it as stopped on a
  // timer (backend-handover-gate.ts silenceHeld), so the words promise no time for it.
  it('a machine whose link stays up: the words say what the wait depends on, never a time the leader will not keep', () => {
    expect(handoverStep({ target: null, leaderStopped: true, unconfirmed: [{ host: 'h', label: 'Home PC', held: 'updating' }] }).why)
      .toBe('It waits for Home PC to confirm it stopped there (Walnut on Home PC is updating): Walnut never runs it on two machines at once.')
    expect(handoverStep({ target: 'h', leaderStopped: true, unconfirmed: [{ host: 'a', label: 'Old Mac', held: 'link-up' }], targetLabel: 'Home Mac' }).why)
      .toBe('It waits for Old Mac to confirm it stopped there, then starts on Home Mac (if Old Mac does not answer, about 2 minutes after its link closes).')
    expect(handoverStep({ target: null, leaderStopped: true, unconfirmed: [{ host: 'a', label: 'Old Mac', held: 'link-up' }, { host: 'h', label: 'Home PC', held: 'updating' }, { host: 'b', label: 'Lab PC' }] }).why)
      .toBe('It waits for Old Mac, Home PC and Lab PC to confirm it stopped there (Walnut on Home PC is updating; if Old Mac does not answer, about 2 minutes after its link closes): Walnut never runs it on two machines at once.')
  })

  it('a stop is confirmed only by a fresh report, newer than the spec that dropped the plugin, whose applied list no longer holds it, or a replica that runs no plugin backend', () => {
    const view = (over: Partial<BackendHostView & { server: unknown }> = {}): BackendHostView => ({
      phase: 'running', program: 'replica', lastReportAt: 2_000,
      server: { pluginBackends: {}, pluginBackendsApplied: [] }, ...over,
    } as BackendHostView)
    expect(stopConfirmed(view(), 'p', 1_000, fresh)).toBe(true)
    expect(stopConfirmed(view(), 'p', undefined, fresh)).toBe(false)
    expect(stopConfirmed(view({ lastReportAt: 900 }), 'p', 1_000, fresh)).toBe(false)
    expect(stopConfirmed(view(), 'p', 1_000, () => false)).toBe(false)
    expect(stopConfirmed(undefined, 'p', 1_000, fresh)).toBe(false)
    expect(stopConfirmed(view({ program: 'fallback' }), 'p', 1_000, fresh)).toBe(false)
    // Still applied, or still live: not confirmed.
    expect(stopConfirmed(view({ server: { pluginBackends: {}, pluginBackendsApplied: ['p'] } } as never), 'p', 1_000, fresh)).toBe(false)
    expect(stopConfirmed(view({ server: { pluginBackends: { p: { state: 'live' } }, pluginBackendsApplied: [] } } as never), 'p', 1_000, fresh)).toBe(false)
    expect(stopConfirmed(view({ server: { pluginBackends: { p: { state: 'live' } } } } as never), 'p', 1_000, fresh)).toBe(false)
    // No applied list and no entry: a replica that runs no plugin backend (restarted without the capability): it stopped.
    expect(stopConfirmed(view({ server: { pluginBackends: {} } } as never), 'p', 1_000, fresh)).toBe(true)
    expect(stopConfirmed(view({ server: {} } as never), 'p', 1_000, fresh)).toBe(true)
    expect(stopConfirmed(view({ server: { pluginBackends: { p: { state: 'not-loaded' } }, pluginBackendsApplied: [] } } as never), 'p', 1_000, fresh)).toBe(true)
    // A first apply still going on (no applied list yet, the plugin an entry that is loading): not a stop.
    expect(stopConfirmed(view({ server: { pluginBackends: { p: { state: 'not-loaded', why: 'its backend is loading' } } } } as never), 'p', 1_000, fresh)).toBe(false)
  })
})

describe('an installed plugin\'s handover never overlaps', () => {
  it('leader -> Home Mac: stopped here first, named there only after, never on two machines', async () => {
    const w = world(['p'])
    await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(true)
    w.placed.set('p', 'h')
    await w.runner.look()
    // Stopped here first (held with its reason), and Home Mac's spec names it only after: the look that stopped it asked again.
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.order).toEqual(['leader stops p', 'h starts p'])
    expect(w.applied.get('h')!.has('p')).toBe(true)
    expect(w.runner.heldOn('p')).toBe('h')
    expect(w.overlaps).toEqual([])
  })

  it('Home Mac -> the leader: runs here again only once Home Mac confirms it stopped', async () => {
    const w = world(['p'])
    w.placed.set('p', 'h')
    await w.runner.look(); await w.runner.look()
    expect(w.runner.heldOn('p')).toBe('h')
    // Its spec is slow to arrive: the leader must not run it meanwhile.
    w.setSlow(true)
    w.placed.delete('p')
    await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.runner.elsewhere('p')).toMatch(/waits for Home Mac to confirm it stopped there/)
    w.tick()
    await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(false)
    // The replica applies the spec that dropped it and reports: confirmed, and only then it runs here.
    w.applyNow('h')
    await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(true)
    expect(w.runner.elsewhere('p')).toBeNull()
    expect(w.overlaps).toEqual([])
  })

  it('Old Mac -> Home Mac: the plugin starts on Home Mac only after Old Mac confirms; Old Mac away keeps it stopped', async () => {
    const w = world(['p'])
    w.placed.set('p', 'a')
    await w.runner.look(); await w.runner.look()
    expect(w.applied.get('a')!.has('p')).toBe(true)
    w.setSlow(true)
    w.placed.set('p', 'h')
    await w.runner.look()
    // Old Mac has not applied the dropped spec: Home Mac is not named yet, and the leader holds it too.
    expect(w.runner.namesOn('p', 'h')).toBe(false)
    expect(w.applied.get('h')!.has('p')).toBe(false)
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.runner.elsewhere('p')).toMatch(/waits for Old Mac to confirm it stopped there, then starts on Home Mac/)
    w.applyNow('a')
    w.setSlow(false)
    await w.runner.look()
    expect(w.runner.namesOn('p', 'h')).toBe(true)
    await w.runner.look()
    expect(w.applied.get('h')!.has('p')).toBe(true)
    expect(w.applied.get('a')!.has('p')).toBe(false)
    expect(w.order.slice(-2)).toEqual(['a stops p', 'h starts p'])
    expect(w.overlaps).toEqual([])
  })

  it('a plugin whose sign-in changed on its machine, the experiment turned off: it waits for that machine to confirm, then says why it stays off', async () => {
    const w = world(['p'])
    w.placed.set('p', 'a')
    await w.runner.look(); await w.runner.look()
    expect(w.runner.heldOn('p')).toBe('a')
    noteBackendWroteSecret('p', 'a', w.home)
    w.setSlow(true)
    w.placed.delete('p')
    await w.runner.look()
    expect(w.runner.elsewhere('p')).toMatch(/waits for Old Mac to confirm it stopped there/)
    // The runner is told to stay while a machine owes its confirmation (the experiment turned off keeps it alive for this).
    expect(w.runner.pending()).toBe(true)
    w.applyNow('a')
    w.tick(30_000)
    await w.runner.look()
    expect(w.runner.pending()).toBe(false)
    expect(w.runner.elsewhere('p')).toMatch(/^Its sign-in changed on a while it ran there/)
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.overlaps).toEqual([])
  })

  it('a machine whose Walnut is too old to run it: the plugin stays stopped here (never two runners) and the words say to update', async () => {
    const w = world(['p'], ['h'])
    w.placed.set('p', 'h')
    await w.runner.look(); await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.runner.elsewhere('p')).toMatch(/^Placed on Home Mac: it waits for that machine to start it/)
    // Not too old yet: it may still start.
    expect(w.runner.tooOldOn('p')).toBeNull()
    w.tick(120_000)
    await w.runner.look()
    // The row reads this fact: it never says "Starting on" for a machine that never will (review round 4, Sol 2).
    expect(w.runner.tooOldOn('p')).toBe('h')
    expect(w.runner.elsewhere('p')).toMatch(/Walnut there is too old to run a plugin with its own sign-in: update Walnut on Home Mac/)
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.overlaps).toEqual([])
    // Picked back on the leader: it runs here again once the old machine is not told to run it (it never ran it).
    w.placed.delete('p')
    await w.runner.look()
    expect(w.overlaps).toEqual([])
  })

  it('a built-in plugin on a machine too old to run it keeps running on the leader, as in phase 1', async () => {
    const w = world([], ['h'])
    w.placed.set('p', 'h')
    await w.runner.look(); await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(true)
    expect(w.runner.heldOn('p')).toBeNull()
  })

  it('a built-in plugin is not held back: the leader runs it as soon as its host no longer names it, as before', async () => {
    const w = world([])
    w.placed.set('p', 'h')
    await w.runner.look(); await w.runner.look()
    expect(w.runner.heldOn('p')).toBe('h')
    w.setSlow(true)
    w.placed.delete('p')
    await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(true)
    expect(w.runner.namesOn('p', 'h')).toBe(true)
  })
})
