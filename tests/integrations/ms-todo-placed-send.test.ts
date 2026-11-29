/**
 * The To-Do plugin's writes on a host replica that runs it for its leader: each push of a task is one
 * counted send (plugins/outward-send.ts), a create keyed by the Walnut task and an update by its
 * revision, so a retry or the same task pushed twice never creates a second item; a delete and its
 * later confirm are one send; Graph's 4xx (in the error's words) took nothing, so the key goes again
 * under the next attempt. The service functions are the test's mocks, each making one write the
 * network guard counts; the leader's side is the real route module on a fake permit. Fake names only.
 */
import { describe, it, expect, beforeEach, afterEach, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ms-todo-placed-send'))

const graph: string[] = []
let failNext: string | null = null
/** One write to Graph, as the real functions make it (through the network guard). */
async function graphWrite(what: string): Promise<void> {
  if (failNext) { const e = failNext; failNext = null; throw new Error(e) }
  graph.push(what)
  await fetch('https://graph.example.test/v1.0/me/todo', { method: 'POST' })
}
vi.mock('../../src/integrations/microsoft-todo.js', () => ({
  autoPushTask: async (task: { id: string }) => { await graphWrite(`push ${task.id}`); return { msTaskId: 'ms-1', listId: 'list-1' } },
  deleteMsTodoTask: async (listId: string, id: string) => { await graphWrite(`delete ${listId}/${id}`) },
  renameListByName: async (from: string, to: string) => { await graphWrite(`rename ${from}->${to}`) },
  deleteListForProject: async (args: { project: string }) => { await graphWrite(`delete-list ${args.project}`) },
  registerDeletedMsIds: async () => {},
}))

const realFetch = globalThis.fetch
globalThis.fetch = (async () => new Response('{}')) as typeof fetch

const doors = await import('../../src/core/leader/switch/doors.js')
const { answerBackendLeader } = await import('../../src/core/plugins/backend-leader-door.js')
const { installBackendLeaderSends } = await import('../../src/core/plugins/backend-leader-sends.js')
const { setPluginBackendAnswers } = await import('../../src/core/plugins/backend-elsewhere.js')
const { installReplicaLeaderSends } = await import('../../src/replica/leader-sends.js')
const { openSendJournal, sendJournalFile, _forgetSendJournalsForTesting } = await import('../../src/replica/send-journal.js')
const { BACKEND_LEADER_PREFIX } = await import('../../src/lib/plugin-backend-names.js')
const { createTestPluginApi, createMockTask } = await import('../core/plugin-test-utils.js')
const register = (await import('../../src/integrations/ms-todo/index.js')).default

const states = new Map<string, string>()
const permit = {
  trial: false,
  runtime: {
    async beginSend(_kind: string, opId: string) {
      const known = states.get(opId)
      if (known) throw doors.doorRefusal(`op ${opId} is ${known} already: never sent again`, known as 'sent')
      states.set(opId, 'sending')
    },
    reportSend(opId: string, outcome: 'sent' | 'not-sent' | 'unknown') { if (outcome !== 'unknown') states.set(opId, outcome) },
    sendStatus(opId: string) { return (states.get(opId) ?? 'free') as never },
  },
}
const client = {
  async call(route: string, body: Record<string, unknown>) {
    const a = await answerBackendLeader({ hostKey: 'host-a', machineId: 'machine-a' }, 'POST', `${BACKEND_LEADER_PREFIX}${route}`, async () => body)
    return { status: a.status, json: a.json as Record<string, unknown> }
  },
}

let removeRoutes: () => void
let replica: ReturnType<typeof installReplicaLeaderSends> | null = null
let seq = 0
function sync() {
  const { api, collected } = createTestPluginApi({ id: 'ms-todo', name: 'Microsoft To-Do' }, { client_id: 'test-client-id' })
  register(api)
  return collected.sync!
}
const task = (over: Record<string, unknown> = {}) => createMockTask({ id: 'task-0001', project: 'Personal', source: 'ms-todo', updated_at: '2026-01-01T00:00:00.000Z', ...over } as never)

beforeEach(() => {
  states.clear(); graph.length = 0; failNext = null
  setPluginBackendAnswers({ elsewhere: () => null, heldOn: (id) => (id === 'ms-todo' ? 'host-a' : null) })
  removeRoutes = installBackendLeaderSends({ permit: async () => permit })
  replica = installReplicaLeaderSends(client, { retryMs: [0], journal: openSendJournal(`${sendJournalFile()}.mstodo-${process.pid}-${++seq}`) })
})
afterEach(() => {
  replica?.uninstall(); replica = null
  removeRoutes(); setPluginBackendAnswers(null)
  doors.holdAccountDoorsUntilLeader(null)
  _forgetSendJournalsForTesting()
})
afterAll(() => { globalThis.fetch = realFetch })

describe('To-Do on the machine that led before', () => {
  it('a task is created once: the same create pushed again is refused and makes no second item', async () => {
    const s = sync()
    await s.createTask(task())
    await replica!.settled()
    await expect(s.createTask(task())).rejects.toThrow(/never sent again/)
    expect(graph).toEqual(['push task-0001'])
    expect(states.get('plugin-backend:ms-todo:ms-todo-create:task-0001')).toBe('sent')
  })

  it('an update goes once per revision of the task', async () => {
    const s = sync()
    const synced = task({ ext: { 'ms-todo': { id: 'ms-1', list_id: 'list-1' } } })
    await s.updateTitle(synced)
    await replica!.settled()
    await expect(s.updateNote(synced)).rejects.toThrow(/never sent again/)
    await s.updateTitle({ ...synced, updated_at: '2026-01-02T00:00:00.000Z' })
    await replica!.settled()
    expect(graph).toEqual(['push task-0001', 'push task-0001'])
  })

  it('Graph\'s 4xx took nothing: the same create goes again under the next attempt', async () => {
    const s = sync()
    failNext = 'Graph API POST /me/todo/lists/list-1/tasks returned 400: bad request'
    await expect(s.createTask(task())).rejects.toThrow(/returned 400/)
    await replica!.settled()
    expect(states.get('plugin-backend:ms-todo:ms-todo-create:task-0001')).toBe('not-sent')
    await s.createTask(task())
    await replica!.settled()
    expect(states.get('plugin-backend:ms-todo:ms-todo-create:task-0001#2')).toBe('sent')
    expect(graph).toEqual(['push task-0001'])
  })

  // 2026-11-29, review round 2 (N2): an id of the two names refused the third rename as the first,
  // and a project's list deleted, made again and deleted again was refused the second time.
  it('a list renamed A to B, back to A and to B again is three renames; one deleted, made again and deleted again is two deletes', async () => {
    const s = sync()
    await s.renameProjectRemote!({ oldRemoteName: 'Garden', newName: 'Yard' })
    await s.renameProjectRemote!({ oldRemoteName: 'Yard', newName: 'Garden' })
    await s.renameProjectRemote!({ oldRemoteName: 'Garden', newName: 'Yard' })
    await s.deleteProjectRemote!({ project: 'Yard', remoteList: 'Yard', tasks: [] })
    await s.deleteProjectRemote!({ project: 'Yard', remoteList: 'Yard', tasks: [] })
    await replica!.settled()
    expect(graph).toEqual(['rename Garden->Yard', 'rename Yard->Garden', 'rename Garden->Yard', 'delete-list Yard', 'delete-list Yard'])
    expect([...states.values()].filter((v) => v === 'sent')).toHaveLength(5)
  })

  it('a delete and its later confirm are one send: the confirm finds it gone and deletes nothing again', async () => {
    const s = sync()
    await s.deleteTask(task({ ext: { 'ms-todo': { id: 'ms-9', list_id: 'list-1' } } }))
    await replica!.settled()
    await expect(s.confirmRemoteDeleted!('ms-9', 'list-1')).resolves.toBe(true)
    expect(graph).toEqual(['delete list-1/ms-9'])
  })
})
