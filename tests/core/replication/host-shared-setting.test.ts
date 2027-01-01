/**
 * Which hosts the rule of host-private.ts is for: a host other people use too (`shared_hosts`,
 * core/hosts/shared-host.ts). "Local" says "not to an outside service", so a host only the user uses
 * and the companion are kept off nothing. The setting is a file of the user's, so each case here is a
 * config.yaml, and a change of it is a change of the kept set every copy hears.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { randomUUID } from 'node:crypto'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-host-shared-setting', { CLOUD_MODE: false }))
/** The daemon links a copy goes over: only the asks are recorded here. */
const links = vi.hoisted(() => ({ pushHostSliceToAllHosts: vi.fn(), pushHostSliceOnChangeToAllHosts: vi.fn(), pushHostSliceToHost: vi.fn(), hostSliceNamesSession: vi.fn(() => true) }))
vi.mock('../../../src/providers/daemon-connection.js', () => links)
/** Which names the machine ids of the host profiles say are one machine, and how long that read takes. */
const ids = vi.hoisted(() => ({ names: [] as string[], read: Promise.resolve() as Promise<unknown> }))
vi.mock('../../../src/core/hosts/same-daemon-record.js', async (real) => ({
  ...(await real<object>()),
  sameMachineAliases: async () => { await ids.read; return new Map(ids.names.map((n) => [n, ids.names.filter((o) => o !== n)])) },
}))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { announceConfigWritten, getConfig, updateConfig, withLeaderConfig } from '../../../src/core/config-manager.js'
import {
  hostPrivacyNow, hostPrivacyOf, keptOffHostNow, nothingLeftOut, onHostPrivacyChange, privacyForTarget, privacyOnHost, PRIVACY_WATCH_MS, _resetHostPrivacyMemoForTesting,
} from '../../../src/core/replication/host-private.js'
import { __setDaemonTwinsForTest, refreshDaemonTwins } from '../../../src/core/hosts/daemon-twins.js'
import { sharedHostsMark, sharedHow } from '../../../src/core/hosts/shared-host.js'
import { searchCopyFilterFor } from '../../../src/core/replication/search-copy-filter.js'
import { ensureHostSliceSync } from '../../../src/core/host-slice-sync.js'
import { clockKeptOff } from '../../../src/core/routines/clock-kept.js'
import { addTask, setTaskSyncHold } from '../../../src/core/task-manager.js'
import { createSessionRecord } from '../../../src/core/session-tracker.js'
import type { ReplicaTarget } from '../../../src/core/replication/replica-targets.js'
import type { CronJob } from '../../../src/core/cron/types.js'

const HOLD = { target: 'acme', state: 'chosen' as const, at: '2026-11-21T00:00:00.000Z' }

/** One line per host: its fields beside the hostname (which one of them may replace). `shared`: the machines other people use too. */
const configText = (hosts: Record<string, string>, shared: Record<string, boolean> = {}): string => ['version: 1', 'user:', '  name: Tester', 'hosts:',
  ...Object.entries(hosts).map(([k, more]) => `  ${k}: { ${more.includes('hostname:') ? more : `hostname: ${k}.example.test${more ? `, ${more}` : ''}`} }`),
  `shared_hosts: ${JSON.stringify(shared)}`, ''].join('\n')
function writeConfig(hosts: Record<string, string>, shared: Record<string, boolean> = {}): void {
  fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
  fs.writeFileSync(CONFIG_FILE, configText(hosts, shared))
  announceConfigWritten()
}

/** A lead kept local and its worker, neither run on a host. */
const kept = () => hostPrivacyOf(
  [{ id: 'lead', sync_hold: HOLD }, { id: 'worker', parent_task_id: 'lead' }, { id: 'open' }],
  [{ claudeSessionId: 's-lead', taskId: 'lead' }, { claudeSessionId: 's-worker', taskId: 'worker', host: 'cloudbox' }],
)
const off = async (...names: string[]) => [...(await privacyOnHost(kept(), names)).tasks].sort()
const target = (id: string, kind: 'host' | 'companion' = 'host') => ({ id, kind, label: id, available: async () => true, post: async () => ({ ok: false, outcome: 'failed' }) }) as ReplicaTarget

/** These names prove to be one machine (none: each is its own), read as after a link's hello. */
const oneMachine = (...names: string[]): Promise<void> => { ids.names = names; return refreshDaemonTwins() }

beforeEach(() => {
  ids.names = []
  __setDaemonTwinsForTest([])
  fs.rmSync(WALNUT_HOME, { recursive: true, force: true })
  _resetHostPrivacyMemoForTesting()
  announceConfigWritten()
})

describe('what is kept off a host', () => {
  it('nothing on a host only the user uses, everything of a local task on one other people use', async () => {
    writeConfig({ devbox: '', newdev: '', cloudbox: '' }, { newdev: true, cloudbox: false })
    expect(await off('devbox')).toEqual([])
    expect(await off('cloudbox')).toEqual([])
    expect(await off('newdev')).toEqual(['lead', 'worker'])
    expect(nothingLeftOut(await privacyOnHost(kept(), ['devbox'])), 'no session is left out either').toBe(true)
  })

  it('nothing on this machine and on the cloud companion, with or without a row of theirs', async () => {
    writeConfig({ devbox: '' })
    expect(await off('__local__')).toEqual([])
    expect(await off('__cloudbox__')).toEqual([])
    expect([...(await privacyForTarget(kept(), { id: 'companion', kind: 'companion' })).tasks]).toEqual([])
  })

  it('a pod and a host with no row count as shared', async () => {
    writeConfig({ devbox: '', newdev: 'pod: { backend: acme }' })
    expect(await off('newdev')).toEqual(['lead', 'worker'])
    expect(await off('gonebox')).toEqual(['lead', 'worker'])
  })

  it('while the settings cannot be read every other machine counts as shared, also with the backup of the last good ones', async () => {
    const broken = 'hosts: [not, {a: mapping'
    writeConfig({ devbox: '' })
    for (const backup of [null, configText({ devbox: '' })]) {
      if (backup) fs.writeFileSync(`${CONFIG_FILE}.bak`, backup)
      else fs.rmSync(`${CONFIG_FILE}.bak`, { force: true })
      fs.writeFileSync(CONFIG_FILE, broken)
      announceConfigWritten()
      expect(await off('devbox'), `backup: ${!!backup}`).toEqual(['lead', 'worker'])
      expect(await off('__cloudbox__'), `backup: ${!!backup}`).toEqual(['lead', 'worker'])
      expect(await off('__local__'), 'this machine is the user\'s own whatever can be read').toEqual([])
      expect(await sharedHow('devbox'), 'a move asks only for a marked machine').not.toBe('marked')
    }
  })

  it('a first run, with no settings at all, is no such case', async () => {
    expect(fs.existsSync(CONFIG_FILE)).toBe(false)
    expect(await off('__cloudbox__')).toEqual([])
    expect(await sharedHostsMark()).toBe('[]')
  })

  it('a replica\'s settings before the leader\'s came say nothing of who uses a machine', async () => {
    writeConfig({ devbox: '' })
    expect(await withLeaderConfig(() => off('devbox'))).toEqual(['lead', 'worker'])
    expect(await withLeaderConfig(() => off('__cloudbox__'))).toEqual(['lead', 'worker'])
    expect(await off('devbox')).toEqual([])
  })

  it('one machine under two names is shared when either is', async () => {
    writeConfig({ devbox: '', newdev: '' }, { newdev: true })
    expect(await off('devbox', 'newdev')).toEqual(['lead', 'worker'])
    expect(await off('newdev', 'devbox')).toEqual(['lead', 'worker'])
  })

  it('a machine marked under one name is shared under its other name, known by its address or by its one process', async () => {
    writeConfig({ devbox: 'hostname: one.example.test', newdev: 'hostname: one.example.test', cloudbox: '' }, { newdev: true })
    expect(await off('devbox')).toEqual(['lead', 'worker'])
    expect(await off('cloudbox')).toEqual([])
    writeConfig({ devbox: '', newdev: '', cloudbox: '' }, { newdev: true })
    expect(await off('devbox')).toEqual([])
    await oneMachine('devbox', 'newdev')
    expect(await off('devbox')).toEqual(['lead', 'worker'])
    expect(await off('cloudbox')).toEqual([])
    // Recorded as one machine, none of its rows in use now: still one machine.
    writeConfig({ devbox: 'enabled: false', newdev: 'enabled: false', cloudbox: '' }, { newdev: true })
    await oneMachine('devbox', 'newdev')
    expect(await off('devbox')).toEqual(['lead', 'worker'])
  })
})

describe('a mark written by hand', () => {
  const byHand = (shared: string): void => {
    fs.mkdirSync(path.dirname(CONFIG_FILE), { recursive: true })
    fs.writeFileSync(CONFIG_FILE, `version: 1\nhosts:\n  devbox: { hostname: devbox.example.test }\n  newdev: { hostname: newdev.example.test }\nshared_hosts: ${shared}\n`)
    announceConfigWritten()
  }

  it('counts whatever its form, and the settings page reads it as on', async () => {
    for (const form of ['{ devbox: yes }', '{ devbox: "true" }', '{ devbox: 1 }', '[devbox]', 'devbox', '{ DevBox: true }', '[DevBox]']) {
      byHand(form)
      expect(await off('devbox'), form).toEqual(['lead', 'worker'])
      expect(await off('newdev'), form).toEqual([])
      expect((await getConfig()).shared_hosts, form).toEqual({ devbox: true })
      expect(await sharedHow('devbox'), form).toBe('marked')
    }
    byHand('yes')
    expect((await getConfig()).shared_hosts).toMatchObject({ devbox: true, newdev: true })
    expect(await off('newdev'), 'which machine it means is not said').toEqual(['lead', 'worker'])
  })

  it('a switch of the page changes that machine alone and takes such a mark off', async () => {
    byHand('[DevBox]')
    await updateConfig({ shared_hosts: { newdev: true } })
    expect((await getConfig()).shared_hosts).toEqual({ devbox: true, newdev: true })
    await updateConfig({ shared_hosts: { devbox: null as never } })
    expect((await getConfig()).shared_hosts).toEqual({ newdev: true })
    expect(await off('devbox')).toEqual([])
  })
})

describe('which names are one machine, not read yet', () => {
  it('a copy waits for it once a machine is marked, and every host counts as shared when it does not come', async () => {
    writeConfig({ devbox: '', newdev: '', cloudbox: '' }, { newdev: true })
    let arrive = (): void => {}
    const late = (): void => { __setDaemonTwinsForTest(null); ids.names = ['devbox', 'newdev']; ids.read = new Promise<void>((done) => { arrive = done }) }
    try {
      late()
      const asked = off('devbox')
      setTimeout(() => arrive(), 50)
      expect(await asked, 'the other name of the marked machine').toEqual(['lead', 'worker'])

      late()
      vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
      let given: string[] | null = null
      void off('cloudbox').then((tasks) => { given = tasks })
      for (let waited = 0; given === null && waited < 60_000; waited += 100) { await vi.advanceTimersByTimeAsync(100); await new Promise((turn) => setImmediate(turn)) }
      expect(given, 'the worker runs there, its lead does not').toEqual(['lead'])
      vi.useRealTimers()
      arrive()
      await vi.waitFor(async () => expect(await off('cloudbox')).toEqual([]))

      late()
      writeConfig({ devbox: '' })
      expect(await off('devbox'), 'no machine is marked: nothing to wait for').toEqual([])
    } finally { vi.useRealTimers(); arrive(); ids.read = Promise.resolve(); await refreshDaemonTwins() }
  })
})

describe('every way a copy asks takes the setting', () => {
  it('a daemon copy, a search copy and a routine\'s clock', async () => {
    writeConfig({ devbox: '', newdev: '' }, { newdev: true })
    const lead = (await addTask({ title: 'Garden plan', project: 'Work' })).task.id
    await setTaskSyncHold(lead, HOLD)
    const sid = randomUUID()
    await createSessionRecord(sid, lead, 'Work', WALNUT_HOME)
    const job = { id: 'job-1', executor: { type: 'session', config: { target: lead } } } as unknown as CronJob
    for (const [host, stays] of [['devbox', false], ['newdev', true]] as const) {
      const daemon = await keptOffHostNow([host])
      expect(daemon.keptOff(lead), host).toBe(stays)
      const search = await searchCopyFilterFor({}, target(`host:${host}`))
      expect([search.mayHold(`task:${lead}`), search.mayHold(`session:${sid}`)], host).toEqual([!stays, !stays])
      expect(await clockKeptOff(job, daemon.keptOff), `the clock on ${host}`).toBe(stays)
    }
  })
})

describe('the mark of which hosts are shared', () => {
  it('changes with the setting, with what decides in a host\'s row, with a row that comes or goes and with two names being one machine, and with nothing else', async () => {
    const markOf = async (hosts: Record<string, string>, shared: Record<string, boolean> = {}): Promise<string> => { writeConfig(hosts, shared); return sharedHostsMark() }
    const plain = await markOf({ devbox: '', newdev: '' })
    const marked = await markOf({ devbox: '', newdev: '' }, { newdev: true })
    expect(marked).not.toBe(plain)
    expect(await markOf({ devbox: 'label: Garden, user: gardener', newdev: '' }, { newdev: true }), 'a label or a user decides nothing').toBe(marked)
    expect(await markOf({ devbox: '', newdev: '' }, { devbox: false }), 'off is as never marked').toBe(plain)
    expect(await markOf({ devbox: 'pod: { backend: acme }', newdev: '' }), 'a pod').not.toBe(plain)
    expect(await markOf({ devbox: '' }), 'a row gone').not.toBe(plain)
    expect(await markOf({ devbox: '', newdev: '', cloudbox: '' }), 'a row added').not.toBe(plain)
    expect(await markOf({ devbox: 'hostname: newdev.example.test', newdev: '' }, { newdev: true }), 'the address of the marked one').not.toBe(marked)
    expect(await markOf({ devbox: '', newdev: '' }, { newdev: true })).toBe(marked)
    await oneMachine('devbox', 'newdev')
    expect(await sharedHostsMark(), 'one process').not.toBe(marked)
    fs.writeFileSync(CONFIG_FILE, 'hosts: [not, {a: mapping')
    announceConfigWritten()
    expect([plain, marked]).not.toContain(await sharedHostsMark())
  })
})

describe('a change of the setting is a change of the kept set', () => {
  /** Fires of a watch over the real stores, once it holds its baseline. */
  async function watching(run: (fires: () => number, moved: boolean[]) => Promise<void>): Promise<void> {
    const moved: boolean[] = []
    let fired = 0
    let reads = 0
    const stop = onHostPrivacyChange((m) => { fired++; moved.push(m.hosts) }, async () => { reads++; return hostPrivacyNow() })
    try {
      await vi.waitFor(() => expect(reads).toBe(1))
      // The baseline and the watch's own subscriptions: a write it hears is read again.
      await vi.waitFor(() => { announceConfigWritten(); expect(reads).toBeGreaterThan(1) }, { timeout: 10_000, interval: 200 })
      await vi.waitFor(() => expect(fired).toBe(0))
      await run(() => fired, moved)
    } finally { stop() }
  }

  it('another setting, or any setting with nothing kept local, tells no copy', async () => {
    writeConfig({ devbox: '' })
    const id = (await addTask({ title: 'Garden plan', project: 'Work' })).task.id
    let reads = 0
    let fired = 0
    const stop = onHostPrivacyChange(() => { fired++ }, async () => { reads++; return hostPrivacyNow() })
    const readAgain = async (): Promise<void> => {
      const before = reads
      await vi.waitFor(() => { announceConfigWritten(); expect(reads).toBeGreaterThan(before) }, { timeout: 10_000, interval: 200 })
    }
    try {
      await vi.waitFor(() => expect(reads).toBe(1))
      await readAgain()
      writeConfig({ devbox: '' }, { devbox: true })
      await readAgain()
      expect(fired, 'nothing is kept: no copy changes').toBe(0)
      await setTaskSyncHold(id, HOLD)
      await vi.waitFor(() => expect(fired).toBe(1), { timeout: PRIVACY_WATCH_MS + 5_000 })
      writeConfig({ devbox: 'label: Garden' }, { devbox: true })
      await readAgain()
      await readAgain()
      expect(fired, 'a label is no change of whose the host is').toBe(1)
    } finally { stop() }
  }, 60_000)

  it('two names that prove to be one machine: the copies of the second hear it with no write of the settings', async () => {
    writeConfig({ devbox: '', newdev: '' }, { newdev: true })
    await setTaskSyncHold((await addTask({ title: 'Garden plan', project: 'Work' })).task.id, HOLD)
    await watching(async (fires, moved) => {
      await oneMachine('devbox', 'newdev')
      await vi.waitFor(() => expect(fires()).toBe(1), { timeout: PRIVACY_WATCH_MS + 5_000 })
      expect(moved).toEqual([true])
    })
  }, 40_000)

  // Last: the daemon copies' own subscription (ensureHostSliceSync) never ends, and a watch is one per process.
  it('marked shared and no longer: every copy hears it within seconds', async () => {
    writeConfig({ devbox: '' })
    const id = (await addTask({ title: 'Garden plan', project: 'Work' })).task.id
    await setTaskSyncHold(id, HOLD)
    ensureHostSliceSync()
    await watching(async (fires, moved) => {
      links.pushHostSliceToAllHosts.mockClear()
      await updateConfig({ shared_hosts: { devbox: true } })
      await vi.waitFor(() => expect(fires()).toBe(1), { timeout: PRIVACY_WATCH_MS + 5_000 })
      expect((await keptOffHostNow(['devbox'])).keptOff(id)).toBe(true)
      await updateConfig({ shared_hosts: { devbox: null as never } })
      await vi.waitFor(() => expect(fires()).toBe(2), { timeout: PRIVACY_WATCH_MS + 5_000 })
      expect((await keptOffHostNow(['devbox'])).keptOff(id)).toBe(false)
      // A change of the tasks alone says so: the daemon copies' size pace is passed only for the setting.
      await setTaskSyncHold((await addTask({ title: 'Seed list', project: 'Work' })).task.id, HOLD)
      await vi.waitFor(() => expect(fires()).toBe(3), { timeout: PRIVACY_WATCH_MS + 5_000 })
      expect(moved).toEqual([true, true, false])
      expect(links.pushHostSliceToAllHosts.mock.calls).toEqual([[{ urgent: true }], [{ urgent: true }]])
    })
  }, 40_000)
})
