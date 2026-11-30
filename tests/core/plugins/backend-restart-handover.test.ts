/**
 * A handover that waits for a machine to confirm it stopped an installed plugin survives what loses the
 * leader's memory (review of 2026-11-30, finding 2): the leader's restart, and the experiment turned off
 * and on again while its runner lingers. The machines named the plugin are in the durable record
 * (plugins/backend-record.ts `named`) until each confirms, and the loader holds the plugin at boot while
 * one does not (backend-runner.ts holdPlacedBackendsAtBoot), so it never runs here, or on the next machine,
 * while the first may still run it. Fake machines, a fake clock; the record is the real file.
 */
import { describe, expect, it } from 'vitest'
import { backendNamedUnconfirmed, backendPlacedEver, backendRecordNamesAny, backendRecordOf, noteBackendHeld, noteBackendNamed, noteBackendStopConfirmed, noteBackendWroteSecret } from '../../../src/core/plugins/backend-record.js'
import { world } from './backend-handover-world.js'

describe('a handover mid-flight and the leader\'s memory', () => {
  it('Home Mac -> the leader, then the leader restarts before Home Mac confirmed: it is still not run here until Home Mac confirms', async () => {
    const w = world(['p'])
    w.placed.set('p', 'h')
    await w.runner.look(); await w.runner.look()
    expect(w.applied.get('h')!.has('p')).toBe(true)
    expect(backendNamedUnconfirmed(w.home).get('p')).toEqual(['h'])
    // Picked back here: Home Mac's spec drops it, but its replica is slow to apply.
    w.setSlow(true)
    w.placed.delete('p')
    await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(false)

    w.restart()
    // The new runner knows nothing but the record: the loader holds the plugin at boot, and the gate waits.
    expect(w.leaderRuns.has('p')).toBe(false)
    await w.runner.look()
    w.tick()
    await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.applied.get('h')!.has('p')).toBe(true)
    expect(w.overlaps).toEqual([])
    // Home Mac applies the spec that dropped it and reports: only now it runs here.
    w.setSlow(false)
    w.applyNow('h')
    await w.runner.look()
    w.tick()
    await w.runner.look()
    expect(w.applied.get('h')!.has('p')).toBe(false)
    expect(w.leaderRuns.has('p')).toBe(true)
    expect(backendNamedUnconfirmed(w.home).size).toBe(0)
    expect(w.overlaps).toEqual([])
  })

  it('the experiment turned off and on again while the runner waits: the new runner waits for the same machine', async () => {
    const w = world(['p'])
    w.placed.set('p', 'h')
    await w.runner.look(); await w.runner.look()
    w.setSlow(true)
    w.placed.delete('p')
    await w.runner.look()
    expect(w.runner.pending()).toBe(true)
    w.replaceRunner()
    await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.runner.pending()).toBe(true)
    w.setSlow(false)
    w.applyNow('h')
    await w.runner.look()
    w.tick()
    await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(true)
    expect(w.overlaps).toEqual([])
  })

  it('Old Mac -> Home Mac, the leader restarts while Old Mac has not confirmed: Home Mac is not named until it does', async () => {
    const w = world(['p'])
    w.placed.set('p', 'a')
    await w.runner.look(); await w.runner.look()
    w.setSlow(true)
    w.placed.set('p', 'h')
    await w.runner.look()
    expect(w.runner.namesOn('p', 'h')).toBe(false)
    w.restart()
    await w.runner.look()
    w.tick()
    await w.runner.look()
    expect(w.runner.namesOn('p', 'h')).toBe(false)
    expect(w.applied.get('h')!.has('p')).toBe(false)
    w.setSlow(false)
    w.applyNow('a')
    await w.runner.look()
    w.tick()
    await w.runner.look()
    await w.runner.look()
    expect(w.applied.get('a')!.has('p')).toBe(false)
    expect(w.applied.get('h')!.has('p')).toBe(true)
    expect(w.overlaps).toEqual([])
  })

  it('a machine that confirmed is forgotten for good: a restart then holds nothing', async () => {
    const w = world(['p'])
    w.placed.set('p', 'h')
    await w.runner.look(); await w.runner.look()
    w.placed.delete('p')
    await w.runner.look(); w.tick(); await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(true)
    expect(backendNamedUnconfirmed(w.home).size).toBe(0)
    w.restart()
    expect(w.leaderRuns.has('p')).toBe(true)
    await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(true)
  })

  // Review round 3, N8: the record entry a handover made does not outlive the handover.
  it('a full round trip leaves no record entry, so with the experiment off the settle-only routes are not kept', async () => {
    const w = world(['p'])
    w.placed.set('p', 'h')
    await w.runner.look(); await w.runner.look()
    // While it runs there, the record says so.
    expect(backendPlacedEver('p', w.home)).toBe(true)
    w.placed.delete('p')
    await w.runner.look(); w.tick(); await w.runner.look()
    expect(w.leaderRuns.has('p')).toBe(true)
    expect(backendRecordOf('p', w.home)).toBeNull()
    expect(backendPlacedEver('p', w.home)).toBe(false)
    // The runner turns the settle-only routes on only while the record names any plugin (backend-runner.ts keepSettles).
    expect(backendRecordNamesAny(w.home)).toBe(false)
  })

  it('a hold (a credential written on the machine) is never forgotten by a confirmed stop', () => {
    const w = world(['p'])
    noteBackendHeld('p', 'h', w.home)
    noteBackendNamed('p', 'h', w.home)
    noteBackendWroteSecret('p', 'h', w.home)
    noteBackendStopConfirmed('p', 'h', w.home, { forget: true })
    expect(backendRecordOf('p', w.home)).toMatchObject({ host: 'h', wroteSecretAt: expect.any(String) })
  })

  it('a machine that did not answer for the lease is counted stopped, but the record keeps its host so its late reports can still settle', () => {
    const w = world(['p'])
    noteBackendNamed('p', 'h', w.home)
    noteBackendStopConfirmed('p', 'h', w.home)
    expect(backendRecordOf('p', w.home)).toMatchObject({ host: 'h' })
  })

  it('placed on another machine while the first still owes its confirmation: the record keeps naming the first', () => {
    const w = world(['p'])
    noteBackendNamed('p', 'a', w.home)
    noteBackendHeld('p', 'h', w.home)
    expect(backendNamedUnconfirmed(w.home).get('p')).toEqual(['a'])
  })
})
