/**
 * The launcher's facts follow the host after hello (2026-12-16: host_get said probation with the old
 * good build 30 minutes after both hosts' launchers committed the new one, until the link happened to
 * reconnect). watchLauncherFacts sends each change once, never an unchanged read, and null for
 * facts that went away. No timer runs: the clock is a stand-in and check() is called by hand.
 */
import { describe, expect, it } from 'vitest'
import { watchLauncherFacts, type LauncherFacts } from '../../src/providers/service-launcher-beat.js'

const probation: LauncherFacts = { current: '/v/new/walnut', good: '/v/old/walnut', phase: 'probation', since: 100, build: 'new', goodBuild: 'old' }
const committed: LauncherFacts = { ...probation, good: '/v/new/walnut', goodBuild: 'new', phase: 'committed', since: 1000 }

function rig(first: LauncherFacts | null) {
  let now: LauncherFacts | null = first
  const sent: Array<LauncherFacts | null> = []
  let tick: (() => void) | null = null
  let cleared = false
  const watch = watchLauncherFacts({
    read: () => now,
    send: (f) => sent.push(f),
    everyMs: 5,
    setInterval: (fn) => { tick = fn; return 1 },
    clearInterval: () => { cleared = true },
  })
  return { set: (f: LauncherFacts | null) => { now = f }, sent, tick: () => tick!(), watch, cleared: () => cleared }
}

describe('watchLauncherFacts', () => {
  it('sends the commit after hello once, and nothing while the facts stay the same', () => {
    const r = rig(probation)
    r.tick(); r.tick()
    expect(r.sent).toEqual([])
    r.set(committed)
    r.tick(); r.tick()
    expect(r.sent).toEqual([committed])
  })

  it('every kind of change goes: phase, good build, a put-back, the good version\'s roles, a role fallback', () => {
    const r = rig(probation)
    const steps: LauncherFacts[] = [
      { ...probation, phase: 'trial' },
      { ...probation, goodBuild: 'other' },
      { ...probation, rollback: { at: 5, from: '/v/bad/walnut', to: '/v/old/walnut', reason: 'it crashed' } },
      { ...probation, goodRoles: ['replica'] },
      { ...probation, roleFallback: { role: 'replica', home: '/h', exe: '/v/new/walnut', at: 7, why: 'no door' } },
    ]
    for (const s of steps) { r.set(s); r.watch.check() }
    expect(r.sent).toEqual(steps)
  })

  it('facts that went away are sent as null, once; their return is sent', () => {
    const r = rig(probation)
    r.set(null); r.tick(); r.tick()
    expect(r.sent).toEqual([null])
    r.set(probation); r.tick()
    expect(r.sent).toEqual([null, probation])
  })

  it('no facts at the start (the beat reads them after the first hello): their first read is sent', () => {
    const r = rig(null)
    r.set(committed); r.tick()
    expect(r.sent).toEqual([committed])
  })

  it('a send that throws does not stop the watch; stop clears the clock', () => {
    let now: LauncherFacts = probation
    const sent: Array<LauncherFacts | null> = []
    let throwing = true
    const w = watchLauncherFacts({ read: () => now, send: (f) => { if (throwing) throw new Error('socket closed'); sent.push(f) }, setInterval: () => 1, clearInterval: () => {} })
    now = committed; w.check()
    throwing = false
    now = { ...committed, since: 2000 }; w.check()
    expect(sent).toEqual([now])
    const r = rig(probation)
    r.watch.stop()
    expect(r.cleared()).toBe(true)
  })
})
