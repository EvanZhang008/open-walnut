/**
 * The calls of a session on the companion's own machine around the moment its primary goes, on a REAL process
 * manager (src/providers/unled-calls-core.ts):
 *
 *   test as the primary ==trusted WS==> process manager <==bridge== test as the companion, which is that machine's
 *   own Walnut server ('leader.witness' with ownServer) and leads only when a case says so
 *
 * Pinned:
 *   - a write at a primary that goes silent ends "it may have run" and is never asked of the companion as well;
 *     a read is asked of it. A primary heard again meanwhile is waited for;
 *   - a restart the primary announced is waited out: no write goes to the companion meanwhile;
 *   - a message held while nobody led goes on once the companion leads, tried again while its target's host is
 *     not reached, under the one message id, and leaves the journal;
 *   - what no wait changes is said at once, not at the end of the wait.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { BUN, cmd, nextFrameId, sleep, waitFor } from '../helpers/follower-twin-rig.js'
import { FAR, HOME, SID, TASK, WALNUT, closeOwnMachines, notLeading, openOwnMachines, ownMachine, type Call } from '../helpers/own-machine-rig.js'
import { ASK_AGAIN_WORDS } from '../../src/providers/unled-calls-core.js'
import { MAC_DRAINS } from '../../src/core/offline-merge/apply-v2.js'

describe.skipIf(!BUN)('a call on the companion\'s own machine while its primary goes (real process manager)', () => {
  beforeAll(openOwnMachines)
  afterAll(closeOwnMachines, 60_000)

  it('a write at a primary that went silent may have run there, and is asked of nobody else; a read is asked of the companion', async () => {
    const r = await ownMachine({ onCall: () => ({ result: { who: 'companion' } }) })
    try {
      r.way.asleep()
      const [wrote, read] = await Promise.all([r.asks('task_update', { id: FAR, priority: 'important' }), r.asks('task_get', { id: FAR })])
      expect(wrote.reply, JSON.stringify(wrote)).toMatchObject({ ok: false, error: { code: 'hub_timeout', message: expect.stringMatching(/went silent before it answered.*may have run/) } })
      expect(read.reply, JSON.stringify(read)).toMatchObject({ ok: true, result: { who: 'companion' } })
      expect(r.askedOf('task_get')).toMatchObject([{ unled: true }])
      expect(r.askedOf('task_update')).toEqual([])
    } finally { r.first.close() }
  }, 90_000)

  it('on another machine the same time ends a call: one at the silent primary, and one nobody takes; the companion is not asked before it leads', async () => {
    const r = await ownMachine({ onCall: () => ({ result: { who: 'companion' } }) })
    expect((await r.companion.request('leader.witness', { walnutId: WALNUT, ownServer: false, boundedWaits: true })).ok).toBe(true)
    try {
      r.way.asleep()
      const wrote = await r.asks('task_update', { id: FAR, priority: 'important' })
      expect(wrote.reply, JSON.stringify(wrote)).toMatchObject({ ok: false, error: { code: 'hub_timeout', message: expect.stringMatching(/went silent before it answered.*may have run/) } })
      r.first.terminate(); r.way.close()
      const start = await r.asks('task_start', { id: FAR })
      expect(start.reply, JSON.stringify(start)).toMatchObject({ ok: false, error: { code: 'hub_unreachable', message: expect.stringContaining(ASK_AGAIN_WORDS) } })
      expect(r.asked).toEqual([])
    } finally { r.first.close() }
  }, 90_000)

  it('a primary heard again while a write is at it is waited for, not told off as silent', async () => {
    const r = await ownMachine({ onCall: () => ({ result: { who: 'companion' } }) })
    let at: Call | null = null
    r.answers.on = (f) => { at = f; return null }
    try {
      r.way.asleep()
      const write = r.asks('task_update', { id: FAR, priority: 'important' })
      await sleep(7_000)
      r.way.awake()
      await waitFor(() => at !== null, 5_000, 'the primary to read the call')
      // It works on it past the time a silent one gets, counted from when the call came.
      await sleep(8_000)
      r.first.send(JSON.stringify({ id: nextFrameId(), cmd: 'gateway-result', relayId: at!.relayId, result: { who: 'primary' } }))
      expect((await write).reply).toMatchObject({ ok: true, result: { who: 'primary' } })
      expect(r.askedOf('task_update')).toEqual([])
    } finally { r.first.close() }
  }, 90_000)

  it('a restart it announced is waited out: a write goes to its next run, never to the companion', async () => {
    const r = await ownMachine({ onCall: () => ({ result: { who: 'companion' } }), env: { WALNUT_LEADER_RESTART_HOLD_MS: '40000' } })
    expect(await cmd(r.first, { cmd: 'leader.stopping' })).toMatchObject({ ok: true, held: true })
    r.first.close()
    const write = r.asks('task_update', { id: FAR, priority: 'important' })
    const make = r.asks('task_create', { title: 'Tie the knots', message: 'Tie them' })
    // Longer than a blip (5 s), so a call that comes now would go to the companion, and than any wait without a word of it (10 s).
    await sleep(7_000)
    const later = r.asks('task_update', { id: FAR, due_date: '2027-02-01' })
    await sleep(6_000)
    expect(r.asked).toEqual([])
    const back = await r.mac()
    try {
      expect(await cmd(back, { cmd: 'leader.claim', home: HOME, walnutId: WALNUT })).toMatchObject({ ok: true })
      for (const w of [write, make, later]) expect((await w).reply).toMatchObject({ ok: true, result: { who: 'primary' } })
      expect(r.asked).toEqual([])
    } finally { back.close() }
  }, 90_000)

  it('a message held while nobody led goes on once the companion leads and reaches its target\'s host, once', async () => {
    let reach = false
    let leads = false
    const r = await ownMachine({ onCall: (f) => {
      if (f.payload?.name !== 'task_send' || !leads) return notLeading
      return reach ? { result: { delivered: true, messageId: f.payload.args.messageId } }
        : { errorCode: 'hub_unreachable', error: 'the host newdev is not reachable while the Walnut server is away', detail: { why: 'target_host_unreachable', targetHost: 'newdev' } }
    } })
    r.first.close()
    const held = await r.asks('task_send', { to: FAR, text: 'The long ones are counted' })
    expect(held.reply, JSON.stringify(held)).toMatchObject({ ok: true, result: { held: true, op: 'task_send' } })
    const before = r.askedOf('task_send').length

    leads = true
    expect(await r.companion.request('leader.claim', { walnutId: WALNUT, epoch: 2, ownServer: true, liveLimit: 4 })).toMatchObject({ ok: true })
    await waitFor(() => r.askedOf('task_send').length > before, 10_000, 'the held message to be offered')
    reach = true
    // The companion's rounds, as it makes them while it leads; some more after it went.
    const rounds = setInterval(() => { void r.witness(2).catch(() => {}) }, 500)
    await waitFor(() => r.askedOf('task_send').length >= before + 2, 20_000, 'the message to be offered again')
    await sleep(6_000)
    clearInterval(rounds)
    const went = r.askedOf('task_send').slice(before)
    expect(went.map((f) => [f.callerSid, f.payload.args.text, f.payload.args.messageId])).toEqual(went.map(() => [SID, 'The long ones are counted', held.reply.result.messageId]))
    expect(went).toHaveLength(2)
    // Nothing of it is left for the primary.
    const back = await r.mac()
    try {
      expect(await cmd(back, { cmd: 'leader.claim', home: HOME, walnutId: WALNUT })).toMatchObject({ ok: true })
      const left = (await cmd(back, { cmd: 'offline.drain', home: HOME, kinds: [...MAC_DRAINS] })).records as Call[]
      expect(left.filter((x) => x.op === 'task_send')).toEqual([])
    } finally { back.close() }
  }, 120_000)

  it('in a restart it announced a call hears that it is restarting, and past its time that it is not back; a read of this machine\'s own copy waits for neither', async () => {
    const r = await ownMachine({ onCall: (f) => (f.payload?.name === 'task_get' ? null : notLeading), env: { WALNUT_LEADER_RESTART_HOLD_MS: '20000' } })
    expect(await cmd(r.first, { cmd: 'leader.stopping' })).toMatchObject({ ok: true, held: true })
    r.first.close()
    const whole = r.asks('task_create', { title: 'Tie the knots', message: 'Tie them' })
    const order: string[] = []
    const short = r.asks('task_create', { title: 'Coil the ropes', message: 'Coil them' }, 12_000).then((a) => { order.push('create'); return a })
    const own = r.asks('task_get', { id: TASK }).then((a) => { order.push('read'); return a })
    expect((await own).reply).toMatchObject({ ok: true, result: { offline: true } })
    expect((await short).reply).toMatchObject({ ok: false, error: { code: 'hub_unreachable', message: expect.stringMatching(/is restarting\./), retryAfterMs: expect.any(Number) } })
    expect(order).toEqual(['read', 'create'])
    expect((await whole).reply).toMatchObject({ ok: false, error: { code: 'hub_unreachable', message: expect.stringMatching(/not back yet/), retryAfterMs: 60_000 } })
    // Nobody leads and the companion says nothing to a read: the one this copy answers is not held to the other's time.
    const late: string[] = []
    await Promise.all([r.asks('task_get', { id: FAR }).then(() => { late.push('far') }), r.asks('task_get', { id: TASK }).then((a) => { expect(a.reply.ok).toBe(true); late.push('own') })])
    expect(late).toEqual(['own', 'far'])
  }, 120_000)

  it('what no wait changes is said once the primary is silent for more than a blip, and at once to a later call', async () => {
    const needsMac = { errorCode: 'needs_leader', error: 'This needs your Mac, which is not answering right now.', detail: { why: 'own_machine', final: true } }
    const r = await ownMachine({ onCall: () => needsMac })
    r.first.close()
    const first = await r.asks('human_inbox_list', {})
    expect(first.reply, JSON.stringify(first)).toMatchObject({ ok: false, error: { code: 'needs_leader' } })
    // Asked once: a wait for what cannot change would ask again until its end.
    expect(r.askedOf('human_inbox_list')).toHaveLength(1)
    const later = await r.asks('human_inbox_list', {})
    expect(later.reply).toMatchObject({ ok: false, error: { code: 'needs_leader' } })
    expect(r.askedOf('human_inbox_list')).toHaveLength(2)
  }, 60_000)
})
