/**
 * The readers behind the confirm's lists and the result after a switch (core/leader/switch/switch-plan-read.ts), on
 * real files in a stand-in home: the switch by hand that made this machine lead (the last history entry, the target
 * job's state for when it led and the downtime, the promotion's name of the old machine, the sessions' stamps, the
 * agents-follow record), never a takeover, and only for a day; and the plan only for a check that found the way back,
 * kept per check. The plugins and the session rows are stand-ins (their own readers are tested apart).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const h = vi.hoisted(() => ({ sessions: [] as unknown[], pluginReads: 0 }))
vi.mock('../../../../src/core/session-tracker.js', () => ({
  sessionStoreView: async () => h.sessions,
  listSessions: async () => { throw new Error('the plan reads the store view, never a copy of the whole store') },
}))
vi.mock('../../../../src/core/integration-loader.js', () => ({
  getPluginLifecycleRecords: () => { h.pluginReads++; return [{ id: 'mail', name: 'Mail', state: 'active' }, { id: 'off', name: 'Off', state: 'disabled' }, { id: 'ui', name: 'UI only', state: 'active' }] },
  pluginRunsOnFacts: (_r: unknown, id: string) => (id === 'ui' ? { hasBackend: false, hasJobs: false, requires: [], movesBackend: false } : { hasBackend: true, hasJobs: false, requires: [], movesBackend: true }),
  pluginBackendPlaceable: () => true,
}))
vi.mock('../../../../src/core/plugins/backend-places.js', async (orig) => ({
  ...await orig<typeof import('../../../../src/core/plugins/backend-places.js')>(),
  whereBackendRuns: async (id: string) => ({ pluginId: id, placedOn: null, automatic: false, runsOn: '__local__' }),
}))
vi.mock('../../../../src/core/hosts/capability-reader.js', () => ({ readHostCapabilities: async () => null }))

const { switchedOf, switchPlanOf, resetSwitchPlanForTests } = await import('../../../../src/core/leader/switch/switch-plan-read.js')
const { parseSwitchSettings } = await import('../../../../src/core/leader/switch/settings.js')

let root: string
let home: string
const write = (file: string, v: unknown) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, JSON.stringify(v)) }
const NOW = Date.parse('2026-12-04T10:00:00Z')

function settings() {
  return parseSwitchSettings({
    witnesses: [{ id: 'w1', url: 'https://w.example.net/leader-witness', key: 'a'.repeat(64) }, { id: 'w2', machine: 'm-a' }, { id: 'w3', machine: 'm-b' }],
    machines: [
      { id: 'm-a', home: path.join(root, 'a-home'), standby_dir: path.join(root, 'a-standby'), port: 4950, host_key: 'home-mac' },
      { id: 'm-b', home, standby_dir: path.join(root, 'b-standby'), port: 4951, host_key: 'cloud-box' },
    ],
  }).settings
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'switch-plan-read-'))
  home = path.join(root, 'b-home')
  resetSwitchPlanForTests()
  h.pluginReads = 0
  h.sessions = [
    { title: 'Main', cwd: home, process_status: 'idle', leaderSwitch: { switchId: 's1', plan: 'move' } },
    { title: 'Scratch', cwd: '/elsewhere', process_status: 'stopped', leaderSwitch: { switchId: 's1', plan: 'end', why: 'its folder is outside the data folder' } },
  ]
  write(path.join(home, 'local', 'leader-switch', 'history.json'), [{ switchId: 's1', from: 'm-a', to: 'm-b', committedAt: new Date(NOW - 120_000).toISOString(), record: 9 }])
  write(path.join(root, 'b-standby', 'switch', 's1.state.json'), { id: 's1', readyAt: new Date(NOW - 100_000).toISOString(), downtimeMs: 14_200 })
  write(path.join(home, 'local', 'leader-switch', 'promoted.json'), { switchId: 's1', state: 'led', oldMachineHost: 'home-mac', at: new Date(NOW - 110_000).toISOString() })
  write(path.join(home, 'local', 'leader-switch', 'agents-follow.json'), { switchId: 's1', oldMachine: 'm-a', startedAt: '', nodes: [{ taskId: 't1', title: 'Ops lead', state: 'moved', at: '', tries: 1 }] })
})
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }) })

describe('switchedOf', () => {
  it('the switch that made this machine lead: when, how long Walnut was down, what moved and ended, the copy back', async () => {
    const s = await switchedOf({ home, machine: 'm-b', settings: settings(), copy: { host: 'home-mac', unreachable: true }, now: NOW })
    expect(s).toMatchObject({
      id: 's1', from: 'm-a', fromHost: 'home-mac', ledAt: new Date(NOW - 100_000).toISOString(), downtimeMs: 14_200,
      sessions: { moved: 1, ended: [{ title: 'Scratch', why: 'its folder is outside the data folder' }] },
      agents: { moved: 1, of: 1, waiting: 0, stayed: [] },
      plugins: [{ id: 'mail', name: 'Mail', group: 'moves', host: null }],
      copyBack: { host: 'home-mac', state: 'waits', unreachable: true },
    })
  })

  it('nothing on the old machine, for a takeover, a day later, or with no history', async () => {
    expect(await switchedOf({ home, machine: 'm-a', settings: settings(), copy: null, now: NOW })).toBeNull()
    expect(await switchedOf({ home, machine: 'm-b', settings: settings(), copy: null, now: NOW + 24 * 3_600_000 })).toBeNull()
    const { takeoverDir } = await import('../../../../src/core/leader/switch/takeover-job.js')
    write(path.join(takeoverDir(home, 's1'), 'takeover.json'), { v: 1, id: 's1' })
    expect(await switchedOf({ home, machine: 'm-b', settings: settings(), copy: null, now: NOW })).toBeNull()
    fs.rmSync(path.join(home, 'local'), { recursive: true, force: true })
    expect(await switchedOf({ home, machine: 'm-b', settings: settings(), copy: null, now: NOW })).toBeNull()
  })

  it('the copy back landed only for a batch taken since this machine led; the old machine unnamed when the promotion is of another switch', async () => {
    const led = Date.parse(new Date(NOW - 100_000).toISOString())
    const at = (ms: number) => new Date(ms).toISOString()
    expect((await switchedOf({ home, machine: 'm-b', settings: settings(), copy: { host: 'home-mac', held: { takenAt: at(led + 5_000) } }, now: NOW }))?.copyBack).toEqual({ host: 'home-mac', state: 'landed', unreachable: false })
    expect((await switchedOf({ home, machine: 'm-b', settings: settings(), copy: { host: 'home-mac', held: { takenAt: at(led - 5_000) } }, now: NOW }))?.copyBack).toMatchObject({ state: 'waits' })
    write(path.join(home, 'local', 'leader-switch', 'promoted.json'), { switchId: 's0', state: 'led', oldMachineHost: 'old-row', at: at(NOW - 900_000) })
    expect((await switchedOf({ home, machine: 'm-b', settings: settings(), copy: null, now: NOW }))?.fromHost).toBeNull()
  })

  it('the plugins and sessions are read once per switch for 20 s, and calls at once share that read', async () => {
    const o = { home, machine: 'm-b', settings: settings(), copy: null }
    await Promise.all([switchedOf({ ...o, now: NOW }), switchedOf({ ...o, now: NOW }), switchedOf({ ...o, now: NOW + 10_000 })])
    expect(h.pluginReads).toBe(1)
    await switchedOf({ ...o, now: NOW + 25_000 })
    expect(h.pluginReads).toBe(2)
  })
})

describe('switchPlanOf', () => {
  const check = (o: Record<string, unknown> = {}) => ({ id: 'c1', host: 'cloud-box', machine: 'm-b', startedAt: NOW - 60_000, finishedAt: NOW - 30_000, verdict: 'ready', rows: [], ...o }) as never
  const off = () => false

  it('only for a check that found the way back; the plugins with a backend that are on; kept per check for a minute', async () => {
    expect(await switchPlanOf({ home, check: check({ verdict: 'one-way' }), experiment: off, now: NOW })).toBeNull()
    expect(await switchPlanOf({ home, check: check({ finishedAt: undefined }), experiment: off, now: NOW })).toBeNull()
    expect(h.pluginReads).toBe(0)
    const plan = await switchPlanOf({ home, check: check(), experiment: off, now: NOW })
    expect(plan).toEqual({ host: 'cloud-box', checkId: 'c1', plugins: [{ id: 'mail', name: 'Mail', group: 'moves', host: null }], sessions: { hosts: [], here: 0 } })
    await switchPlanOf({ home, check: check(), experiment: off, now: NOW + 30_000 })
    expect(h.pluginReads).toBe(1)
    await switchPlanOf({ home, check: check({ id: 'c2' }), experiment: off, now: NOW + 30_000 })
    expect(h.pluginReads).toBe(2)
  })
})
