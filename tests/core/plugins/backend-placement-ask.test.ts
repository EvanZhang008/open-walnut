/**
 * The placement ask (plugins/backend-placement-ask.ts): a machine whose lease stopped a plugin asks the leader whether
 * it still places it there. The door takes it from any host link and it answers only about the caller; the runner
 * answers from its last look, and a yes counts as that machine heard, so the leader never takes over a plugin it just
 * told that machine to run; the replica's client reads an older leader's 404 as "cannot say". Fake hosts and plugins.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import { answerBackendLeader, registerBackendLeaderRoute } from '../../../src/core/plugins/backend-leader-door.js'
import { installPlacementAsk } from '../../../src/core/plugins/backend-placement-ask.js'
import { setPluginBackendAnswers } from '../../../src/core/plugins/backend-elsewhere.js'
import { createLeaderBackendRunner } from '../../../src/core/plugins/backend-runner.js'
import { _forgetBackendRecordForTesting, noteBackendHostAsks, noteBackendNamed } from '../../../src/core/plugins/backend-record.js'
import type { BackendHostView } from '../../../src/core/plugins/backend-placement.js'
import { askLeaderPlaces, LeaderAway, type BackendLeaderClient } from '../../../src/replica/backend-leader-client.js'
import { BACKEND_LEADER_PREFIX, BACKEND_PLACEMENT_ASK, INSTALLED_PLUGIN_LEASE_MS, INSTALLED_PLUGIN_LEASE_SLACK_MS } from '../../../src/lib/plugin-backend-names.js'

const roots: string[] = []
const tmp = () => { const d = fs.mkdtempSync(path.join(os.tmpdir(), 'placement-ask-')); roots.push(d); return d }
afterAll(() => { for (const d of roots) fs.rmSync(d, { recursive: true, force: true }) })

const offs: Array<() => void> = []
afterEach(() => { for (const off of offs.splice(0)) off(); setPluginBackendAnswers(null) })

const call = (route: string, hostKey: string, body: Record<string, unknown>) =>
  answerBackendLeader({ hostKey, machineId: null }, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body)

describe('the door', () => {
  it('takes the ask from a host the plugin is not held on, and answers only about that caller', async () => {
    // The plugin is held on no host (the leader runs it itself): any other route refuses this caller.
    setPluginBackendAnswers({ elsewhere: () => null, heldOn: () => null })
    offs.push(registerBackendLeaderRoute('write-probe', async () => ({ status: 200, json: { ok: true } })))
    const asked: Array<[string, string]> = []
    offs.push(installPlacementAsk((id, host) => { asked.push([id, host]); return host === 'home-pc' }))
    expect((await call('write-probe', 'home-pc', { pluginId: 'acme-relay' })).status).toBe(403)
    expect(await call(BACKEND_PLACEMENT_ASK, 'home-pc', { pluginId: 'acme-relay' })).toEqual({ status: 200, json: { ok: true, placed: true } })
    expect(await call(BACKEND_PLACEMENT_ASK, 'dev-box', { pluginId: 'acme-relay' })).toEqual({ status: 200, json: { ok: true, placed: false } })
    expect(asked).toEqual([['acme-relay', 'home-pc'], ['acme-relay', 'dev-box']])
    // A plugin id the door does not take is refused before anything is asked.
    expect((await call(BACKEND_PLACEMENT_ASK, 'home-pc', { pluginId: '../x' })).status).toBe(400)
    expect(asked.length).toBe(2)
  })
})

describe('the runner\'s answer', () => {
  function leader() {
    _forgetBackendRecordForTesting()
    const t = { now: 1_700_000_000_000 }
    const leaderRuns = new Set<string>(['p'])
    // The machine has not reported since the cut: no view of it stands.
    const view = (): BackendHostView => ({ phase: 'error', program: 'replica', server: null })
    // An earlier report of that machine said it asks before it starts a plugin again (the record keeps it).
    const home = tmp()
    noteBackendNamed('p', 'h', home)
    noteBackendHostAsks('h', true, home)
    const runner = createLeaderBackendRunner({
      home, placed: async () => new Map([['p', 'h']]), view, now: () => t.now, strict: () => true, log: () => {},
      settle: async (id) => { leaderRuns[runner.elsewhere(id) ? 'delete' : 'add'](id) },
    })
    return { t, runner, leaderRuns }
  }

  it('is yes only for the machine its last look names, and a yes starts that machine\'s silence again', async () => {
    const l = leader()
    await l.runner.look()
    expect(l.leaderRuns.has('p')).toBe(false)
    expect(l.runner.placedOn('p', 'dev-box')).toBe(false)
    l.t.now += 100_000
    expect(l.runner.placedOn('p', 'h')).toBe(true)
    // Without the ask the leader would take it over at 105 s; the yes at 100 s moved that to 205 s.
    l.t.now += 10_000
    await l.runner.look()
    expect(l.leaderRuns.has('p')).toBe(false)
    l.t.now += INSTALLED_PLUGIN_LEASE_MS + INSTALLED_PLUGIN_LEASE_SLACK_MS
    await l.runner.look()
    expect(l.leaderRuns.has('p')).toBe(true)
    expect(l.runner.fellBack('p')?.kind).toBe('silent')
    // It runs here now: no machine is told it is placed there.
    expect(l.runner.placedOn('p', 'h')).toBe(false)
  })

  it('a no does not move the silence: the leader takes it over at the lease and margin, as before', async () => {
    const l = leader()
    await l.runner.look()
    l.t.now += 100_000
    expect(l.runner.placedOn('p', 'dev-box')).toBe(false)
    l.t.now += 5_000
    await l.runner.look()
    expect(l.leaderRuns.has('p')).toBe(true)
  })
})

describe('the replica\'s client', () => {
  const client = (status: number, json: Record<string, unknown>): BackendLeaderClient => ({ call: async () => ({ status, json }) })

  it('reads yes and no, an older leader\'s 404 as "cannot say", and anything else as the leader away', async () => {
    expect(await askLeaderPlaces(client(200, { ok: true, placed: true }), 'acme-relay')).toBe(true)
    expect(await askLeaderPlaces(client(200, { ok: true, placed: false }), 'acme-relay')).toBe(false)
    expect(await askLeaderPlaces(client(404, { error: 'no such plugin backend route' }), 'acme-relay')).toBeNull()
    await expect(askLeaderPlaces(client(503, {}), 'acme-relay')).rejects.toBeInstanceOf(LeaderAway)
    await expect(askLeaderPlaces(client(200, { ok: true }), 'acme-relay')).rejects.toBeInstanceOf(LeaderAway)
    await expect(askLeaderPlaces(null, 'acme-relay')).rejects.toBeInstanceOf(LeaderAway)
  })
})
