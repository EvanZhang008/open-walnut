/**
 * A plugin whose handover never overlaps loads on this machine only on the leader's yes given to this process
 * (src/replica/plugin-lease.ts): the spec its daemon kept may be from before a cut the leader has since acted on, and
 * nothing in the spec tells. The real module (replica/plugin-backends.ts) and the real lease (replica/leader-lease.ts),
 * with a link to the daemon whose view may not be there yet at the server's first look (server.ts looks at once at its
 * start; review round 2, finding 1). Fake plugins, a fake link and a fake leader.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { startHostPluginBackends } from '../../src/replica/plugin-backends.js'
import { createLeaderLease } from '../../src/replica/leader-lease.js'
import type { FollowerLink } from '../../src/core/link/follower-link.js'
import { PLACEMENT_ASK_EVERY_MS, RELINK_SETTLE_MS } from '../../src/lib/plugin-backend-names.js'

const SECOND = 1_000
let root = ''
beforeEach(() => { root = fs.mkdtempSync(path.join(os.tmpdir(), 'plugin-lease-first-')) })
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

/**
 * A machine whose daemon heard the leader just now and kept a spec naming `own` (installed plugins, signing in here).
 * `viewAtStart` false: the server's link to its daemon has no view at its first look. `answer`: the leader's word on the
 * placement ask (null: an older leader with no such ask).
 */
function machine(o: { viewAtStart: boolean; answer: (id: string) => boolean | null; own?: string[] }) {
  const t = { now: 1_700_000_000_000 }
  const s = { ready: o.viewAtStart, own: o.own ?? ['p'], asked: [] as string[], running: new Set<string>() }
  const listeners: Array<() => void> = []
  const link = {
    view: () => (s.ready ? { at: t.now, view: { holder: 'primary', backup: false, primaryConnected: true, primaryHeardAgoMs: 0, heardSinceBoot: true, takeoverMs: 60_000, quietMs: 30_000, settings: {}, walnutId: 'w', home: '/h', epoch: 1, bridge: { connected: false, companion: null } } } : null),
    on: (_e: string, cb: () => void) => { listeners.push(cb); return () => {} },
  } as unknown as Pick<FollowerLink, 'view' | 'on'>
  const lease = createLeaderLease(link, () => t.now)
  const r = startHostPluginBackends({
    walnutId: 'w', named: () => [], ownNamed: () => (s.ready ? s.own : undefined), settings: () => undefined, credentialKeys: () => [],
    load: async (req) => { s.running = new Set(req.only) }, unload: async () => { s.running.clear() },
    records: () => [...s.running].map((id) => ({ id, state: 'active' })), seed: () => {}, wroteSecret: async () => false,
    findHome: async () => ({ why: 'none' }), builtin: async () => false, ownCodeDir: async (id) => path.join(root, id), ownHome: () => root,
    log: () => {}, tickMs: 3_600_000, linked: lease.heard, heardAt: lease.heardAt, viewSeq: lease.viewSeq,
    askPlaced: async (id) => { s.asked.push(id); return o.answer(id) },
    clock: () => t.now, wall: () => t.now,
  })
  /** A new view of the daemon comes (the first one when there was none). */
  const view = async () => { s.ready = true; for (const cb of listeners) cb(); await r.look() }
  const pass = async (ms: number) => { for (let at = 0; at < ms; at += 5 * SECOND) { t.now += 5 * SECOND; await view() } }
  return { r, s, t, view, pass }
}

describe('the server\'s first look, with the leader heard and a spec from before', () => {
  it('a view at the first look: it asks, and the leader\'s no keeps the plugin stopped', async () => {
    const m = machine({ viewAtStart: true, answer: () => false })
    await m.r.look()
    await m.pass(25 * SECOND)
    expect(m.s.asked).toContain('p')
    expect(m.s.running.has('p')).toBe(false)
    await m.r.stop()
  })

  it('no view at the first look: once the view comes it asks, and the leader\'s no keeps the plugin stopped', async () => {
    const m = machine({ viewAtStart: false, answer: () => false })
    await m.r.look()
    await m.view()
    await m.pass(25 * SECOND)
    expect(m.s.asked).toContain('p')
    expect(m.s.running.has('p')).toBe(false)
    await m.r.stop()
  })

  it('no view at the first look, the leader still places it here: its yes starts it at once', async () => {
    const m = machine({ viewAtStart: false, answer: () => true })
    await m.r.look()
    await m.view()
    await m.r.look()
    expect(m.s.running.has('p')).toBe(true)
    await m.r.stop()
  })

  it('an older leader that cannot be asked: two answers saying so, then RELINK_SETTLE_MS as before; one placed later the same way', async () => {
    const m = machine({ viewAtStart: false, answer: () => null })
    await m.r.look()
    await m.view()
    expect(m.s.running.has('p')).toBe(false)
    await m.pass(PLACEMENT_ASK_EVERY_MS + RELINK_SETTLE_MS + 10 * SECOND)
    expect(m.s.running.has('p')).toBe(true)
    expect(m.s.asked).toEqual(['p', 'p'])
    // One placed here later is asked about again (a leader may have been updated since), and settles the same way; the
    // one that runs keeps running.
    m.s.own = ['p', 'q']
    await m.view()
    expect(m.s.running.has('q')).toBe(false)
    expect(m.s.running.has('p')).toBe(true)
    await m.pass(PLACEMENT_ASK_EVERY_MS + RELINK_SETTLE_MS + 10 * SECOND)
    expect([...m.s.running].sort()).toEqual(['p', 'q'])
    expect(m.s.asked).toEqual(['p', 'p', 'q', 'q'])
    await m.r.stop()
  })

  // Review round 3, finding 1: a leader that has just started answers 404 before its placement ask is set up (its runner
  // starts after its plugins load). One such answer is no proof of an older leader: the machine asks again.
  for (const answer of [false, true]) {
    it(`a leader still starting answers 404 first, then ${answer ? 'yes' : 'no'}: the machine asks again and waits for that word`, async () => {
      let calls = 0
      const m = machine({ viewAtStart: true, answer: () => (calls++ === 0 ? null : answer) })
      await m.r.look()
      expect(m.s.asked).toEqual(['p'])
      await m.pass(RELINK_SETTLE_MS + 30 * SECOND)
      expect(m.s.asked.length).toBeGreaterThanOrEqual(2)
      expect(m.s.running.has('p')).toBe(answer)
      await m.r.stop()
    })
  }
})

describe('later in the same process', () => {
  it('a plugin newly placed here waits for the leader\'s yes, asked at once (no wait for the last ask\'s round)', async () => {
    const m = machine({ viewAtStart: true, answer: () => true })
    await m.r.look()
    await m.r.look()
    expect(m.s.running.has('p')).toBe(true)
    m.s.own = ['p', 'q']
    await m.view()
    await m.r.look()
    expect(m.s.asked.filter((id) => id === 'q')).toHaveLength(1)
    expect([...m.s.running].sort()).toEqual(['p', 'q'])
    await m.r.stop()
  })

  it('a yes is spent once the spec drops the plugin: named here again, it asks again first', async () => {
    let yes = true
    const m = machine({ viewAtStart: true, answer: () => yes })
    await m.r.look()
    await m.r.look()
    expect(m.s.running.has('p')).toBe(true)
    m.s.own = []
    await m.view()
    expect(m.s.running.has('p')).toBe(false)
    // Its spec names it again, but the leader runs it itself now (a spec it no longer stands by): it stays stopped.
    yes = false
    m.s.own = ['p']
    await m.pass(20 * SECOND)
    expect(m.s.running.has('p')).toBe(false)
    expect(m.s.asked.filter((id) => id === 'p').length).toBeGreaterThanOrEqual(2)
    await m.r.stop()
  })
})
