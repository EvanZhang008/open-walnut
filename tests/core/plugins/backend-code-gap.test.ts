/**
 * An installed plugin must never end up running nowhere (src/core/plugins/backend-handover-gate.ts,
 * backend-placement.ts codeHeldOn, runs-on-view.ts):
 *   before the pick, a machine whose replica says it does not hold the plugin's code is greyed with the
 *   reason (an older replica that does not say reads as unknown, never as missing);
 *   after it, a machine that still cannot run it (code missing, a load error) or does not answer for the
 *   lease hands the plugin back to this server, which runs it again once that machine confirms it
 *   stopped (or its lease ran out), and the row says why;
 *   a machine out of reach stops an installed plugin by itself at the lease, and this server runs it
 *   only after the lease and its margin, so the two never overlap at any sample.
 * Fake hosts and plugins only.
 */
import { describe, expect, it } from 'vitest'
import { codeHeldOn, codeMissingWords, type BackendHostView } from '../../../src/core/plugins/backend-placement.js'
import { INSTALLED_PLUGIN_LEASE_MS, INSTALLED_PLUGIN_LEASE_SLACK_MS } from '../../../src/lib/plugin-backend-names.js'
import { world } from './backend-handover-world.js'

const view = (server: unknown, over: Partial<BackendHostView> = {}): BackendHostView =>
  ({ phase: 'running', program: 'replica', lastReportAt: Date.now(), server, ...over }) as BackendHostView

describe('codeHeldOn: what a machine says of the code it holds', () => {
  it('true or false only when a fresh replica report lists installed plugins; unknown for everything else', () => {
    expect(codeHeldOn(view({ installedPlugins: ['p'] }), 'p')).toBe(true)
    expect(codeHeldOn(view({ installedPlugins: ['q'] }), 'p')).toBe(false)
    expect(codeHeldOn(view({ installedPlugins: [] }), 'p')).toBe(false)
    // An older replica sends no such field: unknown, never missing.
    expect(codeHeldOn(view({ pluginBackends: {} }), 'p')).toBeNull()
    expect(codeHeldOn(view(null), 'p')).toBeNull()
    expect(codeHeldOn(undefined, 'p')).toBeNull()
    // A report that no longer stands (the replica is not answering), or a program that is not the replica, says nothing.
    expect(codeHeldOn(view({ installedPlugins: [] }, { phase: 'checking', lastReportAt: Date.now() - 10 * 60_000 }), 'p')).toBeNull()
    expect(codeHeldOn(view({ installedPlugins: [] }, { program: 'fallback' }), 'p')).toBeNull()
  })

  it('the words name the machine', () => {
    expect(codeMissingWords('Home Mac')).toBe('Its code is not on Home Mac')
  })
})

describe('after the pick: a machine that cannot run the plugin hands it back', () => {
  async function pickAndSettle(w: ReturnType<typeof world>) {
    w.placed.set('p', 'h')
    for (let i = 0; i < 4; i++) { await w.runner.look(); w.tick() }
  }

  it('code missing there: it runs here again once that machine confirms it stopped, and says why', async () => {
    const w = world(['p'], [], { installed: { h: [] }, blocked: ['h:p'] })
    await pickAndSettle(w)
    expect(w.runner.fellBack('p')).toEqual({ host: 'h', why: 'Its code is not on Home Mac', kind: 'code' })
    expect(w.leaderRuns.has('p')).toBe(true)
    expect(w.applied.get('h')!.has('p')).toBe(false)
    expect(w.runner.elsewhere('p')).toBeNull()
    // The leader stopped first, then it was named there, then dropped again, and only then run here.
    expect(w.order).toEqual(['leader stops p', 'h starts p', 'h stops p', 'leader starts p'])
    expect(w.overlaps).toEqual([])
  })

  it('an older replica that does not say what code it holds: the same fallback, from its own report of the load', async () => {
    const w = world(['p'], [], { blocked: ['h:p'] })
    await pickAndSettle(w)
    expect(w.runner.fellBack('p')?.host).toBe('h')
    expect(w.runner.fellBack('p')?.why).toMatch(/Home Mac/)
    expect(w.leaderRuns.has('p')).toBe(true)
    expect(w.overlaps).toEqual([])
  })

  it('picked again, it is tried on that machine once more (stop here first, never two at once)', async () => {
    const w = world(['p'], [], { blocked: ['h:p'] })
    await pickAndSettle(w)
    expect(w.leaderRuns.has('p')).toBe(true)
    w.runner.retry('p')
    expect(w.runner.fellBack('p')).toBeNull()
    // The row says it is trying that machine again, until something is confirmed (review round 4, Sol 4).
    expect(w.runner.tryingOn('p')).toBe('h')
    for (let i = 0; i < 4; i++) { await w.runner.look(); w.tick() }
    // It fell back again: that is a confirmed state, so nothing is "being tried" any more.
    expect(w.runner.tryingOn('p')).toBeNull()
    expect(w.order.slice(-4)).toEqual(['leader stops p', 'h starts p', 'h stops p', 'leader starts p'])
    expect(w.overlaps).toEqual([])
  })

  it('a machine that loads it keeps it: nothing falls back', async () => {
    const w = world(['p'], [], { installed: { h: ['p'] } })
    await pickAndSettle(w)
    expect(w.runner.fellBack('p')).toBeNull()
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.applied.get('h')!.has('p')).toBe(true)
    expect(w.overlaps).toEqual([])
  })
})

describe('a machine the leader cannot reach (the lease)', () => {
  const LEASE = INSTALLED_PLUGIN_LEASE_MS
  const MARGIN = INSTALLED_PLUGIN_LEASE_SLACK_MS

  it('the machine stops it by itself first, this server runs it only after the lease and its margin: no overlap at any sample, then it runs here with the reason', async () => {
    const w = world(['p'])
    w.placed.set('p', 'h')
    for (let i = 0; i < 4; i++) { await w.runner.look(); w.tick() }
    expect(w.applied.get('h')!.has('p')).toBe(true)
    expect(w.leaderRuns.has('p')).toBe(false)
    w.cutOff('h')
    const samples: Array<{ at: number; host: boolean; leader: boolean }> = []
    let leaderStartedAt = -1
    let hostStoppedAt = -1
    for (let at = 5_000; at <= LEASE + MARGIN + 30_000; at += 5_000) {
      w.tick(5_000)
      await w.runner.look()
      const host = w.applied.get('h')!.has('p')
      const leader = w.leaderRuns.has('p')
      samples.push({ at, host, leader })
      if (!host && hostStoppedAt < 0) hostStoppedAt = at
      if (leader && leaderStartedAt < 0) leaderStartedAt = at
    }
    expect(samples.filter((s) => s.host && s.leader)).toEqual([])
    // Nothing ran anywhere for a while is allowed; running on two machines never is.
    expect(hostStoppedAt).toBeGreaterThan(LEASE)
    expect(leaderStartedAt).toBeGreaterThanOrEqual(hostStoppedAt)
    expect(leaderStartedAt).toBeGreaterThanOrEqual(LEASE + MARGIN)
    expect(w.overlaps).toEqual([])
    expect(w.runner.fellBack('p')).toEqual({ host: 'h', why: 'Home Mac did not answer for 2 minutes', kind: 'silent' })
    expect(w.runner.elsewhere('p')).toBeNull()
  })

  it('back after this server took it: the machine stays stopped (its spec no longer names the plugin) and this server keeps running it', async () => {
    const w = world(['p'])
    w.placed.set('p', 'h')
    for (let i = 0; i < 4; i++) { await w.runner.look(); w.tick() }
    w.cutOff('h')
    for (let at = 5_000; at <= LEASE + MARGIN + 30_000; at += 5_000) { w.tick(5_000); await w.runner.look() }
    expect(w.leaderRuns.has('p')).toBe(true)
    w.reconnect('h')
    await w.runner.look()
    w.applySpec('h')
    await w.runner.look()
    expect(w.applied.get('h')!.has('p')).toBe(false)
    expect(w.leaderRuns.has('p')).toBe(true)
    expect(w.overlaps).toEqual([])
    // Picked again, it goes to that machine once more: stopped here first.
    w.runner.retry('p')
    for (let i = 0; i < 4; i++) { await w.runner.look(); w.tick() }
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.applied.get('h')!.has('p')).toBe(true)
    // It runs there: confirmed, so it is no longer "being tried".
    expect(w.runner.tryingOn('p')).toBeNull()
    expect(w.overlaps).toEqual([])
  })

  it('back before this server took it: the machine starts it again from the spec that still names it, this server never ran it', async () => {
    const w = world(['p'])
    w.placed.set('p', 'h')
    for (let i = 0; i < 4; i++) { await w.runner.look(); w.tick() }
    w.cutOff('h')
    for (let at = 5_000; at <= LEASE + 10_000; at += 5_000) { w.tick(5_000); await w.runner.look() }
    expect(w.applied.get('h')!.has('p')).toBe(false)
    expect(w.leaderRuns.has('p')).toBe(false)
    w.reconnect('h')
    await w.runner.look()
    w.applySpec('h')
    await w.runner.look()
    expect(w.applied.get('h')!.has('p')).toBe(true)
    expect(w.leaderRuns.has('p')).toBe(false)
    expect(w.runner.fellBack('p')).toBeNull()
    expect(w.overlaps).toEqual([])
  })

  it('a built-in plugin keeps phase 1\'s rule: the lease does not apply to it', async () => {
    const w = world([])
    w.placed.set('p', 'h')
    for (let i = 0; i < 4; i++) { await w.runner.look(); w.tick() }
    w.cutOff('h')
    for (let at = 5_000; at <= LEASE + MARGIN + 30_000; at += 5_000) { w.tick(5_000); await w.runner.look() }
    expect(w.runner.fellBack('p')).toBeNull()
    expect(w.applied.get('h')!.has('p')).toBe(true)
  })
})
