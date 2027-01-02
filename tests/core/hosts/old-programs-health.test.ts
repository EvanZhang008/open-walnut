/**
 * A machine that still runs an old program is told in Walnut Health by the minute sweep, with nobody looking
 * (src/core/hosts/old-programs-health.ts): once per find, only once it stayed, recovered when it is gone; and a
 * machine that was not looked at is never read as a clean one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { raised, recovered, conns, store } = vi.hoisted(() => ({ store: { fails: false, feed: [] as Array<Record<string, unknown>> }, raised: [] as Array<Record<string, unknown>>, recovered: [] as string[][], conns: new Map<string, unknown[]>() }))
vi.mock('../../../src/core/notifications/store.js', () => ({
  listNotifications: async () => ({ feed: store.feed, unreadCount: 0 }),
  upsertNotification: async (item: Record<string, unknown>) => { if (store.fails) throw new Error('disk full'); raised.push(item); return { record: item, outcome: 'inserted' } },
  recoverNotifications: async (keys: string[]) => { recovered.push(keys); return { recovered: [] } },
}))
vi.mock('../../../src/core/server-role.js', async (orig) => ({ ...await orig<Record<string, unknown>>(), isFollower: () => false }))
vi.mock('../../../src/core/config-manager.js', async (orig) => ({ ...await orig<Record<string, unknown>>(), getConfig: async () => ({ hosts: { devbox: { hostname: 'devbox.example.test', label: 'Dev box' } } }) }))
vi.mock('../../../src/providers/daemon-connection.js', () => ({
  getDaemonConnectState: (host: string) => ({ host, connected: true, phase: 'connected', phaseElapsedMs: 0, connectElapsedMs: 0 }),
  listConnectedDaemonsByHost: () => conns,
}))

import { reportHostDownGauges, stopHostDownWatch } from '../../../src/core/hosts/host-down-gauge.js'
import { _resetOldProgramsForTesting, LOOK_EVERY_MS, oldProgramsHealthSettled, oldProgramsView, SETTLED_MS, sweepOldPrograms, type AskedHost } from '../../../src/core/hosts/old-programs-health.js'
import { keepHappeningByCategory } from '../../../src/core/notifications/health-investigate.js'
import { audienceOf } from '../../../src/core/notifications/audience.js'

const T0 = 1_900_000_000_000
const find = { kind: 'program', pid: 4242, startedAt: T0 - 86_400_000, dir: '/home/robin/.cache/open-walnut', togetherMs: SETTLED_MS }
let answer: Record<string, unknown> | Error
let asks = 0
const conn = (over: Partial<AskedHost> = {}): AskedHost => ({
  connected: true, daemonInstanceId: 'i1', hasCapability: () => true,
  send: async () => { asks++; if (answer instanceof Error) throw answer; return answer }, ...over,
})
const sweep = async (now: number, c = conn(), listed = ['devbox']) => {
  await sweepOldPrograms(new Set(listed), { now, connections: async () => new Map([['devbox', [c]]]) })
  await oldProgramsHealthSettled()
}
beforeEach(() => { store.fails = false; store.feed = []; raised.length = 0; recovered.length = 0; asks = 0; conns.clear(); _resetOldProgramsForTesting(); stopHostDownWatch(); answer = { ok: true, checked: true, found: [find], others: [], elsewhere: 0 } })

describe('a machine that still runs an old program', () => {
  it('the minute sweep finds it with nobody asking, this machine included', async () => {
    conns.set('devbox', [conn()])
    conns.set('__local__', [conn()])
    await reportHostDownGauges()
    await vi.waitFor(() => expect(raised).toHaveLength(2), { timeout: 10_000 })
    expect(raised.map((r) => r.host).sort()).toEqual(['__local__', 'devbox'])
  })

  it('is one item in Walnut Health, counted again at each look, and recovers once the program is gone', async () => {
    await sweep(T0)
    await sweep(T0 + 60_000)
    await sweep(T0 + LOOK_EVERY_MS)
    expect(asks).toBe(2)
    expect(raised.map((r) => r.dedupKey)).toEqual(['old-programs:devbox', 'old-programs:devbox'])
    expect(raised[0]).toMatchObject({ host: 'devbox', severity: 'warning', title: 'Dev box still runs an old Walnut server program' })
    expect(raised[0]!.body).toContain('process 4242')
    expect(audienceOf(raised[0] as never)).not.toBe('person')
    expect(raised[0]).not.toHaveProperty('needsYou')
    expect(oldProgramsView('devbox', conn())).toMatchObject({ found: [expect.stringContaining('4242')] })
    answer = { ok: true, checked: true, found: [], others: [], elsewhere: 0 }
    await sweep(T0 + 2 * LOOK_EVERY_MS)
    expect(recovered).toEqual([['old-programs:devbox']])
    expect(oldProgramsView('devbox', conn())).toMatchObject({ found: [] })
  })

  it('gets an agent to look into it while it stays, with nobody opening the page, a laptop asleep in between too', async () => {
    const looks = [T0, T0 + LOOK_EVERY_MS, T0 + 10 * 3_600_000]
    for (const at of looks) await sweep(at)
    // As the store keeps one item: the first time, the last time and how often (store.ts).
    const record = { ...raised[0], id: 'n1', read: false, timestamp: T0, occurrences: raised.length, lastTimestamp: looks[raised.length - 1] }
    const asleep = () => 0
    expect(keepHappeningByCategory([record as never], looks[2]! + 60_000, asleep)).toMatchObject([{ category: 'Sessions', rows: [{ dedupKey: 'old-programs:devbox', times: 3 }] }])
  })

  it('another Walnut\'s server that still acts for this one is said as that, and never as one to stop', async () => {
    answer = { ok: true, checked: true, found: [{ ...find, kind: 'duty', duty: 'bridge' }], others: [], elsewhere: 0 }
    await sweep(T0)
    expect(raised[0]!.title).toBe('Another Walnut\'s server on Dev box still works for this Walnut')
    expect(raised[0]!.body).toContain('link to the cloud companion')
    expect(raised[0]!.body).toContain('keeps running')
  })

  it('a version change under way is told only when the old program stays', async () => {
    answer = { ok: true, checked: true, found: [{ ...find, togetherMs: 60_000 }], others: [], elsewhere: 0 }
    await sweep(T0)
    expect(raised).toHaveLength(0)
    answer = { ok: true, checked: true, found: [find], others: [], elsewhere: 0 }
    await sweep(T0 + SETTLED_MS - 60_000)
    expect(raised).toHaveLength(1)
  })

  it('a failed look, an older server and a machine away recover nothing and say they were not looked at', async () => {
    await sweep(T0)
    answer = new Error('no answer in time')
    await sweep(T0 + LOOK_EVERY_MS)
    await sweep(T0 + 2 * LOOK_EVERY_MS, conn({ connected: false }))
    expect(recovered).toEqual([])
    expect(oldProgramsView('devbox', conn())).toEqual({ notLooked: 'the last look failed: no answer in time' })
    expect(oldProgramsView('other', conn({ hasCapability: () => false }))).toEqual({ notLooked: 'its Walnut server is older than this look' })
    expect(oldProgramsView('other', conn({ connected: false }))).toEqual({ notLooked: 'the machine is not connected' })
  })

  it('an item that could not be written is raised at the next look', async () => {
    store.fails = true
    await sweep(T0)
    store.fails = false
    await sweep(T0 + LOOK_EVERY_MS)
    expect(raised).toHaveLength(1)
  })

  it('a look asked before the link was told whose it is, is asked again soon, not half an hour later', async () => {
    const found = answer
    answer = { ok: true, checked: false, why: 'no Walnut is named on this link' }
    await sweep(T0)
    expect(oldProgramsView('devbox', conn())).toEqual({ notLooked: 'no Walnut is named on this link' })
    answer = found
    await sweep(T0 + 5 * 60_000)
    expect(raised).toHaveLength(1)
  })

  it('a machine whose server restarts while it is asked is asked again', async () => {
    let end = (_: Record<string, unknown>): void => {}
    const first = sweep(T0, conn({ send: () => new Promise((resolve) => { end = resolve }) }))
    await vi.waitFor(() => expect(oldProgramsView('devbox', conn())).toEqual({ notLooked: 'the first look has not run yet' }))
    await sweep(T0 + 60_000, conn({ daemonInstanceId: 'i2' }))
    end({ ok: true, checked: true, found: [], others: [], elsewhere: 0 })
    await first
    await sweep(T0 + LOOK_EVERY_MS + 60_000, conn({ daemonInstanceId: 'i2' }))
    expect(raised).toHaveLength(1)
  })

  it('an item of an earlier run, for a machine no longer in the config, recovers', async () => {
    store.feed = [{ dedupKey: 'old-programs:gonebox', host: 'gonebox' }, { dedupKey: 'old-programs:devbox', host: 'devbox' }]
    await sweep(T0)
    expect(recovered).toEqual([['old-programs:gonebox']])
  })

  it('a machine taken out of the config recovers its item', async () => {
    await sweep(T0)
    await sweep(T0 + 60_000, conn(), [])
    expect(recovered).toEqual([['old-programs:devbox']])
  })
})
