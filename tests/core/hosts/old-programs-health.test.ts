/**
 * A machine that still runs an old program is told in Walnut Health by the minute sweep, with nobody looking
 * (src/core/hosts/old-programs-health.ts): once per find, only once it stayed, recovered when it is gone; and a
 * machine that was not looked at is never read as a clean one.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { raised, recovered, conns } = vi.hoisted(() => ({ raised: [] as Array<Record<string, unknown>>, recovered: [] as string[][], conns: new Map<string, unknown[]>() }))
vi.mock('../../../src/core/notifications/store.js', () => ({
  upsertNotification: async (item: Record<string, unknown>) => { raised.push(item); return { record: item, outcome: 'inserted' } },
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
beforeEach(() => { raised.length = 0; recovered.length = 0; asks = 0; conns.clear(); _resetOldProgramsForTesting(); stopHostDownWatch(); answer = { ok: true, checked: true, found: [find], others: [], elsewhere: 0 } })

describe('a machine that still runs an old program', () => {
  it('the minute sweep finds it with nobody asking, this machine included', async () => {
    conns.set('devbox', [conn()])
    conns.set('__local__', [conn()])
    await reportHostDownGauges()
    await vi.waitFor(() => expect(raised).toHaveLength(2), { timeout: 10_000 })
    expect(raised.map((r) => r.host).sort()).toEqual(['__local__', 'devbox'])
  })

  it('is one item in Walnut Health, not one per look, and recovers once the program is gone', async () => {
    await sweep(T0)
    await sweep(T0 + 60_000)
    await sweep(T0 + LOOK_EVERY_MS)
    expect(asks).toBe(2)
    expect(raised).toHaveLength(1)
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

  it('a machine taken out of the config recovers its item', async () => {
    await sweep(T0)
    await sweep(T0 + 60_000, conn(), [])
    expect(recovered).toEqual([['old-programs:devbox']])
  })
})
