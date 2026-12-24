// Every hand-off the router decided reaches somebody (src/core/router/redeliver.ts): a refused,
// unknown or never settled one is sent again under the same id, and after the last try a lead gets
// the original. Real ledger, areas file and state file in a temp home; the send, the queue's record
// and the org are fakes. All names are invented.
import fsp from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { updateRouterAreas, type RouterAreasFile } from '../../src/core/router/areas.js'
import { ARRIVAL_KNOWN_MS, DELIVERY_SETTLES_MS, LEAD_AFTER_MS, noteUndecided, OLD_ROWS_PER_PASS, PASSED_OVER_MS, REDELIVER_AFTER_MS, redeliverOwed, UNDECIDED_MS, type RedeliverDeps } from '../../src/core/router/redeliver.js'
import { PluginDatabaseClient } from '../../src/core/plugins/plugin-storage.js'
import { RouterStore, routerKey } from '../../src/core/router/store.js'
import { ROUTE_STATUS_SETTLED, type RouterRoute, type RouterRouteStatus, type RouterSource } from '../../src/core/router/types.js'
import type { Task } from '../../src/core/types.js'
import { seedTaskStore } from '../helpers/router-task-store.js'

const MINUTE = 60_000
/** A state change is stamped at least 1 ms after the one before it. */
const TICK = 2
const mail = (n: number): RouterSource => ({ kind: 'mail', account: 'desk@marina.example.invalid', message: `slip-${n}`, version: 'v1' })
const task = (id: string, over: Partial<Task> = {}) => ({ id, title: `Task ${id}`, phase: 'IN_PROGRESS', project: 'Marina', ...over }) as Task

let home = ''
let store: RouterStore
let at = 0
beforeEach(async () => {
  home = await fsp.mkdtemp(path.join(os.tmpdir(), 'router-redeliver-'))
  seedTaskStore(home)
  store = new RouterStore(home, 'personal')
  at = Date.now()
  await updateRouterAreas(home, () => ({
    version: 1, areas: [{ id: 'personal', name: 'Personal', host: '__local__', taskIds: ['router-p'], sources: [{ kind: 'mail', account: 'desk@marina.example.invalid' }] }],
    routers: [{ taskId: 'router-p', areaId: 'personal', paused: false }], items: [],
  }) as RouterAreasFile)
})
afterEach(async () => { await store.dispose(); await fsp.rm(home, { recursive: true, force: true }) })

function rig(over: Partial<RedeliverDeps> = {}) {
  const sent: Array<{ to: string; id: string; text: string }> = []
  const world = { taken: new Set<string>(), refuse: new Set<string>(), tasks: new Map([['dock', task('dock')]]), sent }
  const deps: RedeliverDeps = {
    home, store, now: () => at,
    taken: async (id) => world.taken.has(id),
    send: async (route: RouterRoute, text: string) => {
      if (world.refuse.has(route.taskId!)) throw Object.assign(new Error('The target queue is full.'), { code: 'queue_full' })
      sent.push({ to: route.taskId!, id: route.messageId!, text })
    },
    getTask: async (id) => world.tasks.get(id),
    leads: async () => [task('marina-lead', { org_role: 'lead' }), task('main', { org_role: 'main' })],
    ...over,
  }
  return { ...world, run: () => redeliverOwed('personal', deps), deps }
}

async function handOff(n: number, status: RouterRouteStatus = 'failed', taskId = 'dock'): Promise<RouterRoute> {
  const source = mail(n)
  const item = { source, key: routerKey(source), sender: 'pat@marina.example.invalid', subject: `Slip ${n}` }
  const { route } = await store.claim(item, status === 'not_routed' ? { status, reason: 'noise' } : { status: 'routing', taskId, reason: 'Its slip.' }, at)
  if (status === 'routing' || status === 'not_routed') return route
  return (await store.settle(route.key, route.messageId!, status === 'routed' ? { status } : { status, error: 'no answer' }, at)).route!
}
const read = async (n: number) => (await store.getSource(mail(n)))!

describe('a hand-off with no outcome', () => {
  it('goes again under its own id once it is due, and is routed when it arrives', async () => {
    const r = rig()
    const route = await handOff(1)
    expect(await r.run()).toMatchObject({ sent: 0 })
    at += REDELIVER_AFTER_MS[0]! + TICK
    expect(await r.run()).toMatchObject({ sent: 1, failed: 0, toLead: 0 })
    expect(r.sent).toEqual([{ to: 'dock', id: route.messageId, text: expect.stringContaining('Slip 1') }])
    expect(await read(1)).toMatchObject({ status: 'routed', taskId: 'dock' })
    at += 24 * 60 * MINUTE
    expect(await r.run()).toMatchObject({ sent: 0, toLead: 0 })
    expect(r.sent).toHaveLength(1)
  })

  it('that did arrive after all is recorded as routed, and never sent twice', async () => {
    const r = rig()
    const route = await handOff(1, 'unknown')
    r.taken.add(route.messageId!)
    at += REDELIVER_AFTER_MS[0]! + TICK
    expect(await r.run()).toMatchObject({ arrived: 1, sent: 0 })
    expect(r.sent).toEqual([])
    expect(await read(1)).toMatchObject({ status: 'routed' })
    expect((await read(1)).error).toBeUndefined()
  })

  it('left in routing by a restart goes again after a while', async () => {
    const r = rig()
    await handOff(1, 'routing')
    at += DELIVERY_SETTLES_MS - 1
    expect(await r.run()).toMatchObject({ sent: 0 })
    at += 1
    expect(await r.run()).toMatchObject({ sent: 1 })
    expect(await read(1)).toMatchObject({ status: 'routed' })
  })

  it('refused every time goes to the lead once, with the original and the reason, and then rests', async () => {
    const r = rig()
    r.refuse.add('dock')
    await handOff(1)
    for (const wait of REDELIVER_AFTER_MS) { at += wait + TICK; expect(await r.run()).toMatchObject({ failed: 1, toLead: 0 }) }
    expect(r.sent).toEqual([])
    at += LEAD_AFTER_MS + TICK
    expect(await r.run()).toMatchObject({ toLead: 1 })
    expect(r.sent).toHaveLength(1)
    expect(r.sent[0]).toMatchObject({ to: 'marina-lead' })
    expect(r.sent[0]!.text).toContain('Slip 1')
    expect(r.sent[0]!.text).toContain('4 tries did not reach "Task dock" (dock): The target queue is full.')
    expect(await read(1)).toMatchObject({ status: 'failed', taskId: 'dock', error: expect.stringContaining('Handed to marina-lead instead') })
    // Nothing sends it again: not a later pass, not the router's own retry.
    at += 7 * 24 * 60 * MINUTE
    expect(await r.run()).toMatchObject({ sent: 0, toLead: 0 })
    expect((await store.retry((await read(1)).key, at)).fresh).toBe(false)
    expect(r.sent).toHaveLength(1)
  })

  it('whose owner is gone, or is a router now, goes to the lead at once; an owner that is the lead itself, to Main', async () => {
    const r = rig()
    r.tasks.set('router-p', task('router-p', { org_role: 'router' })).set('marina-lead', task('marina-lead', { org_role: 'lead' }))
    r.refuse.add('marina-lead')
    await handOff(1, 'failed', 'gone')
    at += REDELIVER_AFTER_MS[0]! + TICK
    // The lead's own queue refuses too: Main is next.
    expect(await r.run()).toMatchObject({ toLead: 1 })
    expect(r.sent.map((one) => one.to)).toEqual(['main'])
    r.refuse.clear()
    await handOff(2, 'failed', 'router-p')
    await handOff(3, 'unknown', 'marina-lead')
    for (let i = 0; i < 5; i += 1) { r.refuse.add('marina-lead'); at += 60 * MINUTE + TICK; await r.run() }
    expect(r.sent.map((one) => one.to)).toEqual(['main', 'main', 'main'])
    expect(r.sent[2]!.text).not.toContain('may have arrived') // its last try was refused outright
  })

  it('whose owner finished meanwhile goes to the lead, and does not wake it', async () => {
    const r = rig()
    await handOff(1)
    r.tasks.set('dock', task('dock', { phase: 'COMPLETE', completed_at: new Date(at + MINUTE).toISOString() }))
    at += REDELIVER_AFTER_MS[0]! + TICK
    expect(await r.run()).toMatchObject({ sent: 0, toLead: 1 })
    expect(r.sent.map((one) => one.to)).toEqual(['marina-lead'])
    expect(r.sent[0]!.text).toContain('finished before it arrived')
    // One that was finished when the router chose it on purpose is tried as any owner.
    r.tasks.set('dock', task('dock', { phase: 'COMPLETE', completed_at: new Date(at - 60 * MINUTE).toISOString() }))
    await handOff(2)
    at += REDELIVER_AFTER_MS[0]! + TICK
    expect(await r.run()).toMatchObject({ sent: 1, toLead: 0 })
  })

  it('whose owner is not in the real task store goes to the lead', async () => {
    const r = rig({ getTask: undefined })
    await handOff(1, 'failed', 'a1b2c3d4-0000-4000-8000-00000000dead')
    at += REDELIVER_AFTER_MS[0]! + TICK
    expect(await r.run()).toMatchObject({ toLead: 1, stuck: 0 })
    expect(r.sent[0]!.text).toContain('its owner task a1b2c3d4-0000-4000-8000-00000000dead is gone')
  })

  it('nobody can take stays owed: the next check tries again', async () => {
    const r = rig()
    r.refuse.add('marina-lead').add('main')
    await handOff(1, 'failed', 'gone')
    at += REDELIVER_AFTER_MS[0]! + TICK
    expect(await r.run()).toMatchObject({ toLead: 0, stuck: 1 })
    r.refuse.clear()
    expect(await r.run()).toMatchObject({ toLead: 1, stuck: 0 })
  })

  it('is sent by one of two passes that read it at the same time', async () => {
    const route = await handOff(1)
    at += 1
    expect(await Promise.all([store.redeliver(route.key, route.at, at), store.redeliver(route.key, route.at, at)])).toEqual(expect.arrayContaining([true, false]))
  })

  const older = async (sql = 'UPDATE router_items SET attempts = NULL') => {
    const db = new PluginDatabaseClient(store.file)
    await db.run(sql)
    await db.dispose()
  }

  it('made by an older build is told to the lead once, never sent to its owner again, however lately it was made', async () => {
    for (const [n, wait] of [[0, 12 * MINUTE], [10, 35 * 24 * 60 * MINUTE]] as const) {
      const r = rig()
      await handOff(n + 1, 'failed'); await handOff(n + 2, 'unknown'); await handOff(n + 3, 'routing')
      await older()
      at += wait
      expect(await r.run()).toMatchObject({ sent: 0, toLead: 3, stuck: 0 })
      expect(new Set(r.sent.map((one) => one.to))).toEqual(new Set(['marina-lead']))
      // A lead must not take a weeks-old item for a new one.
      expect(r.sent.filter((one) => one.text.includes(`on ${new Date(at - wait).toISOString().slice(0, 10)} was never confirmed`))).toHaveLength(2)
      expect(await store.owedDeliveries()).toEqual([])
      at += 24 * 60 * MINUTE
      expect(await r.run()).toMatchObject({ sent: 0, toLead: 0 })
    }
  })

  it('made by an older build with nobody above its owner goes to an open owner that refused it, and wakes no finished one', async () => {
    const r = rig({ leads: async () => [] })
    r.tasks.set('done', task('done', { phase: 'COMPLETE' }))
    await handOff(1, 'failed'); await handOff(2, 'unknown'); await handOff(3, 'failed', 'done')
    await older()
    at += 60 * MINUTE
    expect(await r.run()).toMatchObject({ sent: 1, toLead: 0, stuck: 0 })
    expect(r.sent.map((one) => one.to)).toEqual(['dock'])
  })

  it('many of an older build go a few in one pass, after this build\'s own', async () => {
    const r = rig()
    for (let n = 1; n <= OLD_ROWS_PER_PASS + 2; n += 1) await handOff(n, 'unknown')
    await older()
    await handOff(50)
    at += REDELIVER_AFTER_MS[0]! + TICK
    expect(await r.run()).toMatchObject({ sent: 1, toLead: OLD_ROWS_PER_PASS })
    expect(r.sent[0]).toMatchObject({ to: 'dock', text: expect.stringContaining('Slip 50') })
    expect(await r.run()).toMatchObject({ toLead: 2 })
  })

  it('of an older build with nobody to tell takes no other\'s place in the pass', async () => {
    const r = rig({ leads: async (owner) => (owner?.id === 'main' ? [] : [task('marina-lead', { org_role: 'lead' })]) })
    r.tasks.set('main', task('main', { org_role: 'main' }))
    for (let n = 1; n <= OLD_ROWS_PER_PASS; n += 1) await handOff(n, 'unknown', 'main')
    await handOff(50, 'unknown')
    await older()
    at += 60 * MINUTE
    expect(await r.run()).toMatchObject({ sent: 0, toLead: 1, stuck: 0 })
    expect(r.sent.map((one) => one.to)).toEqual(['marina-lead'])
  })

  it('is taken or a lead is told within an hour, the 5-minute checks included', async () => {
    const r = rig()
    r.refuse.add('dock')
    await handOff(1)
    const began = at
    while (!r.sent.length && at - began < 24 * 60 * MINUTE) { at += 5 * MINUTE; await r.run() }
    expect(r.sent.map((one) => one.to)).toEqual(['marina-lead'])
    expect(at - began).toBeLessThanOrEqual(60 * MINUTE) // wall-clock-ok: `at` is the test's own clock, moved by hand five minutes a turn.
  })
})

describe('a hand-off nobody can say arrived', () => {
  it('goes to the lead and never again to its owner: the queue forgets an id after a day', async () => {
    const r = rig()
    await handOff(1, 'unknown'); await handOff(2, 'routing'); await handOff(3, 'failed')
    at += ARRIVAL_KNOWN_MS + 5
    expect(await r.run()).toMatchObject({ toLead: 2, sent: 1 })
    expect(r.sent.map((one) => one.to).sort()).toEqual(['dock', 'marina-lead', 'marina-lead'])
    expect(r.sent.find((one) => one.to === 'dock')!.text).toContain('Slip 3')
    for (const one of r.sent.filter((o) => o.to !== 'dock')) expect(one.text).toContain('It may have arrived there after all')
  })

  it('goes to the lead when the owner\'s session started since it was decided: it may have started with it', async () => {
    const r = rig()
    await handOff(1, 'unknown')
    r.tasks.set('dock', task('dock', { last_start: { id: 's', at: new Date(at + 1000).toISOString(), state: 'unconfirmed' } }))
    at += REDELIVER_AFTER_MS[0]! + TICK
    expect(await r.run()).toMatchObject({ toLead: 1, sent: 0 })
    // A start that failed took nothing with it.
    await handOff(2, 'unknown')
    r.tasks.set('dock', task('dock', { last_start: { id: 's', at: new Date(at + 1000).toISOString(), state: 'failed' } }))
    at += REDELIVER_AFTER_MS[0]! + TICK
    expect(await r.run()).toMatchObject({ toLead: 0, sent: 1 })
  })

  it('of an owner with no lead above it is tried on once an hour', async () => {
    const r = rig({ leads: async () => [task('dock')] })
    r.refuse.add('dock')
    await handOff(1)
    for (let i = 0; i < 6; i += 1) { at += 60 * MINUTE + TICK; expect(await r.run()).toMatchObject({ failed: 1, stuck: 0 }) }
    r.refuse.clear()
    at += 60 * MINUTE + TICK
    expect(await r.run()).toMatchObject({ sent: 1 })
  })

  it('of an owner with no lead above it goes to that owner again, said to be a possible second copy', async () => {
    const r = rig({ leads: async () => [task('dock')] })
    r.tasks.set('dock', task('dock', { last_start: { id: 's', at: new Date(at + 1000).toISOString(), state: 'unconfirmed' } }))
    await handOff(1, 'unknown')
    at += REDELIVER_AFTER_MS[0]! + TICK
    expect(await r.run()).toMatchObject({ sent: 1, stuck: 0 })
    expect(r.sent[0]).toMatchObject({ to: 'dock', text: expect.stringContaining('It may be a second copy') })
  })

  it('the Router\'s own send limit costs no try and ends the pass', async () => {
    let asked = 0
    const r = rig({ send: async () => { asked += 1; throw Object.assign(new Error('Too many sends.'), { code: 'throttled' }) } })
    await handOff(1); await handOff(2)
    at += REDELIVER_AFTER_MS[0]! + TICK
    await r.run()
    expect(asked).toBe(1)
    expect((await store.owedDeliveries()).map((one) => one.attempts)).toEqual([1, 1])
  })

  it('a task store that cannot be read is not a task that is gone', async () => {
    const r = rig({ getTask: async () => { throw new Error('database is locked') } })
    await handOff(1)
    at += REDELIVER_AFTER_MS[0]! + TICK
    expect(await r.run()).toMatchObject({ stuck: 1, toLead: 0 })
    expect(r.sent).toEqual([])
  })
})

describe('guard: no status is left waiting', () => {
  it('every status that is no outcome is owed another try, and no other', async () => {
    const all = Object.keys(ROUTE_STATUS_SETTLED) as RouterRouteStatus[]
    for (const [i, status] of all.entries()) await handOff(i, status)
    const owed = (await store.owedDeliveries()).map((one) => one.route.status).sort()
    expect(owed).toEqual(all.filter((one) => !ROUTE_STATUS_SETTLED[one]).sort())
    // The only outcomes: somebody has it, or it was decided to stay where it is.
    expect(all.filter((one) => ROUTE_STATUS_SETTLED[one]).sort()).toEqual(['not_routed', 'routed'])
  })
})

describe('items the router does not decide', () => {
  it('wake Main once after two hours the router could have decided them, and time Walnut was away does not count', async () => {
    const told: Array<{ to: string; title: string; text: string }> = []
    const r = rig({ tell: async (to, message) => { told.push({ to, title: message.title, text: message.text }) }, leads: async () => [task('main', { org_role: 'main' })] })
    const pass = (pending: RouterSource[]) => noteUndecided('personal', pending, r.deps)
    await pass([mail(1)])
    at += 12 * 60 * MINUTE // asleep overnight
    await pass([mail(1), mail(2)])
    expect(told).toEqual([])
    for (let waited = 0; waited < UNDECIDED_MS; waited += 5 * MINUTE) { at += 5 * MINUTE; await pass([mail(1), mail(2)]) }
    expect(told.map((one) => one.to)).toEqual(['main'])
    expect(told[0]!.text).toContain('"slip-1"')
    for (let i = 0; i < 40; i += 1) { at += 5 * MINUTE; await pass([mail(1), mail(2), mail(4)]) }
    expect(told).toHaveLength(1)
    // Decided, and later another one: it starts its own count.
    await pass([]); at += 5 * MINUTE; await pass([mail(3)])
    expect(told).toHaveLength(1)
  })

  it('a router at work on a long line is no alarm, until it passes one item over for half a day', async () => {
    const told: string[] = []
    const r = rig({ tell: async (_to, message) => { told.push(message.text) } })
    for (let i = 0; i * 5 * MINUTE < PASSED_OVER_MS; i += 1) {
      if (i % 5 === 0) await handOff(100 + i, 'not_routed')
      await noteUndecided('personal', [mail(1)], r.deps)
      at += 5 * MINUTE
    }
    expect(told).toEqual([])
    await handOff(99, 'not_routed')
    await noteUndecided('personal', [mail(1)], r.deps)
    expect(told).toHaveLength(1)
  })

  it('a message to Main that failed is said at the next check', async () => {
    let refuse = true
    const told: string[] = []
    const r = rig({ tell: async (to) => { if (refuse) throw new Error('queue is full'); told.push(to) } })
    await noteUndecided('personal', [mail(1)], r.deps)
    let failures = 0
    for (let i = 0; i < 26; i += 1) { at += 5 * MINUTE; await noteUndecided('personal', [mail(1)], r.deps).catch(() => { failures += 1 }) }
    expect(failures).toBeGreaterThan(0)
    refuse = false
    at += 5 * MINUTE
    expect(await noteUndecided('personal', [mail(1)], r.deps)).toBe(1)
    expect(told).toEqual(['marina-lead'])
  })
})
