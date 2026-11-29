/**
 * Every write of the plugin API goes through `write.run` under its own name (plugin-write-forward.ts
 * createPluginWriter), so it is one implementation (plugin-walnut-writes.ts PLUGIN_WRITES), run on this server or
 * on the leader for a placed backend, and it asks the switch stop's gate (lib/leader-clocks.ts) under its own name.
 * Found by review (2026-11-29): before the writes moved into PLUGIN_WRITES, `tasks.keepInPlugin` asked the gate as
 * `tasks.update` and its own check sat inside an error branch, so a keep during a leader switch's stop wrote on.
 *
 * The source half enumerates the methods from the code (the task API's methods, the public TaskService type, the
 * write table's entries) and fails on a new one that writes another way. The runtime half stops the leader's clocks
 * and calls every method: each write is refused and changes nothing, each read (folders() among them) still answers,
 * on this server and through the leader's door for a placed backend. Fake plugin and task names only.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createMockConstants } from '../../helpers/mock-constants.js'
import { codeOf, spanFrom } from '../leader/switch/clock-scan.js'

vi.mock('../../../src/constants.js', () => createMockConstants('plugin-api-writes-guard-test'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { IntegrationRegistry } from '../../../src/core/integration-registry.js'
import { PluginContext, type PluginLogger } from '../../../src/core/plugins/plugin-context.js'
import { createServerPluginApi } from '../../../src/core/plugins/server-api.js'
import { PLUGIN_WRITES, type PluginWriteScope } from '../../../src/core/plugins/plugin-walnut-writes.js'
import { SYNC_WRITES } from '../../../src/core/plugins/plugin-sync-writes.js'
import { NOTICE_WRITES } from '../../../src/core/plugins/plugin-notice-writes.js'
import { setPluginBackendAnswers } from '../../../src/core/plugins/backend-elsewhere.js'
import { answerBackendLeader, type BackendCaller } from '../../../src/core/plugins/backend-leader-door.js'
import { _resetBackendWritesForTesting, installBackendLeaderWrites } from '../../../src/core/plugins/backend-leader-writes.js'
import { writeForwardTuning } from '../../../src/core/plugins/plugin-write-forward.js'
import { setBackendLeaderClient } from '../../../src/replica/backend-leader-client.js'
import { addTask, getTask, listTasks } from '../../../src/core/task-manager.js'
import { resumeLeaderClocks, stopLeaderClocks } from '../../../src/lib/leader-clocks.js'
import { createTestPluginApi } from '../plugin-test-utils.js'

const ROOT = path.resolve(__dirname, '../../..')
const read = (rel: string) => fs.readFileSync(path.join(ROOT, rel), 'utf8')

/** The task API's reads: none writes, and each reads only through these task-manager functions. */
const READS = ['get', 'list', 'query', 'children', 'folders', 'pinGroups']
const READ_FNS = new Set(['getTask', 'listTasksSlim', 'queryTasksSlim', 'getChildTasks', 'listGroups', 'getCustomTiers'])


/** `name -> body` of every method at the top level of an object literal's span (`{ ... }`). */
function methodsOf(block: string, indent: number): Map<string, string> {
  const out = new Map<string, string>()
  const re = new RegExp(`^ {${indent}}(?:async )?'?([\\w.]+)'?(?:<[^>\\n]*>)?\\(`, 'gm')
  for (const m of block.matchAll(re)) {
    const params = spanFrom(block, m.index! + m[0].length - 1)
    const body = spanFrom(block, params.from + params.text.length, '{', '}')
    out.set(m[1]!, body.text)
  }
  return out
}

/** The `{ ... }` span that follows `marker` in `code`. */
function blockAfter(code: string, marker: string): string {
  const at = code.indexOf(marker)
  expect(at, `${marker} not found: update this guard`).toBeGreaterThan(0)
  return spanFrom(code, at + marker.length - 1, '{', '}').text
}

const serverApi = codeOf(read('src/core/plugins/server-api.ts'))
const tasksBlock = blockAfter(serverApi, '\n    tasks: {')
const taskMethods = methodsOf(tasksBlock, 6)
const writeTable = methodsOf(blockAfter(codeOf(read('src/core/plugins/plugin-walnut-writes.ts')), 'export const PLUGIN_WRITES = {'), 2)
const syncTable = methodsOf(blockAfter(codeOf(read('src/core/plugins/plugin-sync-writes.ts')), 'export const SYNC_WRITES = {'), 2)
const noticeTable = methodsOf(blockAfter(codeOf(read('src/core/plugins/plugin-notice-writes.ts')), 'export const NOTICE_WRITES = {'), 2)
/** Every write the leader runs for a plugin: the plugin API's, the sync poll's and the notices'. */
const ALL_WRITES: Record<string, (scope: PluginWriteScope, ...args: unknown[]) => Promise<unknown>> = { ...PLUGIN_WRITES, ...SYNC_WRITES, ...NOTICE_WRITES } as never
const WRITES = [...taskMethods.keys()].filter((name) => !READS.includes(name))

describe('every write of the plugin task API, from the source', () => {
  it('finds the methods (the parser still reads the file)', () => {
    expect(READS.every((name) => taskMethods.has(name))).toBe(true)
    expect(WRITES.length).toBeGreaterThanOrEqual(12)
    expect([...writeTable.keys()]).toEqual(Object.keys(PLUGIN_WRITES))
  })

  it('the source methods are the public TaskService type\'s methods: a new one is classified here first', () => {
    const service = blockAfter(read('packages/plugin-api/src/server.ts'), 'export interface TaskService {')
    const declared = [...service.matchAll(/^ {2}(\w+)\??\(/gm)].map((m) => m[1]!).sort()
    expect([...taskMethods.keys()].sort()).toEqual(declared)
  })

  it('each write calls write.run once, under its own name, and imports nothing of the task store itself', () => {
    for (const name of WRITES) {
      const body = taskMethods.get(name)!
      const runs = [...body.matchAll(/\bwrite\.run\('([\w.]+)'/g)].map((m) => m[1])
      expect(runs, `tasks.${name}`).toEqual([`tasks.${name}`])
      expect(body, `tasks.${name} writes past write.run`).not.toMatch(/task-manager|\bassertMayWrite\(/)
    }
  })

  it('each read writes nothing: no write.run, and only reading functions of the task store', () => {
    for (const name of READS) {
      const body = taskMethods.get(name)!
      expect(body, `tasks.${name}`).not.toMatch(/\bwrite\.run\(/)
      for (const m of body.matchAll(/const \{([^}]+)\} = await import\('\.\.\/task-manager\.js'\)/g)) {
        for (const fn of m[1]!.split(',').map((s) => s.trim()).filter(Boolean)) expect(READ_FNS, `tasks.${name} imports ${fn}`).toContain(fn)
      }
    }
  })

  it('every write.run in the plugin API names a write-table entry, and the task API\'s are its methods\' own', () => {
    const runs = [...serverApi.matchAll(/\bwrite\.run\('([\w.]+)'/g)].map((m) => m[1]!)
    for (const call of runs) expect(Object.keys(PLUGIN_WRITES), call).toContain(call)
    expect(runs.filter((c) => c.startsWith('tasks.')).sort()).toEqual(WRITES.map((n) => `tasks.${n}`).sort())
    expect(Object.keys(PLUGIN_WRITES).filter((k) => k.startsWith('tasks.')).sort()).toEqual(WRITES.map((n) => `tasks.${n}`).sort())
    // config.patch is the config API's patch; the notes writes are leaderNotes's own names.
    // Only a refusal may come first (a credential key of a placed plugin is never carried to the leader).
    const patch = methodsOf(blockAfter(serverApi, '\n    config: {'), 6).get('patch') ?? ''
    expect(patch).toMatch(/^\{\s*(?:if \([^\n]*\) \{\s*throw [^\n]*\n\s*\}\s*)?await write\.run\('config\.patch'/)
    const notes = codeOf(read('src/core/plugins/plugin-write-forward.ts'))
    for (const m of notes.matchAll(/own\.(\w+) = \([^)]*\) => writer\.run\('([\w.]+)'/g)) expect(m[2], `notes.${m[1]}`).toBe(`notes.${m[1]}`)
  })

  it('each write-table entry, the sync poll\'s and the notices\' too, asks the gate first under its own name', () => {
    expect([...syncTable.keys()]).toEqual(Object.keys(SYNC_WRITES))
    expect([...noticeTable.keys()]).toEqual(Object.keys(NOTICE_WRITES))
    for (const [key, body] of [...writeTable, ...syncTable, ...noticeTable]) {
      const asked = [...body.matchAll(/\bmayWrite\('([\w.]+)'\)/g)].map((m) => m[1])
      expect(body, `${key}: its first statement asks mayWrite('${key}')`).toMatch(new RegExp(`^\\{\\s*mayWrite\\('${key.replace('.', '\\.')}'\\)`))
      for (const name of asked) expect(name, `${key} asks under another name`).toBe(key)
    }
  })
})

// The runtime half: a real task store in a temp home.

const PLUGIN = 'acme-keeper'
const HOST: BackendCaller = { hostKey: 'old-box', machineId: 'machine-old' }
const logger: PluginLogger = {
  trace: vi.fn(), debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn(), fatal: vi.fn(), child: vi.fn(() => logger),
}
const contexts: PluginContext[] = []
const ENV_KEYS = ['WALNUT_ROLE', 'WALNUT_PLACEMENT', 'WALNUT_CAPABILITIES'] as const
const replicaEnv = () => { process.env.WALNUT_ROLE = 'replica'; process.env.WALNUT_PLACEMENT = 'host'; process.env.WALNUT_CAPABILITIES = 'plugin-backends' }
const leaderEnv = () => { for (const k of ENV_KEYS) delete process.env[k] }

function pluginApi() {
  const context = new PluginContext({ id: PLUGIN, dataDir: path.join(WALNUT_HOME, 'plugin-data', PLUGIN), logger })
  contexts.push(context)
  const { api: legacyApi, collected } = createTestPluginApi({ id: PLUGIN, name: 'Acme Keeper' })
  return createServerPluginApi({
    context, pluginName: 'Acme Keeper', legacyApi, contributions: collected, integrationRegistry: new IntegrationRegistry(), taskVisibility: 'plugin',
  })
}
type Api = ReturnType<typeof pluginApi>

/** One call of every write, with arguments that would write without the stop. */
function writeCalls(api: Api, taskId: string, folderId: string): Record<string, () => Promise<unknown>> {
  return {
    create: () => api.tasks.create({ title: 'Should not exist', project: 'Acme' }),
    update: () => api.tasks.update(taskId, { title: 'Renamed in the stop' }),
    keepInPlugin: () => api.tasks.keepInPlugin([taskId], true),
    appendNote: () => api.tasks.appendNote(taskId, 'a note in the stop'),
    appendLog: () => api.tasks.appendLog(taskId, 'a log line in the stop'),
    complete: () => api.tasks.complete(taskId),
    delete: () => api.tasks.delete(taskId),
    createFolder: () => api.tasks.createFolder({ label: 'Stop folder', project: 'Acme' }),
    fileIntoFolder: () => api.tasks.fileIntoFolder(folderId, [{ id: taskId }]),
    fileIntoProject: () => api.tasks.fileIntoProject('Elsewhere', [{ id: taskId }]),
    deleteFolder: () => api.tasks.deleteFolder(folderId),
    ensurePinGroup: () => api.tasks.ensurePinGroup('Stop pins'),
  }
}

function readCalls(api: Api, taskId: string): Record<string, () => Promise<unknown>> {
  return {
    get: () => api.tasks.get(taskId),
    list: () => api.tasks.list({}),
    query: () => api.tasks.query({}),
    children: () => api.tasks.children(taskId),
    folders: () => api.tasks.folders(),
    pinGroups: () => api.tasks.pinGroups(),
  }
}

let removeRoute: () => void
let taskId: string
let folderId: string

beforeEach(async () => {
  leaderEnv()
  removeRoute = installBackendLeaderWrites()
  setPluginBackendAnswers({ elsewhere: (id) => (id === PLUGIN ? 'runs on old-box' : null), heldOn: (id) => (id === PLUGIN ? HOST.hostKey : null) })
  writeForwardTuning.retryDelayMs = 0
  const api = pluginApi()
  taskId = (await addTask({ title: 'Acme invoice', project: 'Acme' })).task.id
  folderId = (await api.tasks.createFolder({ label: 'Invoices', project: 'Acme' })).id
})

afterEach(async () => {
  resumeLeaderClocks()
  removeRoute()
  setPluginBackendAnswers(null)
  setBackendLeaderClient(null)
  leaderEnv()
  _resetBackendWritesForTesting()
  for (const c of contexts.splice(0)) await c.dispose().catch(() => undefined)
})

async function expectStopHolds(api: Api): Promise<void> {
  const before = JSON.stringify(await listTasks())
  const foldersBefore = JSON.stringify(await api.tasks.folders())
  const writes = writeCalls(api, taskId, folderId)
  // The table is every write the source has: a new method gets its call here.
  expect(Object.keys(writes).sort()).toEqual([...WRITES].sort())
  expect(Object.keys(api.tasks).sort()).toEqual([...WRITES, ...READS].sort())
  stopLeaderClocks()
  for (const [name, call] of Object.entries(writes)) {
    await expect(call(), `tasks.${name}`).rejects.toThrow(new RegExp(`tasks\\.${name}: this server is stopping for a leader switch`))
  }
  for (const [name, call] of Object.entries(readCalls(api, taskId))) await expect(call(), `tasks.${name}`).resolves.toBeDefined()
  expect((await api.tasks.folders()).map((f) => f.id)).toContain(folderId)
  await expect(api.config.patch({ mode: 'stop' })).rejects.toThrow(/config\.patch: this server is stopping for a leader switch/)
  resumeLeaderClocks()
  leaderEnv()
  expect(JSON.stringify(await listTasks())).toBe(before)
  expect(JSON.stringify(await api.tasks.folders())).toBe(foldersBefore)
  expect((await getTask(taskId)).title).toBe('Acme invoice')
}

describe('a leader switch\'s stop, at run time', () => {
  it('every entry of the write tables (the plugin API\'s, the sync poll\'s, the notices\') is refused under its own name; folders() still answers', async () => {
    const scope: PluginWriteScope = { pluginId: PLUGIN, keepsTasks: true, syncs: async () => true }
    const names = Object.keys(ALL_WRITES)
    expect(names.length).toBe(Object.keys(PLUGIN_WRITES).length + Object.keys(SYNC_WRITES).length + Object.keys(NOTICE_WRITES).length)
    const before = JSON.stringify(await listTasks())
    stopLeaderClocks()
    for (const name of names) {
      await expect(ALL_WRITES[name]!(scope, taskId, { title: 'In the stop' }), name).rejects.toThrow(new RegExp(`^${name.replace('.', '\\.')}: this server is stopping for a leader switch`))
    }
    expect((await pluginApi().tasks.folders()).map((f) => f.id)).toContain(folderId)
    resumeLeaderClocks()
    expect(JSON.stringify(await listTasks())).toBe(before)
  })

  it('on this server every task write is refused under its own name and writes nothing; folders() and the other reads answer', async () => {
    await expectStopHolds(pluginApi())
  })

  it('on a placed backend the leader refuses each write the same way, through its door, and its machine writes no copy', async () => {
    const routes: string[] = []
    setBackendLeaderClient({
      async call(route, body) {
        routes.push(`${route} ${(body as { call?: string }).call}`)
        leaderEnv()
        try {
          const a = await answerBackendLeader(HOST, 'POST', `/plugin-backend/${route}`, async () => JSON.parse(JSON.stringify(body)))
          return { status: a.status, json: JSON.parse(JSON.stringify(a.json)) as Record<string, unknown> }
        } finally { replicaEnv() }
      },
    })
    replicaEnv()
    await expectStopHolds(pluginApi())
    // Each write and the config patch crossed to the leader's door (two sends each: the first and its resend).
    expect(new Set(routes)).toEqual(new Set([...WRITES.map((n) => `write tasks.${n}`), 'write config.patch']))
  })
})
