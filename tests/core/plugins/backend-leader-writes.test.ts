/**
 * What a plugin placed on another machine writes to Walnut lands on the leader, as that plugin
 * (experiment plugin_backend_on_host; plugins/backend-leader-writes.ts through the backend door).
 * A real task store, real notes vault and config in a temp home; fake plugin and host names only.
 * The replica side is a real plugin API in a replica's environment whose client reaches the door
 * in this same process, with the process's role flipped to the leader's for the door's answer, so
 * one write is followed from the plugin's call to the leader's store.
 */
import path from 'node:path'
import fs from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('backend-leader-writes-test'))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { bus, EventNames } from '../../../src/core/event-bus.js'
import { IntegrationRegistry } from '../../../src/core/integration-registry.js'
import { PluginContext, type PluginLogger } from '../../../src/core/plugins/plugin-context.js'
import { createServerPluginApi } from '../../../src/core/plugins/server-api.js'
import { setPluginBackendAnswers } from '../../../src/core/plugins/backend-elsewhere.js'
import { BACKEND_LEADER_MAX_BODY, answerBackendLeader, type BackendCaller } from '../../../src/core/plugins/backend-leader-door.js'
import { _resetBackendWritesForTesting, installBackendLeaderWrites } from '../../../src/core/plugins/backend-leader-writes.js'
import { _flushSyncEventsForTesting, syncTaskWrites } from '../../../src/core/plugins/plugin-sync-writes.js'
import { _forgetUnsettledWritesForTesting, writeForwardTuning } from '../../../src/core/plugins/plugin-write-forward.js'
import { PLUGIN_WRITES } from '../../../src/core/plugins/plugin-walnut-writes.js'
import { LeaderAway, setBackendLeaderClient, type BackendLeaderClient } from '../../../src/replica/backend-leader-client.js'
import { addTask, getTask, listTasks } from '../../../src/core/task-manager.js'
import { createTestPluginApi } from '../plugin-test-utils.js'

const PLUGIN = 'acme-mail'
const HOST: BackendCaller = { hostKey: 'old-box', machineId: 'machine-old' }
const logger: PluginLogger = {
  trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn(() => logger),
}
const contexts: PluginContext[] = []
const ENV_KEYS = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_CAPABILITIES'] as const

function replicaEnv(): void {
  process.env.WALNUT_ROLE = 'replica'
  process.env.WALNUT_PLACEMENT = 'host'
  process.env.WALNUT_CAPABILITIES = 'plugin-backends'
}
function leaderEnv(): void {
  for (const k of ENV_KEYS) delete process.env[k]
}

/** The replica's client, wired straight to the leader's door: the door answers as the leader (its role). */
function clientToDoor(from: BackendCaller = HOST, calls: Array<Record<string, unknown>> = []): BackendLeaderClient {
  return {
    async call(route, body) {
      calls.push(body)
      // The door's own bound on a request (backend-leader-door.ts readBody).
      if (Buffer.byteLength(JSON.stringify(body)) > BACKEND_LEADER_MAX_BODY) return { status: 413, json: { error: 'the request is too large' } }
      leaderEnv()
      try {
        const a = await answerBackendLeader(from, 'POST', `/plugin-backend/${route}`, async () => JSON.parse(JSON.stringify(body)))
        return { status: a.status, json: JSON.parse(JSON.stringify(a.json)) as Record<string, unknown> }
      } finally {
        replicaEnv()
      }
    },
  }
}

function pluginApi(options: { taskVisibility?: 'plugin' } = {}) {
  const context = new PluginContext({ id: PLUGIN, dataDir: path.join(WALNUT_HOME, 'plugin-data', PLUGIN), logger })
  contexts.push(context)
  const { api: legacyApi, collected } = createTestPluginApi({ id: PLUGIN, name: 'Acme Mail' })
  return createServerPluginApi({
    context, pluginName: 'Acme Mail', legacyApi, contributions: collected, integrationRegistry: new IntegrationRegistry(), ...options,
  })
}

let removeRoute: () => void

beforeEach(() => {
  leaderEnv()
  removeRoute = installBackendLeaderWrites()
  setPluginBackendAnswers({ elsewhere: (id) => (id === PLUGIN ? 'runs on old-box' : null), heldOn: (id) => (id === PLUGIN ? HOST.hostKey : null) })
  writeForwardTuning.retryDelayMs = 0
})

afterEach(async () => {
  removeRoute()
  setPluginBackendAnswers(null)
  setBackendLeaderClient(null)
  leaderEnv()
  _resetBackendWritesForTesting()
  _forgetUnsettledWritesForTesting()
  _flushSyncEventsForTesting()
  bus.unsubscribe('test-observer')
  for (const c of contexts.splice(0)) await c.dispose().catch(() => undefined)
})

const door = (body: Record<string, unknown>, from: BackendCaller | null = HOST) =>
  answerBackendLeader(from ?? undefined, 'POST', '/plugin-backend/write', async () => JSON.parse(JSON.stringify(body)))

describe('the leader runs a placed plugin\'s write as that plugin', () => {
  it('tasks.create lands in the leader\'s store with the plugin as source and owner, and a repeat of the same op does not create a second task', async () => {
    const seen: Array<{ source: string; task: { id: string } }> = []
    bus.subscribe('test-observer', (e) => { seen.push({ source: e.source, task: (e.data as { task: { id: string } }).task }) }, { global: true, interest: [EventNames.TASK_CREATED] })
    const body = { pluginId: PLUGIN, call: 'tasks.create', args: [{ title: 'Reply about the seed list', project: 'Mail' }], opId: 'op-1', scope: { keepsTasks: true, syncs: false } }

    const first = await door(body)
    expect(first.status).toBe(200)
    const made = (first.json as { result: { id: string; pluginOnly?: boolean } }).result
    const stored = await getTask(made.id)
    expect(stored.title).toBe('Reply about the seed list')
    expect(stored.plugin_only).toBe(PLUGIN)
    expect(seen.map((s) => s.source)).toEqual([`plugin/${PLUGIN}`])

    const again = await door(body)
    expect((again.json as { result: { id: string } }).result.id).toBe(made.id)
    expect((await listTasks()).filter((t) => t.title === 'Reply about the seed list')).toHaveLength(1)
    expect(seen).toHaveLength(1)
  })

  it('a create with the plugin\'s own idempotency key makes one task even when the op id differs (a leader that restarted between two sends)', async () => {
    const args = [{ title: 'Weekly digest', idempotency_key: 'weekly-digest' }]
    const a = await door({ pluginId: PLUGIN, call: 'tasks.create', args, opId: 'op-a' })
    _resetBackendWritesForTesting()
    const b = await door({ pluginId: PLUGIN, call: 'tasks.create', args, opId: 'op-b' })
    expect((a.json as { result: { id: string } }).result.id).toBe((b.json as { result: { id: string } }).result.id)
    expect((await listTasks()).filter((t) => t.title === 'Weekly digest')).toHaveLength(1)
  })

  it('a call from a host the plugin is not held on is refused with 403 and nothing runs', async () => {
    const wrong = await door({ pluginId: PLUGIN, call: 'tasks.create', args: [{ title: 'Should not exist' }], opId: 'op-x' }, { hostKey: 'other-box', machineId: 'machine-other' })
    expect(wrong.status).toBe(403)
    const unplaced = await door({ pluginId: 'acme-calendar', call: 'tasks.create', args: [{ title: 'Should not exist' }], opId: 'op-y' })
    expect(unplaced.status).toBe(403)
    expect(await door({ pluginId: PLUGIN, call: 'tasks.create', args: [{ title: 'Should not exist' }] }, null)).toMatchObject({ status: 403 })
    expect((await listTasks()).some((t) => t.title === 'Should not exist')).toBe(false)
  })

  it('an unknown call is 404, bad arguments 400, and a failing write answers 422 with the plugin\'s own error words', async () => {
    expect((await door({ pluginId: PLUGIN, call: 'tasks.explode', args: [] })).status).toBe(404)
    expect((await door({ pluginId: PLUGIN, call: 'tasks.create', args: 'nope' })).status).toBe(400)
    const missing = await door({ pluginId: PLUGIN, call: 'tasks.appendNote', args: ['no-such-task', 'x'], opId: 'op-m' })
    expect(missing.status).toBe(422)
    expect((missing.json as { error: string }).error).toMatch(/no task|not found/i)
  })

  it('tasks.update and appendNote change the leader\'s task', async () => {
    const { task } = await addTask({ title: 'Shelf labels', project: 'Mail' })
    const updated = await door({ pluginId: PLUGIN, call: 'tasks.update', args: [task.id, { title: 'Shelf labels (final)' }], opId: 'op-u' })
    expect(updated.status).toBe(200)
    expect((await getTask(task.id)).title).toBe('Shelf labels (final)')
    const noted = await door({ pluginId: PLUGIN, call: 'tasks.appendNote', args: [task.id, 'Sent to Alice'], opId: 'op-n' })
    expect(noted.status).toBe(200)
    expect((await getTask(task.id)).note).toContain('Sent to Alice')
  })

  it('a resend after the leader restarted is answered from the applied-ops ledger: a note is appended once', async () => {
    const { task } = await addTask({ title: 'Rye order 7', project: 'Mail' })
    const body = { pluginId: PLUGIN, call: 'tasks.appendNote', args: [task.id, 'Oven timer set'], opId: 'op-restart' }
    const first = await door(body)
    expect(first.status).toBe(200)
    await vi.waitFor(async () => {
      const { lookupApplied } = await import('../../../src/core/offline-merge/ledger.js')
      expect(lookupApplied({ hostKey: HOST.hostKey, home: WALNUT_HOME, opId: `plugin-backend:${PLUGIN}:tasks.appendNote:op-restart` })).not.toBeNull()
    })
    // The leader restarts: its memory of the op is gone.
    _resetBackendWritesForTesting()
    const again = await door(body)
    expect(again).toEqual(first)
    expect(((await getTask(task.id)).note ?? '').split('Oven timer set').length - 1).toBe(1)
    // Its status reads as done from the ledger too.
    const status = await answerBackendLeader(HOST, 'POST', '/plugin-backend/write/status', async () => ({ pluginId: PLUGIN, call: 'tasks.appendNote', opId: 'op-restart' }))
    expect(status.json).toMatchObject({ state: 'done' })
  })

  it('a write still running when the leader stopped is marked cut: the resend to the next leader is refused, its status says so, and the note is appended once', async () => {
    const { markOpsCutByStop } = await import('../../../src/core/offline-merge/ledger.js')
    const { task } = await addTask({ title: 'Seed list 9', project: 'Mail' })
    const table = PLUGIN_WRITES as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>
    const original = table['tasks.appendNote']!
    let release!: () => void
    const held = new Promise<void>((r) => { release = r })
    // It appends, then waits before it answers: the stop cuts it there.
    table['tasks.appendNote'] = async (...a: unknown[]) => { const out = await original(...a); await held; return out }
    try {
      const body = { pluginId: PLUGIN, call: 'tasks.appendNote', args: [task.id, 'Beds watered'], opId: 'op-cut' }
      void door(body)
      await vi.waitFor(async () => expect((await getTask(task.id)).note ?? '').toContain('Beds watered'))
      expect(markOpsCutByStop().marked).toBe(1)
      // The next leader: nothing of this one's memory.
      _resetBackendWritesForTesting()
      table['tasks.appendNote'] = original
      const again = await door(body)
      expect(again.status).toBe(409)
      expect(again.json).toMatchObject({ code: 'op_cut_by_restart' })
      const status = await answerBackendLeader(HOST, 'POST', '/plugin-backend/write/status', async () => ({ pluginId: PLUGIN, call: 'tasks.appendNote', opId: 'op-cut' }))
      expect(status.json).toMatchObject({ state: 'done', answer: { status: 409, json: { code: 'op_cut_by_restart' } } })
      expect(((await getTask(task.id)).note ?? '').split('Beds watered').length - 1).toBe(1)
    } finally {
      table['tasks.appendNote'] = original
      release()
    }
  })

  it('a copy that waited on a first copy which applied nothing runs itself, never answered "running" while nothing runs', async () => {
    const { reserveOp } = await import('../../../src/core/offline-merge/ledger.js')
    const { task } = await addTask({ title: 'Seed list 11', project: 'Mail' })
    const body = { pluginId: PLUGIN, call: 'tasks.appendNote', args: [task.id, 'Shed repainted'], opId: 'op-waited' }
    // The first copy holds the op id (its answer kept nowhere else: this leader's memory of it is gone).
    const first = reserveOp({ hostKey: HOST.hostKey, home: WALNUT_HOME, opId: `plugin-backend:${PLUGIN}:tasks.appendNote:op-waited` }, { route: 'plugin-backend tasks.appendNote' })
    if (!first.owner) throw new Error('expected the owner')
    const { log } = await import('../../../src/logging/index.js')
    const info = vi.spyOn(log.web, 'info')
    const copy = door(body)
    // The copy is waiting on the first one.
    await vi.waitFor(() => expect(info.mock.calls.some(([m]) => String(m).includes('a copy waits for its first copy'))).toBe(true))
    info.mockRestore()
    // It failed: nothing applied.
    first.finish(null)
    const answer = await copy
    expect(answer.status).toBe(200)
    expect(((await getTask(task.id)).note ?? '').split('Shed repainted').length - 1).toBe(1)
  })

  it('config.patch writes the plugin\'s section of the leader\'s config and tells the windows', async () => {
    const heard: unknown[] = []
    bus.subscribe('test-observer', (e) => { heard.push(e.source) }, { global: true, interest: [EventNames.CONFIG_CHANGED] })
    const r = await door({ pluginId: PLUGIN, call: 'config.patch', args: [{ cursor: 'c-42' }], opId: 'op-c' })
    expect(r.status).toBe(200)
    expect(await fs.readFile(CONFIG_FILE, 'utf8')).toMatch(/cursor: c-42/)
    expect(heard).toContain(`plugin/${PLUGIN}`)
  })

  it('events.emit is heard on the leader under the plugin\'s own event name', async () => {
    const heard: string[] = []
    bus.subscribe('test-observer', (e) => { heard.push(e.name) }, { global: true, interest: [`plugin:${PLUGIN}:`] })
    expect((await door({ pluginId: PLUGIN, call: 'events.emit', args: ['inbox.changed', { n: 2 }], opId: 'op-e' })).status).toBe(200)
    expect(heard).toEqual([`plugin:${PLUGIN}:inbox.changed`])
  })
})

describe('from the plugin\'s call on the replica to the leader\'s store', () => {
  it('a placed plugin\'s tasks.create, notes.write and config.patch land on the leader; its note conflict arrives as the plugin\'s own error', async () => {
    const calls: Array<Record<string, unknown>> = []
    replicaEnv()
    setBackendLeaderClient(clientToDoor(HOST, calls))
    const api = pluginApi({ taskVisibility: 'plugin' })

    const task = await api.tasks.create({ title: 'From the old machine', project: 'Mail' })
    expect((await getTask(task.id)).plugin_only).toBe(PLUGIN)
    expect(calls[0]).toMatchObject({ pluginId: PLUGIN, call: 'tasks.create', scope: { keepsTasks: true } })

    const note = await api.notes.write('Mail/digest', '# Digest\n')
    expect(note.created).toBe(true)
    expect(await fs.readFile(path.join(WALNUT_HOME, 'notes', 'Mail', 'digest.md'), 'utf8')).toContain('# Digest')
    await expect(api.notes.write('Mail/digest', 'other', { createOnly: true })).rejects.toMatchObject({ code: 'note_exists', path: 'Mail/digest.md' })

    await api.config.patch({ cursor: 'c-7' })
    expect(await fs.readFile(CONFIG_FILE, 'utf8')).toMatch(/cursor: c-7/)
  })

  it('a config.patch of a key that holds a credential is refused on the old machine, with nothing sent to the leader', async () => {
    const calls: Array<Record<string, unknown>> = []
    replicaEnv()
    setBackendLeaderClient(clientToDoor({ hostKey: 'old-box', machineId: 'machine-old' }, calls))
    setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'jira' ? 'old-box' : null) })
    const context = new PluginContext({ id: 'jira', dataDir: path.join(WALNUT_HOME, 'plugin-data', 'jira'), logger })
    contexts.push(context)
    const { api: legacyApi, collected } = createTestPluginApi({ id: 'jira', name: 'Jira' })
    const api = createServerPluginApi({ context, pluginName: 'Jira', legacyApi, contributions: collected, integrationRegistry: new IntegrationRegistry() })
    // jira keeps its token in its settings (credential-places.ts: auth.token).
    await expect(api.config.patch({ auth: { token: 'not-carried' } })).rejects.toMatchObject({ code: 'credential_not_carried' })
    expect(calls).toEqual([])
    await api.config.patch({ project_key: 'ACME' })
    expect(calls.map((c) => c.call)).toEqual(['config.patch'])
  })

  it('a create the plugin sent no key for gets one from the op id, so a second send of the same call makes one task', async () => {
    const calls: Array<Record<string, unknown>> = []
    let lose = true
    const inner = clientToDoor(HOST, calls)
    // The first answer is lost after the leader ran the call: the replica resends with the same op id.
    setBackendLeaderClient({
      async call(route, body) {
        const answer = await inner.call(route, body)
        if (lose) { lose = false; throw new LeaderAway('answer lost') }
        return answer
      },
    })
    replicaEnv()
    const api = pluginApi()
    const task = await api.tasks.create({ title: 'Lost answer' })
    expect(calls).toHaveLength(2)
    expect(calls[0]!.opId).toBe(calls[1]!.opId)
    expect((calls[0]!.args as Array<{ idempotency_key: string }>)[0]!.idempotency_key).toMatch(/^plugin-backend:acme-mail:/)
    expect((await listTasks()).filter((t) => t.title === 'Lost answer').map((t) => t.id)).toEqual([task.id])
  })

  it('a note whose answer is lost is appended once: the resend reads the op\'s status and returns what the leader did', async () => {
    const { task } = await addTask({ title: 'Rye order thread', project: 'Mail' })
    const calls: Array<{ route: string; body: Record<string, unknown> }> = []
    let lose = true
    const inner = clientToDoor(HOST)
    setBackendLeaderClient({
      async call(route, body) {
        calls.push({ route, body })
        const answer = await inner.call(route, body)
        if (route === 'write' && lose) { lose = false; throw new LeaderAway('answer lost') }
        return answer
      },
    })
    replicaEnv()
    await pluginApi().tasks.appendNote(task.id, 'Shelf labels printed.')
    expect(calls.map((c) => c.route)).toEqual(['write', 'write/status'])
    leaderEnv()
    expect(((await getTask(task.id)).note ?? '').split('Shelf labels printed.').length - 1).toBe(1)
  })

  it('a write that runs longer than the wait is waited for through its status and runs once', async () => {
    const { task } = await addTask({ title: 'Long filing', project: 'Mail' })
    writeForwardTuning.pollMs = 5
    let release!: () => void
    const gate = new Promise<void>((r) => { release = r })
    const original = PLUGIN_WRITES['tasks.appendNote']
    let runs = 0
    const spy = vi.spyOn(PLUGIN_WRITES, 'tasks.appendNote').mockImplementation(async (...a) => { runs++; await gate; return original(...a) })
    const routes: string[] = []
    const inner = clientToDoor(HOST)
    setBackendLeaderClient({
      async call(route, body) {
        routes.push(route)
        if (route !== 'write') return inner.call(route, body)
        // The leader is still working when the replica's wait ends: no answer within it.
        void inner.call(route, body)
        await new Promise((r) => setTimeout(r, 20))
        throw new LeaderAway('no answer within 10 s')
      },
    })
    setTimeout(release, 80)
    replicaEnv()
    try {
      await pluginApi().tasks.appendNote(task.id, 'Filed after a while.')
    } finally { spy.mockRestore(); writeForwardTuning.pollMs = 1_000 }
    expect(runs).toBe(1)
    expect(routes[0]).toBe('write')
    expect(routes.slice(1).every((r) => r === 'write/status')).toBe(true)
    expect(routes.length).toBeGreaterThan(2)
    leaderEnv()
    expect((await getTask(task.id)).note).toContain('Filed after a while.')
  })

  it('after an outcome that is not known, the plugin\'s retry of the same call makes no second task and no second note', async () => {
    const { task } = await addTask({ title: 'Retry thread', project: 'Mail' })
    let cut = true
    const writes: string[] = []
    const inner = clientToDoor(HOST)
    setBackendLeaderClient({
      async call(route, body) {
        if (route === 'write') writes.push(String(body.opId))
        if (cut && route === 'write/status') throw new LeaderAway('the link dropped')
        const answer = await inner.call(route, body)
        if (cut) throw new LeaderAway('the link dropped')
        return answer
      },
    })
    replicaEnv()
    const api = pluginApi()
    await expect(api.tasks.create({ title: 'Made once', project: 'Mail' })).rejects.toMatchObject({ code: 'outcome_unknown' })
    await expect(api.tasks.appendNote(task.id, 'Noted once.')).rejects.toMatchObject({ code: 'outcome_unknown', message: expect.stringMatching(/outcome is not known/) })
    const sentBefore = writes.length
    cut = false
    const made = await api.tasks.create({ title: 'Made once', project: 'Mail' })
    await api.tasks.appendNote(task.id, 'Noted once.')
    // The retries found what the leader did: no write was sent again.
    expect(writes.length).toBe(sentBefore)
    leaderEnv()
    expect((await listTasks()).filter((t) => t.title === 'Made once').map((t) => t.id)).toEqual([made.id])
    expect(((await getTask(task.id)).note ?? '').split('Noted once.').length - 1).toBe(1)
  })

  it('a placed plugin\'s notification and letter land on the leader as that plugin; router.intake is refused with why and sends nothing', async () => {
    const calls: Array<Record<string, unknown>> = []
    replicaEnv()
    setBackendLeaderClient(clientToDoor(HOST, calls))
    const api = pluginApi()
    await api.notifications.notify({ title: 'Three new seed lists', body: 'From Alice', dedupKey: 'seed-lists' } as never)
    const sent = await api.letters.send({ subject: 'Send the seed list reply?', markdown: 'Draft below.', actions: [{ id: 'send', label: 'Send' }] })
    await expect(api.router.intake('mail' as never, 'acme@example.invalid', [{ message: 'm-1' }])).rejects.toMatchObject({
      code: 'needs_leader', message: expect.stringMatching(/router\.intake needs the leader: .*router source, which runs on this machine and not on the leader.*Nothing was taken in/),
    })
    expect(calls.map((c) => c.call)).toEqual(['notifications.notify', 'letters.send'])
    leaderEnv()
    const { listNotifications } = await import('../../../src/core/notifications/store.js')
    const { getLetter } = await import('../../../src/core/human-inbox/store.js')
    expect((await listNotifications()).feed.find((n) => n.title === 'Three new seed lists')).toMatchObject({ dedupKey: expect.stringContaining(PLUGIN) })
    expect((await getLetter(sent.letterId))!.sender).toMatchObject({ pluginId: PLUGIN })
  })

  it('a bulk pull bigger than one request goes in requests under the door\'s limit, in order, and every change lands', async () => {
    const ids: string[] = []
    for (const title of ['Big one', 'Big two', 'Big three']) ids.push((await addTask({ title, project: 'Mail' })).task.id)
    const calls: Array<Record<string, unknown>> = []
    replicaEnv()
    setBackendLeaderClient(clientToDoor(HOST, calls))
    const text = (n: number) => `${'pulled text '.repeat(34_000)}${n}`
    const res = await (await syncTaskWrites(PLUGIN)).updateTasksBulk(ids.map((id, n) => ({ id, patch: { description: text(n) } })))
    expect(res.changed.map((t) => t.id)).toEqual(ids)
    const sent = calls.filter((c) => c.call === 'sync.updateTasksBulk')
    expect(sent.length).toBeGreaterThan(1)
    for (const c of sent) expect(Buffer.byteLength(JSON.stringify(c))).toBeLessThanOrEqual(BACKEND_LEADER_MAX_BODY)
    expect(sent.flatMap((c) => (c.args as Array<Array<{ id: string }>>)[0]!.map((u) => u.id))).toEqual(ids)
    leaderEnv()
    for (const [n, id] of ids.entries()) expect((await getTask(id)).description).toBe(text(n))
  })

  it('a 3 MB notes.writeFile crosses as staged parts and lands in the leader\'s vault byte for byte; parts the leader lost are sent again', async () => {
    const calls: Array<Record<string, unknown>> = []
    const inner = clientToDoor(HOST, calls)
    let dropOnce = true
    setBackendLeaderClient({
      async call(route, body) {
        // The leader restarts between the parts and the write: they are gone, and sent again.
        if (route === 'write' && dropOnce) { dropOnce = false; _resetBackendWritesForTesting() }
        return inner.call(route, body)
      },
    })
    replicaEnv()
    const bytesOut = new Uint8Array(3 * 1024 * 1024).map((_, i) => (i * 31) % 251)
    expect(await pluginApi().notes.writeFile('Mail/attachment.pdf', bytesOut)).toMatchObject({ path: 'Mail/attachment.pdf' })
    const parts = calls.filter((c) => c.index !== undefined)
    const count = (parts[0]!.count as number)
    expect(count).toBeGreaterThan(5)
    expect(parts).toHaveLength(2 * count)
    for (const c of calls) expect(Buffer.byteLength(JSON.stringify(c))).toBeLessThanOrEqual(BACKEND_LEADER_MAX_BODY)
    leaderEnv()
    expect(Buffer.compare(await fs.readFile(path.join(WALNUT_HOME, 'notes', 'Mail', 'attachment.pdf')), Buffer.from(bytesOut))).toBe(0)
  })

  // Review round 2, N4: the leader joins, parses and decodes a staged write on its event loop, so a
  // placed plugin's write is capped low; a 50 MB file used to stall every leader route.
  it('a notes.writeFile past 4 MB is refused on the placed machine in plain words with nothing sent; the leader takes no parts past its cap', async () => {
    const calls: Array<Record<string, unknown>> = []
    setBackendLeaderClient(clientToDoor(HOST, calls))
    replicaEnv()
    await expect(pluginApi().notes.writeFile('Mail/big.pdf', new Uint8Array(5 * 1024 * 1024))).rejects.toThrow(
      'notes.writeFile did not go through: 5 MB is more than a plugin running on another machine may write to Walnut in one call (4 MB); nothing was written')
    expect(calls).toEqual([])
    const part = (count: number) => clientToDoor(HOST, calls).call('write/part', { pluginId: PLUGIN, opId: '7d3f0c8e-1111-4222-8333-944455556666', index: 0, count, data: 'x' })
    expect(await part(14)).toEqual({ status: 413, json: { error: 'a write\'s arguments are at most 6 MB as they cross', code: 'too_large' } })
    expect((await part(12)).status).toBe(200)
    leaderEnv()
    await expect(fs.stat(path.join(WALNUT_HOME, 'notes', 'Mail', 'big.pdf'))).rejects.toThrow()
  })

  it('the sync poll\'s task writes go to the leader, which keeps a task kept local out of a pull and announces what changed', async () => {
    replicaEnv()
    setBackendLeaderClient(clientToDoor())
    const writes = await syncTaskWrites(PLUGIN)
    const heard: string[] = []
    bus.subscribe('test-observer', (e) => { heard.push(e.name) }, { global: true, interest: [EventNames.TASK_CREATED, EventNames.TASK_UPDATED, EventNames.TASK_DELETED] })

    const created = await writes.addTaskFull({ title: 'Pulled from the mailbox', source: 'local', status: 'todo', phase: 'TODO', priority: 'none', category: 'personal', project: 'Mail' } as never)
    expect((await getTask(created.id)).title).toBe('Pulled from the mailbox')
    const patched = await writes.updateTaskRaw(created.id, { title: 'Pulled (renamed)' }, { pulledTags: true })
    expect(patched.changed).toBe(true)
    expect((await getTask(created.id)).title).toBe('Pulled (renamed)')
    const bulk = await writes.updateTasksBulk([{ id: created.id, patch: { description: 'from the server' } }])
    expect(bulk.changed.map((t) => t.id)).toEqual([created.id])
    await writes.deleteTask(created.id)
    await expect(getTask(created.id)).rejects.toThrow()
    expect(heard).toEqual([EventNames.TASK_CREATED, EventNames.TASK_UPDATED, EventNames.TASK_UPDATED, EventNames.TASK_DELETED])
  })

  it('a bulk pull leaves a task kept local untouched as a single write does, and changes the others in order', async () => {
    const { task: kept } = await addTask({ title: 'Kept private', project: 'Mail' })
    const { task: open } = await addTask({ title: 'Open one', project: 'Mail' })
    const { updateTaskRaw } = await import('../../../src/core/task-manager.js')
    await updateTaskRaw(kept.id, { sync_hold: { target: PLUGIN, state: 'chosen', by: 'user' } } as never)
    replicaEnv()
    setBackendLeaderClient(clientToDoor())
    const writes = await syncTaskWrites(PLUGIN)
    const bulk = await writes.updateTasksBulk([
      { id: kept.id, patch: { description: 'pulled over the private one' } },
      { id: open.id, patch: { description: 'pulled' } },
    ])
    expect(bulk.changed.map((t) => t.id)).toEqual([open.id])
    leaderEnv()
    expect((await getTask(kept.id)).description ?? '').toBe('')
    expect((await getTask(open.id)).description).toBe('pulled')
  })

  it('an approval of outside text is the calling plugin\'s own: a target the replica names is not taken', async () => {
    const push = await import('../../../src/core/private-tasks/push-check.js')
    const seen: Array<string | undefined> = []
    const spy = vi.spyOn(push, 'approveOutsideText').mockImplementation(async (_id, _fields, target) => { seen.push(target) })
    try {
      const r = await door({ pluginId: PLUGIN, call: 'sync.approveOutsideText', args: ['t-1', { title: 'Pulled' }, 'acme-other'], opId: 'op-approve' })
      expect(r.status).toBe(200)
      expect(seen).toEqual([PLUGIN])
    } finally { spy.mockRestore() }
  })
})
