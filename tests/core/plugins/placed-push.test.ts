/**
 * The push direction of a sync plugin placed on another machine (plugins/placed-push.ts): the sync
 * poll's push retry runs where the plugin runs, and what it writes (the remote id, the server time,
 * the sync error, the remote-id ledger, a remote delete's confirmation) reaches the leader as that
 * plugin, never this machine's copy. A real task store in a temp home; the replica's client reaches
 * the leader's door in this same process, with the role flipped for the door's answer, so a task-store
 * write made while the process is the replica is a write into the copy. Fake plugin and names only.
 */
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('placed-push-test'))

import { registry } from '../../../src/core/integration-registry.js'
import { setPluginBackendAnswers } from '../../../src/core/plugins/backend-elsewhere.js'
import { answerBackendLeader, type BackendCaller } from '../../../src/core/plugins/backend-leader-door.js'
import { _resetBackendWritesForTesting, installBackendLeaderWrites } from '../../../src/core/plugins/backend-leader-writes.js'
import { _flushSyncEventsForTesting, syncTaskWrites } from '../../../src/core/plugins/plugin-sync-writes.js'
import { _forgetUnrecordedPushesForTesting } from '../../../src/core/plugins/placed-push.js'
import { _forgetUnsettledWritesForTesting, writeForwardTuning } from '../../../src/core/plugins/plugin-write-forward.js'
import { LeaderAway, setBackendLeaderClient } from '../../../src/replica/backend-leader-client.js'
import * as tm from '../../../src/core/task-manager.js'
import * as outwardSend from '../../../src/core/plugins/outward-send.js'
import { getRemoteLink, recordRemoteLink, listUnconfirmedRemoteDeletes } from '../../../src/core/task-remote-links.js'
import { createMockPlugin, createNoopSync } from '../plugin-test-utils.js'

const PLUGIN = 'acme-tracker'
const HOST: BackendCaller = { hostKey: 'old-box', machineId: 'machine-old' }
const ENV_KEYS = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_CAPABILITIES'] as const
const replicaEnv = () => { process.env.WALNUT_ROLE = 'replica'; process.env.WALNUT_PLACEMENT = 'host'; process.env.WALNUT_CAPABILITIES = 'plugin-backends' }
const leaderEnv = () => { for (const k of ENV_KEYS) delete process.env[k] }

/** Writes of the task store made while this process is the replica: into its copy. */
let copyWrites: string[] = []
let lose: (route: string, body: Record<string, unknown>) => boolean = () => false
const routes: string[] = []
let removeRoute: () => void
const sync = createNoopSync()
const outward = { created: 0, pushed: 0 }

beforeEach(() => {
  leaderEnv()
  copyWrites = []; routes.length = 0; outward.created = 0; outward.pushed = 0; lose = () => false
  removeRoute = installBackendLeaderWrites()
  setPluginBackendAnswers({ elsewhere: (id) => (id === PLUGIN ? 'runs on old-box' : null), heldOn: (id) => (id === PLUGIN ? HOST.hostKey : null) })
  writeForwardTuning.retryDelayMs = 0
  sync.createTask = async () => { outward.created++; return { [PLUGIN]: { id: 'ACME-7' } } }
  sync.pushTask = async () => { outward.pushed++; return { serverTimestamp: '2026-11-29T10:00:00.000Z', ext: { [PLUGIN]: { id: 'ACME-7', rev: 2 } } } }
  if (registry.has(PLUGIN)) registry.unregister(PLUGIN)
  registry.register(PLUGIN, createMockPlugin({ id: PLUGIN, sync }))
  for (const fn of ['updateTaskRaw', 'updateTasksBulk', 'addTaskFull'] as const) {
    const original = tm[fn] as (...a: unknown[]) => unknown
    vi.spyOn(tm, fn).mockImplementation(((...a: unknown[]) => {
      if (process.env.WALNUT_ROLE === 'replica') copyWrites.push(fn)
      return original(...a)
    }) as never)
  }
  setBackendLeaderClient({
    async call(route, body) {
      routes.push(`${route} ${String(body.call ?? '')}`)
      leaderEnv()
      try {
        const a = await answerBackendLeader(HOST, 'POST', `/plugin-backend/${route}`, async () => JSON.parse(JSON.stringify(body)))
        if (lose(route, body)) throw new LeaderAway('the answer was lost')
        return { status: a.status, json: JSON.parse(JSON.stringify(a.json)) as Record<string, unknown> }
      } finally { replicaEnv() }
    },
  })
})

afterEach(() => {
  vi.restoreAllMocks()
  removeRoute()
  setPluginBackendAnswers(null)
  setBackendLeaderClient(null)
  leaderEnv()
  _resetBackendWritesForTesting()
  _forgetUnsettledWritesForTesting()
  _forgetUnrecordedPushesForTesting()
  _flushSyncEventsForTesting()
  registry.unregister(PLUGIN)
})

async function seed(ext?: Record<string, unknown>, syncError?: string): Promise<string> {
  const { task } = await tm.addTask({ title: 'Ship the Acme fix', project: 'Acme', source: PLUGIN, _skipPluginOps: true } as never)
  if (ext || syncError) await tm.updateTaskRaw(task.id, { ...(ext ? { ext } : {}), ...(syncError ? { sync_error: syncError } : {}) })
  return task.id
}

describe('a placed sync plugin\'s push retry', () => {
  it('a create runs here once; its remote id, the ledger and the cleared error land on the leader, and the copy is not written', async () => {
    const id = await seed(undefined, 'the tracker was away')
    replicaEnv()
    const writes = await syncTaskWrites(PLUGIN)
    expect(await writes.autoPush(await tm.getTask(id))).toEqual({ success: true })
    expect(outward.created).toBe(1)
    expect(routes).toEqual(['write sync.recordPush'])
    expect(copyWrites).toEqual([])
    leaderEnv()
    const row = await tm.getTask(id)
    expect(row.ext).toEqual({ [PLUGIN]: { id: 'ACME-7' } })
    expect(row.sync_error ?? null).toBeNull()
    expect(getRemoteLink(PLUGIN, 'ACME-7')).toMatchObject({ task_id: id, state: 'owned' })
  })

  it('a push of a task with a remote id records the server time and the merged ext on the leader; a failed one records its error there', async () => {
    const id = await seed({ [PLUGIN]: { id: 'ACME-7', rev: 1 } }, 'old error')
    replicaEnv()
    const writes = await syncTaskWrites(PLUGIN)
    expect(await writes.autoPush(await tm.getTask(id))).toEqual({ success: true })
    leaderEnv()
    let row = await tm.getTask(id)
    expect((row as unknown as { _syncedAt?: string })._syncedAt).toBe('2026-11-29T10:00:00.000Z')
    expect(row.ext).toEqual({ [PLUGIN]: { id: 'ACME-7', rev: 2 } })
    expect(row.sync_error ?? null).toBeNull()

    sync.pushTask = async () => { throw new Error('the tracker refused the field') }
    replicaEnv()
    expect(await writes.autoPush(await tm.getTask(id))).toEqual({ success: false, error: 'the tracker refused the field' })
    expect(copyWrites).toEqual([])
    leaderEnv()
    row = await tm.getTask(id)
    expect(row.sync_error).toBe('the tracker refused the field')
  })

  // Review round 3 (R1): the list lookup Walnut runs for the push (task-manager.ts detectListMigration,
  // To-Do's resolveListIdImpl) renews an expired token with MSAL's POST. Outside the plugin's scope the
  // network guard refused it there, the lookup swallowed the refusal, and the task stayed in its old list.
  it('the list lookup runs as the plugin: an expired token is renewed as a read there, and the move is still made', async () => {
    const id = await seed({ [PLUGIN]: { id: 'ACME-7', rev: 1 } })
    const seen: unknown[] = []
    vi.spyOn(tm, 'detectListMigration').mockImplementation(async () => {
      seen.push(outwardSend.currentPluginId())
      // What To-Do's getAccessToken does with an expired token (microsoft-todo.ts): the renewal as a read.
      seen.push(outwardSend.asAccountRead({ method: 'POST', host: 'login.microsoftonline.com' }, () => outwardSend.placedPluginWriteRefusal(true, { method: 'POST', host: 'login.microsoftonline.com' })))
      return true
    })
    const titles: string[] = []
    sync.updateTitle = async (_task, title) => { titles.push(title) }
    replicaEnv()
    const writes = await syncTaskWrites(PLUGIN)
    expect(await writes.autoPush(await tm.getTask(id))).toEqual({ success: true })
    // The plugin's scope, and the renewal goes as the read it names (null: no refusal).
    expect(seen).toEqual([PLUGIN, null])
    expect(titles).toEqual(['Ship the Acme fix'])
  })

  it('a create whose record was lost is recorded before the task is pushed again: no second create, one remote id', async () => {
    const id = await seed()
    lose = (route) => route === 'write' || route === 'write/status'
    replicaEnv()
    const writes = await syncTaskWrites(PLUGIN)
    await expect(writes.autoPush(await tm.getTask(id))).rejects.toMatchObject({ code: 'outcome_unknown' })
    lose = () => false
    // The next tick: the task still reads as never created on this machine's copy.
    expect(await writes.autoPush(await tm.getTask(id))).toEqual({ success: true })
    expect(outward.created).toBe(1)
    leaderEnv()
    expect((await tm.getTask(id)).ext).toEqual({ [PLUGIN]: { id: 'ACME-7' } })
  })

  it('a remote delete\'s confirmation goes to the leader\'s ledger', async () => {
    recordRemoteLink({ source: PLUGIN, remoteId: 'ACME-9', taskId: 'gone-task', state: 'deleted' })
    expect(listUnconfirmedRemoteDeletes(PLUGIN).map((l) => l.remote_id)).toEqual(['ACME-9'])
    replicaEnv()
    await (await syncTaskWrites(PLUGIN)).confirmRemoteDelete('ACME-9')
    expect(routes).toEqual(['write sync.confirmRemoteDelete'])
    leaderEnv()
    expect(listUnconfirmedRemoteDeletes(PLUGIN)).toEqual([])
  })

  it('everywhere else the poll\'s push is the task manager\'s own, unchanged', async () => {
    const writes = await syncTaskWrites(PLUGIN)
    expect(writes.autoPush).toBe(tm.autoPushIfConfigured)
    expect(path.basename(import.meta.url)).toContain('placed-push')
  })
})
