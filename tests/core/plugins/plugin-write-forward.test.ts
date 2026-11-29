/**
 * A plugin placed on another machine (experiment plugin_backend_on_host) writes to the leader, never
 * into this machine's copies (plugins/plugin-write-forward.ts). A real plugin API in a replica's
 * environment with a fake client: the calls reach the client, and the local task store, config and
 * notes vault stay as they were. With the leader away the call says so and writes nothing; on any
 * server that is not such a replica the local path runs unchanged. Fake plugin and names only.
 */
import path from 'node:path'
import fs from 'node:fs/promises'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('plugin-write-forward-test'))

import { CONFIG_FILE, WALNUT_HOME } from '../../../src/constants.js'
import { bus } from '../../../src/core/event-bus.js'
import { IntegrationRegistry } from '../../../src/core/integration-registry.js'
import { PluginContext, type PluginLogger } from '../../../src/core/plugins/plugin-context.js'
import { createServerPluginApi } from '../../../src/core/plugins/server-api.js'
import { syncTaskWrites } from '../../../src/core/plugins/plugin-sync-writes.js'
import { _forgetUnsettledWritesForTesting, needsLeader, writeForwardTuning } from '../../../src/core/plugins/plugin-write-forward.js'
import { LeaderAway, setBackendLeaderClient, type BackendLeaderClient } from '../../../src/replica/backend-leader-client.js'
import { addTask, listTasks } from '../../../src/core/task-manager.js'
import * as taskManager from '../../../src/core/task-manager.js'
import { createTestPluginApi } from '../plugin-test-utils.js'

const PLUGIN = 'acme-mail'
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

function pluginApi() {
  const context = new PluginContext({ id: PLUGIN, dataDir: path.join(WALNUT_HOME, 'plugin-data', PLUGIN), logger })
  contexts.push(context)
  const { api: legacyApi, collected } = createTestPluginApi({ id: PLUGIN, name: 'Acme Mail' })
  return createServerPluginApi({ context, pluginName: 'Acme Mail', legacyApi, contributions: collected, integrationRegistry: new IntegrationRegistry() })
}

interface Sent { route: string; body: Record<string, any> }

function fakeClient(answer: (sent: Sent) => { status: number; json: Record<string, unknown> } | Error): { client: BackendLeaderClient; sent: Sent[] } {
  const sent: Sent[] = []
  return {
    sent,
    client: {
      async call(route, body) {
        sent.push({ route, body })
        const a = answer({ route, body })
        if (a instanceof Error) throw a
        return a
      },
    },
  }
}

const exists = (p: string) => fs.stat(p).then(() => true, () => false)
/** The file's bytes, or null when there is none: the store seeds the config at its first use, so compare before and after. */
const bytes = (p: string) => fs.readFile(p, 'utf8').catch(() => null)

beforeEach(() => { writeForwardTuning.retryDelayMs = 0 })

afterEach(async () => {
  setBackendLeaderClient(null)
  _forgetUnsettledWritesForTesting()
  for (const k of ENV_KEYS) delete process.env[k]
  bus.unsubscribe('test-observer')
  for (const c of contexts.splice(0)) await c.dispose().catch(() => undefined)
})

describe('a placed backend\'s writes go to the leader and change nothing here', () => {
  it('tasks, notes, config and events reach the client; the local store, config and vault stay as they were', async () => {
    await addTask({ title: 'Already here', project: 'Mail' })
    const tasksBefore = JSON.stringify(await listTasks())
    const configBefore = await bytes(CONFIG_FILE)
    const { client, sent } = fakeClient(({ body }) => ({
      status: 200,
      json: { result: body.call === 'tasks.create' ? { id: 'remote-1', title: 'Draft the Acme reply' } : body.call === 'notes.write' ? { path: 'Mail/digest.md', hash: 'h', id: 'n1', created: true } : undefined },
    }))
    setBackendLeaderClient(client)
    replicaEnv()
    const api = pluginApi()
    const heard: string[] = []
    bus.subscribe('test-observer', (e) => { heard.push(e.name) }, { global: true, interest: [`plugin:${PLUGIN}:`] })

    expect(await api.tasks.create({ title: 'Draft the Acme reply', project: 'Mail' })).toMatchObject({ id: 'remote-1' })
    await api.tasks.update('t-1', { title: 'x' })
    await api.tasks.appendNote('t-1', 'a note')
    await api.tasks.complete('t-1')
    await api.tasks.delete('t-1')
    expect(await api.notes.write('Mail/digest', '# Digest\n')).toMatchObject({ created: true })
    await api.config.patch({ cursor: 'c-1' })
    api.events.emit('inbox.changed', { n: 1 })
    await new Promise((resolve) => setTimeout(resolve, 20))

    expect(sent.map((s) => `${s.route}:${s.body.call}`)).toEqual([
      'write:tasks.create', 'write:tasks.update', 'write:tasks.appendNote', 'write:tasks.complete', 'write:tasks.delete',
      'write:notes.write', 'write:config.patch', 'write:events.emit',
    ])
    expect(sent.every((s) => s.body.pluginId === PLUGIN && typeof s.body.opId === 'string' && s.body.opId.length > 0)).toBe(true)
    expect(sent[0]!.body.args[0]).toMatchObject({ title: 'Draft the Acme reply', idempotency_key: expect.stringMatching(/^plugin-backend:acme-mail:/) })
    expect(sent[5]!.body.args).toEqual(['Mail/digest', '# Digest\n'])
    expect(sent[6]!.body.args).toEqual([{ cursor: 'c-1' }])

    expect(JSON.stringify(await listTasks())).toBe(tasksBefore)
    expect(await bytes(CONFIG_FILE)).toBe(configBefore)
    expect(await exists(path.join(WALNUT_HOME, 'notes', 'Mail', 'digest.md'))).toBe(false)
    // The plugin's own listeners here still hear its event; the leader gets it too.
    expect(heard).toEqual([`plugin:${PLUGIN}:inbox.changed`])
  })

  it('with the leader away every write says it did not go through, writes nothing here, and is sent twice with one op id', async () => {
    const { client, sent } = fakeClient(() => new LeaderAway('the link is down', false))
    setBackendLeaderClient(client)
    replicaEnv()
    const api = pluginApi()
    const before = JSON.stringify(await listTasks())
    const configBefore = await bytes(CONFIG_FILE)

    for (const call of [
      () => api.tasks.create({ title: 'Lost one' }),
      () => api.tasks.appendNote('t-1', 'x'),
      () => api.notes.write('Mail/lost', 'x'),
      () => api.config.patch({ a: 1 }),
    ]) {
      await expect(call()).rejects.toThrow(/did not go through: the leader is away \(the link is down\); nothing was written on this machine/)
    }
    expect(sent).toHaveLength(8)
    expect(sent[0]!.body.opId).toBe(sent[1]!.body.opId)
    expect(sent[0]!.body.opId).not.toBe(sent[2]!.body.opId)
    expect(JSON.stringify(await listTasks())).toBe(before)
    expect(await bytes(CONFIG_FILE)).toBe(configBefore)
    expect(await exists(path.join(WALNUT_HOME, 'notes', 'Mail', 'lost.md'))).toBe(false)
  })

  it('with no link to the leader yet the write says so and writes nothing', async () => {
    setBackendLeaderClient(null)
    replicaEnv()
    const api = pluginApi()
    await expect(api.tasks.create({ title: 'No link' })).rejects.toMatchObject({ code: 'leader_away', message: expect.stringMatching(/leader is away \(this machine has no link to it yet\)/) })
    expect((await listTasks()).some((t) => t.title === 'No link')).toBe(false)
  })

  it('a resend after a lost answer first asks the op\'s status, then reaches the leader with the same op id and key', async () => {
    let n = 0
    const { client, sent } = fakeClient(({ route }) => (route === 'write/status' ? { status: 200, json: { state: 'unknown' } }
      : ++n === 1 ? new LeaderAway('cut') : { status: 200, json: { result: { id: 'remote-9' } } }))
    setBackendLeaderClient(client)
    replicaEnv()
    expect(await pluginApi().tasks.create({ title: 'Once' })).toEqual({ id: 'remote-9' })
    expect(sent.map((s) => s.route)).toEqual(['write', 'write/status', 'write'])
    expect(new Set(sent.map((s) => s.body.opId)).size).toBe(1)
    expect(sent[0]!.body.args[0].idempotency_key).toBe(sent[2]!.body.args[0].idempotency_key)
  })

  it('a request that may have reached the leader says its outcome is not known; the same call again keeps its op id and returns what the leader did', async () => {
    let cut = true
    const { client, sent } = fakeClient(({ route }) => {
      if (cut) return new LeaderAway('no answer within 10 s')
      return route === 'write/status' ? { status: 200, json: { state: 'done', answer: { status: 200, json: { result: { id: 'remote-3' } } } } } : new Error('never sent again')
    })
    setBackendLeaderClient(client)
    replicaEnv()
    const api = pluginApi()
    await expect(api.tasks.create({ title: 'Maybe made' })).rejects.toMatchObject({ code: 'outcome_unknown', message: expect.stringMatching(/its outcome is not known \(the leader is away \(no answer within 10 s\)\)/) })
    const opId = sent[0]!.body.opId
    cut = false
    expect(await api.tasks.create({ title: 'Maybe made' })).toEqual({ id: 'remote-3' })
    expect(sent.at(-1)).toMatchObject({ route: 'write/status', body: { opId } })
    // Another call (other arguments) is another write: a new op id.
    cut = true
    await expect(api.tasks.create({ title: 'Something else' })).rejects.toMatchObject({ code: 'outcome_unknown' })
    expect(sent.at(-1)!.body.opId).not.toBe(opId)
  })

  it('what the leader answers is the plugin\'s own error: a failed write, a refusal, an older leader, a note conflict', async () => {
    const answers: Array<{ status: number; json: Record<string, unknown> }> = [
      { status: 422, json: { error: 'tasks.update: task t-9 is kept local; a sync plugin cannot change it', name: 'Error', fields: {} } },
      { status: 403, json: { error: 'acme-mail runs on other-box, not on old-box', code: 'not_placed_here' } },
      { status: 404, json: { error: 'no such plugin backend route: /plugin-backend/write' } },
      { status: 422, json: { error: 'changed', name: 'NoteConflictError', code: 'note_conflict', fields: { path: 'Mail/digest.md', currentHash: 'abc' } } },
    ]
    setBackendLeaderClient(fakeClient(() => answers.shift()!).client)
    replicaEnv()
    const api = pluginApi()
    await expect(api.tasks.update('t-9', { title: 'x' })).rejects.toThrow('kept local')
    await expect(api.tasks.update('t-9', { title: 'x' })).rejects.toMatchObject({ code: 'not_placed_here', message: expect.stringContaining('refused by the leader') })
    await expect(api.tasks.update('t-9', { title: 'x' })).rejects.toMatchObject({ code: 'needs_leader' })
    await expect(api.notes.write('Mail/digest', 'x', { expectedHash: 'old' })).rejects.toMatchObject({ name: 'NoteConflictError', code: 'note_conflict', path: 'Mail/digest.md', currentHash: 'abc' })
  })

  it('a file, notifications and letters go to the leader by name and write nothing here; router.intake says why it is not carried', async () => {
    const { client, sent } = fakeClient(({ body }) => ({ status: 200, json: { result: body.call === 'letters.send' ? { letterId: 'l-1', outcome: 'letter' } : body.call === 'notes.writeFile' ? { path: 'Mail/logo.png' } : undefined } }))
    setBackendLeaderClient(client)
    replicaEnv()
    const api = pluginApi()
    expect(await api.notes.writeFile('Mail/logo.png', new Uint8Array([1, 2, 3]))).toEqual({ path: 'Mail/logo.png' })
    await api.notifications.notify({ title: 'Hello', body: 'x', dedupKey: 'k' } as never)
    await api.notifications.dismiss('k')
    expect(await api.letters.send({ subject: 'Hi', actions: [{ id: 'ok', label: 'OK' }] })).toEqual({ letterId: 'l-1', outcome: 'letter' })
    await expect(api.router.intake('mail' as never, 'acme@example.invalid', [])).rejects.toMatchObject({ code: 'needs_leader', message: expect.stringMatching(/not on the leader/) })
    expect(sent.map((s) => s.body.call)).toEqual(['notes.writeFile', 'notifications.notify', 'notifications.dismiss', 'letters.send'])
    // Bytes cross as base64.
    expect(sent[0]!.body.args).toEqual(['Mail/logo.png', { $bytes: Buffer.from([1, 2, 3]).toString('base64') }])
    expect(await exists(path.join(WALNUT_HOME, 'notes', 'Mail', 'logo.png'))).toBe(false)
  })

  it('the sync poll\'s task writes are sent to the leader by name, and the copies are not touched', async () => {
    const { client, sent } = fakeClient(({ body }) => ({ status: 200, json: { result: { changed: body.call === 'sync.updateTasksBulk' ? [] : true } } }))
    setBackendLeaderClient(client)
    replicaEnv()
    const before = JSON.stringify(await listTasks())
    const w = await syncTaskWrites(PLUGIN)
    await w.updateTaskRaw('t-1', { title: 'x' }, { pulledTags: true })
    await w.addTaskFull({ title: 'y' } as never)
    await w.deleteTask('t-1')
    await w.updateTasksBulk([{ id: 't-1', patch: { description: 'd' } }])
    await w.approveOutsideText('t-1', { title: 'x' }, 'acme-other')
    // The approval's target is never sent: the leader takes the calling plugin.
    expect(sent[4]!.body.args).toEqual(['t-1', { title: 'x' }])
    expect(sent.map((s) => s.body.call)).toEqual(['sync.updateTaskRaw', 'sync.addTaskFull', 'sync.deleteTask', 'sync.updateTasksBulk', 'sync.approveOutsideText'])
    expect(sent[0]!.body.args).toEqual(['t-1', { title: 'x' }, { pulledTags: true }])
    expect(sent[0]!.body.scope).toEqual({ keepsTasks: false, syncs: true })
    await expect(w.updateTaskRaw('t-1', (() => ({ title: 'z' })) as never)).rejects.toThrow(/needs the leader/)
    expect(JSON.stringify(await listTasks())).toBe(before)
  })
})

describe('everywhere else the local path runs, unchanged', () => {
  it('a leader (no capability) writes its own stores and never asks the client', async () => {
    const { client, sent } = fakeClient(() => new Error('the client must not be used'))
    setBackendLeaderClient(client)
    const api = pluginApi()

    const task = await api.tasks.create({ title: 'Made here', project: 'Mail' })
    expect((await listTasks()).map((t) => t.id)).toContain(task.id)
    await api.tasks.appendNote(task.id, 'noted here')
    await api.config.patch({ cursor: 'local' })
    expect(await fs.readFile(CONFIG_FILE, 'utf8')).toMatch(/cursor: local/)
    expect((await api.notes.write('Mail/local', 'hello')).created).toBe(true)
    expect(await exists(path.join(WALNUT_HOME, 'notes', 'Mail', 'local.md'))).toBe(true)
    // notes.writeFile is not refused: it is the notes service's own answer (this name is no attachment type).
    await expect(api.notes.writeFile('Mail/x.exe', new Uint8Array([1]))).rejects.toMatchObject({ code: 'unsupported_type' })
    expect(() => needsLeader('letters.send')).not.toThrow()
    expect(sent).toEqual([])
  })

  it('a replica without the capability keeps its own refusals (a note write is "not available on a replica")', async () => {
    process.env.WALNUT_ROLE = 'replica'
    process.env.WALNUT_PLACEMENT = 'host'
    setBackendLeaderClient(fakeClient(() => new Error('the client must not be used')).client)
    const api = pluginApi()
    await expect(api.notes.write('Mail/x', 'y')).rejects.toMatchObject({ code: 'replica' })
  })

  it('the sync poll\'s writes are the task manager\'s own functions', async () => {
    const w = await syncTaskWrites(PLUGIN)
    expect(w.addTaskFull).toBe(taskManager.addTaskFull)
    expect(w.deleteTask).toBe(taskManager.deleteTask)
    expect(w.updateTasksBulk).toBe(taskManager.updateTasksBulk)
  })
})
