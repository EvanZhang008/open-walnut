/**
 * A host's daemon update that has waited long reaches Walnut Health once
 * (src/core/hosts/daemon-update-wait-health.ts): not at every minute sweep, never as a needs-you,
 * and it recovers when the update lands. A short wait, or one the person chose, never does.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const { raised, recovered } = vi.hoisted(() => ({ raised: [] as Array<Record<string, unknown>>, recovered: [] as string[][] }))
// The store under health-items.ts: what was raised and recovered, and nothing written.
vi.mock('../../../src/core/notifications/store.js', () => ({
  upsertNotification: async (item: Record<string, unknown>) => { raised.push(item); return { record: item, outcome: 'inserted' } },
  recoverNotifications: async (keys: string[]) => { recovered.push(keys); return { recovered: [] } },
}))

import { RECOVER_AFTER_SWEEPS, daemonUpdateWaitHealthSettled, _resetDaemonUpdateWaitHealthForTesting, daemonUpdateWaitItem, daemonUpdateWaitKey, forgetDaemonUpdateWaits, noteDaemonUpdateWait } from '../../../src/core/hosts/daemon-update-wait-health.js'
import { BEHIND_HEALTH_MS, LONG_POSTPONE_MS, LONG_SKIP_MS, WAIT_CLOCKS, WAIT_HEALTH, endUpdateWait, noteUpdateWait, type DaemonUpdateWait, type DaemonUpdateWaitKind } from '../../../src/providers/daemon-update-wait.js'
import { audienceOf } from '../../../src/core/notifications/audience.js'
import { setAcpUpgradeHoldFileForTest } from '../../../src/providers/acp-upgrade-hold.js'

const T = new Date(2026, 10, 24, 9, 0).getTime()
/** Every Health write the sweeps started has ended (the writes queue behind the host's label). */
const settle = daemonUpdateWaitHealthSettled
const postponed: DaemonUpdateWait = { kind: 'postponed', why: 'waiting: service.handover: active ACP workers or relay requests must finish first', since: T, expected: 'build-new' }

beforeEach(() => {
  raised.length = 0
  recovered.length = 0
  _resetDaemonUpdateWaitHealthForTesting()
})

describe('Walnut Health for an update that waits long', () => {
  it('is one Walnut Health item per host, in the sentence the host card says, never a needs-you', () => {
    const item = daemonUpdateWaitItem('devbox', 'Dev box', postponed)
    expect(item).toMatchObject({ kind: 'operation-error', severity: 'warning', category: 'Sessions', host: 'devbox', dedupKey: daemonUpdateWaitKey('devbox'), recoveryKey: daemonUpdateWaitKey('devbox') })
    expect(item.title).toBe('The Walnut server on Dev box still waits for its update')
    expect(item.body).toMatch(/^The Walnut update on Dev box waits \(since (Nov 24, )?9:00 AM\): service\.handover: active ACP workers or relay requests must finish first\. /)
    expect(audienceOf(item as never)).toBe('health')
  })

  // 2026-12-14: a sleeping laptop's dark-wake links (daemon-update-wait.ts DARK_WAKE_LINK_MS). Every
  // kind Health carries, a new one too: none is raised while the link may be a dark wake's.
  it('no wait kind is raised while the host may be napping, an item up is held; a day behind still is raised', async () => {
    const kinds = (Object.keys(WAIT_HEALTH) as DaemonUpdateWaitKind[]).filter((k) => WAIT_HEALTH[k] !== null)
    expect(kinds.length).toBeGreaterThan(0)
    for (const kind of kinds) {
      const w: DaemonUpdateWait = { kind, why: 'waiting: an update was tried 385 s ago', since: T, expected: 'build-new' }
      noteDaemonUpdateWait(`nap-${kind}`, w, T + WAIT_HEALTH[kind]! + 60_000, { napping: true })
      // The same wait on an awake link is raised: the gate is what holds it.
      noteDaemonUpdateWait(`awake-${kind}`, w, T + WAIT_HEALTH[kind]! + 60_000)
    }
    await vi.waitFor(() => expect(raised).toHaveLength(kinds.length), { timeout: 10_000 })
    await settle()
    expect(raised.map((r) => r.host).sort()).toEqual(kinds.map((k) => `awake-${k}`).sort())
    raised.length = 0
    const behind: DaemonUpdateWait = { kind: 'cooldown', why: 'waiting', since: T, behindSince: T, expected: 'build-new' }
    noteDaemonUpdateWait('nap-behind', behind, T + BEHIND_HEALTH_MS + 60_000, { napping: true })
    await vi.waitFor(() => expect(raised).toHaveLength(1), { timeout: 10_000 })
    // An item up is held, never recovered, while napping (no raise and recover each time the lid shuts).
    recovered.length = 0
    const awake = `awake-${kinds[0]}`
    for (let i = 0; i < RECOVER_AFTER_SWEEPS + 2; i++) noteDaemonUpdateWait(awake, { kind: kinds[0], why: 'waiting', since: T, expected: 'build-new' }, T + WAIT_HEALTH[kinds[0]]! + (2 + i) * 60_000, { napping: true })
    await settle()
    expect(recovered).toEqual([])
  })

  it('a long wait is raised once over many sweeps, and recovers when the update lands', async () => {
    // Before the bound: nothing raised (one recovery look for an item an earlier process left).
    noteDaemonUpdateWait('devbox', postponed, T + LONG_POSTPONE_MS - 60_000)
    await settle()
    expect(raised).toEqual([])
    expect(recovered).toEqual([[daemonUpdateWaitKey('devbox')]])
    for (let i = 0; i < 5; i++) noteDaemonUpdateWait('devbox', postponed, T + LONG_POSTPONE_MS + i * 60_000)
    await vi.waitFor(() => expect(raised).toHaveLength(1), { timeout: 10_000 })
    await settle()
    expect(raised).toHaveLength(1)
    // Its reason changes while the same build still waits: still one item.
    noteDaemonUpdateWait('devbox', { ...postponed, why: 'waiting: 1 host_exec run on the host would end with the daemon' }, T + LONG_POSTPONE_MS + 600_000)
    await settle()
    expect(raised).toHaveLength(1)
    // The update landed (endUpdateWait): the sweep finds no wait, and the item recovers at once, once.
    endUpdateWait('devbox')
    noteDaemonUpdateWait('devbox', null, T + LONG_POSTPONE_MS + 700_000)
    noteDaemonUpdateWait('devbox', null, T + LONG_POSTPONE_MS + 760_000)
    await vi.waitFor(() => expect(recovered).toHaveLength(2), { timeout: 10_000 })
    await settle()
    expect(recovered).toEqual([[daemonUpdateWaitKey('devbox')], [daemonUpdateWaitKey('devbox')]])
  })

  it('a connected host that reads no wait for a sweep while its update still waits keeps its item (no raise and recover loop)', async () => {
    // The real gap: SSH makes its decision again every minute (clearUpgradeRecheck), the host network
    // updater says "the host is not connected" for a round and settles 20 s after a reconnect.
    noteDaemonUpdateWait('busybox', postponed, T + LONG_POSTPONE_MS)
    await vi.waitFor(() => expect(raised).toHaveLength(1), { timeout: 10_000 })
    for (let round = 0; round < 5; round++) {
      noteDaemonUpdateWait('busybox', null, T + LONG_POSTPONE_MS + (2 * round + 1) * 60_000)
      noteDaemonUpdateWait('busybox', postponed, T + LONG_POSTPONE_MS + (2 * round + 2) * 60_000)
    }
    await settle()
    expect(recovered).toEqual([])
    expect(raised).toHaveLength(1)
    // No wait for RECOVER_AFTER_SWEEPS sweeps in a row: it is over (a host that runs the build, read late).
    for (let i = 1; i <= RECOVER_AFTER_SWEEPS; i++) noteDaemonUpdateWait('busybox', null, T + LONG_POSTPONE_MS + (20 + i) * 60_000)
    await vi.waitFor(() => expect(recovered).toEqual([[daemonUpdateWaitKey('busybox')]]), { timeout: 10_000 })
  })

  it('only a wait that means something went wrong reaches Health within a day of falling behind; the person\'s choice and the host\'s steady facts do not', async () => {
    const never: DaemonUpdateWaitKind[] = ['shared', 'unmanaged', 'old-daemon', 'platform-unknown', 'no-binary', 'held', 'turned-off', 'service-set']
    const raisedKinds: DaemonUpdateWaitKind[] = ['gave-up', 'contested', 'refused']
    for (const kind of [...never, ...raisedKinds]) noteDaemonUpdateWait(`h-${kind}`, { kind, why: 'why', since: T, expected: 'b' }, T + 50 * LONG_SKIP_MS)
    await vi.waitFor(() => expect(raised).toHaveLength(raisedKinds.length), { timeout: 10_000 })
    await settle()
    expect(raised.map((i) => i.host).sort()).toEqual(raisedKinds.map((k) => `h-${k}`).sort())
  })

  // 2026-12-03: home-pc, held by its setting (autofix: false), ran a week-old build and nothing said so.
  it('class guard: a host a day behind reaches Health whatever it waits for, every kind of wait in the source included', async () => {
    const kinds = Object.keys(WAIT_CLOCKS) as DaemonUpdateWaitKind[]
    expect(kinds).toEqual(expect.arrayContaining(['held', 'turned-off', 'shared', 'no-binary', 'postponed']))
    // Each wait itself started a minute ago (too short on its own): only the day behind raises it.
    for (const kind of kinds) noteDaemonUpdateWait(`b-${kind}`, { kind, why: 'why', since: T + BEHIND_HEALTH_MS - 60_000, expected: 'b', behindSince: T }, T + BEHIND_HEALTH_MS)
    await vi.waitFor(() => expect(raised).toHaveLength(kinds.length), { timeout: 10_000 })
    expect(raised.map((i) => i.host).sort()).toEqual(kinds.map((k) => `b-${k}`).sort())
  })

  it('a host held by its setting: nothing before a day behind, then one item across new builds, recovered when it runs the build', async () => {
    const held = (expected: string, since: number): DaemonUpdateWait => ({ kind: 'held', why: 'the host\'s setting says autofix: false, so it is updated only on request (host_daemon_update homebox)', since, expected, behindSince: T })
    noteDaemonUpdateWait('homebox', held('b1', T), T + BEHIND_HEALTH_MS - 60_000)
    await settle()
    expect(raised).toEqual([])
    noteDaemonUpdateWait('homebox', held('b1', T), T + BEHIND_HEALTH_MS)
    await vi.waitFor(() => expect(raised).toHaveLength(1), { timeout: 10_000 })
    const item = raised[0]!
    expect(item.title).toBe('The Walnut server on homebox has been behind this Walnut\'s build for over a day')
    expect(String(item.body)).toContain('host_daemon_update homebox updates it now and leaves its setting as it is')
    expect(audienceOf(item as never)).toBe('health')
    // A newer build of this server (its wait clock starts over): the same item, not a new one.
    for (let i = 1; i <= 3; i++) noteDaemonUpdateWait('homebox', held(`b${i + 1}`, T + BEHIND_HEALTH_MS + i * 3600_000), T + BEHIND_HEALTH_MS + i * 3600_000)
    await settle()
    expect(raised).toHaveLength(1)
    // Updated on request: it runs the build, and the item recovers at once.
    endUpdateWait('homebox')
    noteDaemonUpdateWait('homebox', null, T + 2 * BEHIND_HEALTH_MS)
    await vi.waitFor(() => expect(recovered.at(-1)).toEqual([daemonUpdateWaitKey('homebox')]), { timeout: 10_000 })
  })

  it('a host removed from the config recovers its item and loses its clocks', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wait-gone-'))
    setAcpUpgradeHoldFileForTest(path.join(dir, 'holds.json'))
    expect(noteUpdateWait('gone', 'postponed', 'busy', 'b9', T).since).toBe(T)
    noteDaemonUpdateWait('gone', postponed, T + LONG_POSTPONE_MS)
    noteDaemonUpdateWait('kept', postponed, T + LONG_POSTPONE_MS)
    await vi.waitFor(() => expect(raised).toHaveLength(2), { timeout: 10_000 })
    forgetDaemonUpdateWaits(new Set(['kept']))
    await vi.waitFor(() => expect(recovered).toEqual([[daemonUpdateWaitKey('gone')]]), { timeout: 10_000 })
    // Its clock went: a wait there again starts now.
    expect(noteUpdateWait('gone', 'postponed', 'busy', 'b9', T + 999).since).toBe(T + 999)
    setAcpUpgradeHoldFileForTest(null)
    fs.rmSync(dir, { recursive: true, force: true })
  })
})
