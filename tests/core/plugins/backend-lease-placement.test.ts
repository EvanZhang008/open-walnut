/**
 * A built-in plugin on a leader that counts with the solo send ledger is placed only on a machine whose Walnut reports it stops such a
 * plugin at its lease (backend-placement.ts leaseHonouredOn): a machine with no report, an older build, or one downgraded after the
 * placement gets none, however the placement was made (a pick in the route, config.yaml, PUT /api/config, Automatic: backendPlaceOf is
 * the one rule), and the plugin is never running on both sides. Fake hosts, a fake host link and fake plugins only.
 */
import { describe, expect, it } from 'vitest'
import { asksPlacementOn, backendPlaceOf, strictPlacementRefused, type BackendHostView } from '../../../src/core/plugins/backend-placement.js'
import { placesOf } from '../../../src/core/plugins/backend-places.js'
import { world } from './backend-handover-world.js'

const base = { experimentOn: true as const, formerLeader: 'a', placeable: true, placeableOwn: true }

describe('the one rule of where a plugin is placed', () => {
  it('a machine that may not run it for want of a lease is placed on by no way: a pick of the machine that led before, a pick of another machine, Automatic', () => {
    const refused = (host: string) => host === 'a' || host === 'h'
    expect(backendPlaceOf('p', { ...base, runOn: 'a', leaseRefused: refused }).host).toBeNull()
    expect(backendPlaceOf('p', { ...base, runOn: 'h', leaseRefused: refused }).host).toBeNull()
    expect(backendPlaceOf('p', { ...base, runOn: '', automatic: 'a', leaseRefused: refused }).host).toBeNull()
    // A machine that stops it at its lease is placed on as before.
    expect(backendPlaceOf('p', { ...base, runOn: 'h', leaseRefused: (h) => h === 'a' })).toMatchObject({ host: 'h', mode: 'own' })
    expect(backendPlaceOf('p', { ...base, runOn: 'a', leaseRefused: () => false })).toMatchObject({ host: 'a', mode: 'home' })
    expect(backendPlaceOf('p', { ...base, runOn: '', automatic: 'a' })).toMatchObject({ host: 'a', automatic: true })
  })

  it('the config and Automatic go through the same question (placesOf asks it for each plugin and machine)', () => {
    const asked: string[] = []
    const places = placesOf(
      { experimental: { plugin_backend_on_host: true }, plugin_jobs: { p: { run_on: 'h' }, q: { run_on: 'a' } }, hosts: { a: {}, h: {} } },
      { placeable: () => true, formerLeader: () => 'a', automatic: new Map([['r', 'a']]), leaseRefusedOn: (id, host) => { asked.push(`${id}@${host}`); return id === 'p' || id === 'r' } },
    )
    expect([...places.keys()]).toEqual(['q'])
    expect(asked.sort()).toEqual(['p@h', 'q@a', 'r@a'])
  })
})

describe('the runner places a built-in plugin only where the lease is honoured', () => {
  it('a machine that reports the bit runs it; the leader stops first and never runs it too', async () => {
    const w = world(['p'], [], { checkLease: true })
    await w.runner.look()
    w.placed.set('p', 'h')
    await w.runner.look(); await w.runner.look()
    expect(w.applied.get('h')!.has('p')).toBe(true)
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.overlaps).toEqual([])
  })

  it('a machine with no report standing is not named it, and the leader goes on running it', async () => {
    const w = world(['p'], [], { checkLease: true })
    w.cutOff('h')
    w.placed.set('p', 'h')
    await w.runner.look(); await w.runner.look()
    expect(w.specOf('h').has('p')).toBe(false)
    expect(w.applied.get('h')!.has('p')).toBe(false)
    expect(w.leaderRuns.has('p')).toBe(true)
    // Its report arrives and says the lease is honoured: it moves there, stopped here first.
    w.reconnect('h')
    await w.runner.look(); await w.runner.look()
    expect(w.applied.get('h')!.has('p')).toBe(true)
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.overlaps).toEqual([])
  })

  it('an older build that reports without the bit is never named it', async () => {
    const w = world(['p'], [], { checkLease: true, noLease: ['h'] })
    w.placed.set('p', 'h')
    await w.runner.look(); await w.runner.look()
    expect(w.applied.get('h')!.has('p')).toBe(false)
    expect(w.leaderRuns.has('p')).toBe(true)
    expect(w.overlaps).toEqual([])
  })

  // Review round 1, finding 3: a build from before the placement ask starts a plugin its lease stopped again from the spec it kept,
  // so no plugin whose handover never overlaps goes to it, whatever the leader counts with.
  it('a plugin the person installed is never named to a build that does not ask before it starts one again; once that machine says so, it moves there', async () => {
    const w = world(['p'], [], { noAsk: ['h'] })
    w.placed.set('p', 'h')
    await w.runner.look(); await w.runner.look()
    expect(w.specOf('h').has('p')).toBe(false)
    expect(w.applied.get('h')!.has('p')).toBe(false)
    expect(w.leaderRuns.has('p')).toBe(true)
    w.upgrade('h')
    w.tick()
    await w.runner.look(); await w.runner.look()
    expect(w.applied.get('h')!.has('p')).toBe(true)
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.overlaps).toEqual([])
  })

  it('a machine downgraded after the placement: the plugin returns to the leader, only after that machine stopped it, never on both sides', async () => {
    const w = world(['p'], [], { checkLease: true })
    w.placed.set('p', 'h')
    await w.runner.look(); await w.runner.look()
    expect(w.applied.get('h')!.has('p')).toBe(true)
    expect(w.leaderRuns.has('p')).toBe(false)
    // Its Walnut is replaced by an older build: it reports, without the bit. The spec that no longer names the plugin is slow to arrive.
    w.downgrade('h')
    w.setSlow(true)
    await w.runner.look()
    expect(w.specOf('h').has('p')).toBe(false)
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.runner.elsewhere('p')).toMatch(/waits for Home Mac to confirm it stopped there/)
    // It applies the spec that dropped the plugin and reports: confirmed, and only then the leader runs it again.
    w.tick()
    w.applyNow('h')
    await w.runner.look()
    expect(w.applied.get('h')!.has('p')).toBe(false)
    expect(w.leaderRuns.has('p')).toBe(true)
    expect(w.order.slice(-2)).toEqual(['h stops p', 'leader starts p'])
    expect(w.overlaps).toEqual([])
  })
})

describe('what a machine\'s report says it can hand over', () => {
  const view = (server: Record<string, unknown> | null, phase = 'running'): BackendHostView => ({ phase, program: 'replica', lastReportAt: Date.now(), server })
  it('asks before it starts one again: said, not said by a build that runs placed plugins, unknown without a report or from a build older still', () => {
    expect(asksPlacementOn(view({ pluginBackendsApplied: [], pluginBackendsAsksPlacement: true }))).toBe(true)
    expect(asksPlacementOn(view({ pluginBackendsApplied: [] }))).toBe(false)
    expect(asksPlacementOn(view({ pluginBackends: {} }))).toBeNull()
    expect(asksPlacementOn(view(null, 'error'))).toBeNull()
    expect(asksPlacementOn(undefined)).toBeNull()
  })
  it('kept off: a build that does not ask, for every strict plugin; a built-in one on a solo leader also until the lease is said', () => {
    const current = view({ pluginBackendsApplied: [], pluginBackendsLeasesBuiltins: true, pluginBackendsAsksPlacement: true })
    const noAsk = view({ pluginBackendsApplied: [], pluginBackendsLeasesBuiltins: true })
    expect(strictPlacementRefused(current, { leaseNeeded: true })).toBe(false)
    expect(strictPlacementRefused(noAsk, { leaseNeeded: false })).toBe(true)
    expect(strictPlacementRefused(noAsk, { leaseNeeded: true, known: true })).toBe(true)
    // No report: a built-in one waits (the leader keeps it), an installed one is placed as before; neither is said to lack it.
    expect(strictPlacementRefused(undefined, { leaseNeeded: true })).toBe(true)
    expect(strictPlacementRefused(undefined, { leaseNeeded: false })).toBe(false)
    expect(strictPlacementRefused(undefined, { leaseNeeded: true, known: true })).toBe(false)
  })
})
