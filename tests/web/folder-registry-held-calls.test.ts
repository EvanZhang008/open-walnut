/**
 * The task store's folder registry (labels, hidden folders, each folder's meta) hands React a
 * state only when it changes (web/src/hooks/useTasks.ts, through web/src/hooks/held-state.ts).
 *
 * The registry is read again at every socket connect. Its three setters were handed a function
 * that gave the held value back when nothing had changed: no render, but React keeps each call in
 * the hook's queue and runs the provider once more for it at its next render in another lane
 * (web/src/hooks/useSetOnChange.ts tells the rule). 2026-12-23, CI: the walk of
 * tests/e2e/browser/page-held-at-rest.webkit.spec.ts read the three calls at rest whenever the
 * registry's answer came after the list's last draw.
 *
 * The real store and provider over a made-up server (tests/helpers/typing-list-store.ts):
 *  - a re-read that brought nothing new leaves no update in the provider's queues and keeps the
 *    three objects; one that brought a change shows it;
 *  - each write of the page builds on what was last written: two before one draw, a re-read landed
 *    between them, an answer that comes after another write;
 *  - a refused folder move puts back what it overwrote without the re-read's help, and a refused
 *    rename, hide or parent is put back by the re-read.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { watchQueuedUpdates } from './helpers/queued-updates'
import { loadTypingStore, row, type FakeServer, type TypingStore } from '../helpers/typing-list-store'

// Before any react-dom loads: each copy looks for the commit hook once, as it loads.
const queued = watchQueuedUpdates()

interface Group { group_id: string; label: string; project: string; hidden?: boolean; parent_id?: string; member_ids: string[] }
const m = vi.hoisted(() => ({ server: { rows: [], ids: 0 } as FakeServer, handlers: new Map<string, (data: unknown) => void>(), groups: [] as Group[], refuse: false, holdReread: null as Promise<void> | null, holdMove: null as Promise<void> | null }))
/** A folder write's answer: refused while `m.refuse` is on. */
const answer = async <T,>(value: T): Promise<T> => { if (m.refuse) throw new Error('refused'); return value }
vi.mock('@/api/ws', () => ({ wsClient: { state: 'connected', onConnectionChange: () => {}, offConnectionChange: () => {} } }))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: (name: string, fn: (data: unknown) => void) => { m.handlers.set(name, fn) } }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('@/api/test-run', () => ({ forThisWindow: <T,>(t: T) => t }))
vi.mock('@/api/write-retry', () => ({ withWriteRetry: <T,>(fn: (opId: string) => Promise<T>) => fn('op') }))
vi.mock('@/components/org/handed-work-feed', () => ({ useHandedWorkFeed: () => {} }))
vi.mock('@/utils/task-pill-status', () => ({ startTaskPillStatus: () => ({ stop: () => {}, refresh: () => {} }) }))
vi.mock('@/stores/entity-label-store', () => ({ setTaskLabelFetcher: () => {}, syncTasks: () => {} }))
vi.mock('@/api/tasks', async () => ({
  ...(await import('../helpers/typing-list-store')).tasksApiMock(m),
  fetchTaskGroups: async () => { if (m.holdReread) await m.holdReread; return m.groups.map((g) => ({ ...g, member_ids: [...g.member_ids] })) },
  createTaskGroup: (ids: string[], label: string) => answer({ group_id: 'grouped', label, project: 'Garden', member_ids: ids }),
  addTasksToGroup: (id: string, ids: string[]) => answer({ group_id: id, label: `${id} as the server names it`, project: 'Garden', member_ids: ids }),
  renameTaskGroup: () => answer(undefined),
  setTaskGroupHidden: () => answer(undefined),
  setTaskFolderParent: () => answer(undefined),
  createEmptyFolder: async (label: string, project: string) => ({ group_id: 'made', label, project }),
  deleteTaskFolder: () => new Promise(() => {}),
  moveFolderToProject: async () => { if (m.holdMove) await m.holdMove; return answer({}) },
}))

let s: TypingStore
const registry = () => { const { taskGroups, hiddenGroups, folderMeta } = s.ctx(); return { taskGroups, hiddenGroups, folderMeta } }
const reread = () => s.act(async () => { s.emit('task:groups-changed', {}); await new Promise((r) => setTimeout(r, 0)) })
/** From here the server answers no read of the registry or the list until the function returned is called: what shows is the page's own doing. */
const holdReads = () => {
  let release = () => {}
  m.holdReread = m.server.hold = new Promise<void>((done) => { release = done })
  return () => s.act(async () => { m.holdReread = m.server.hold = null; release(); await new Promise((r) => setTimeout(r, 0)) })
}
const heldByProvider = () => queued.read().filter((q) => q.component === 'TasksProvider')

beforeEach(async () => {
  m.server.rows = [row('t-1', { group_id: 'inner', project: 'Garden' }), row('t-2', { project: 'Garden' })]
  m.server.hold = null
  m.refuse = false
  m.holdReread = null
  m.holdMove = null
  m.groups = [
    { group_id: 'outer', label: 'Beds', project: 'Garden', member_ids: [] },
    { group_id: 'inner', label: 'Tomatoes', project: 'Garden', parent_id: 'outer', member_ids: ['t-1'] },
    { group_id: 'shed', label: 'Shed', project: 'Garden', hidden: true, member_ids: [] },
  ]
  s = await loadTypingStore(m)
})
afterEach(async () => { await s.unmount() })

it('a re-read of an unchanged registry leaves no call in the provider\'s queues and keeps its objects', async () => {
  const held = registry()
  expect(held.taskGroups).toEqual({ outer: 'Beds', inner: 'Tomatoes', shed: 'Shed' })
  const drawn = s.draws.provider
  // Twice: after a draw React works out the first equal call in one more draw, and holds the next.
  await reread()
  await reread()
  expect(heldByProvider()).toEqual([])
  expect(s.draws.provider - drawn, 'draws of the provider for two re-reads that brought nothing').toBe(0)
  for (const [name, value] of Object.entries(registry())) expect(value, name).toBe(held[name as keyof typeof held])
})

it('a re-read that brought a change shows it, and only the piece that changed is new', async () => {
  const held = registry()
  m.groups[1]!.label = 'Peppers'
  await reread()
  expect(registry().taskGroups.inner).toBe('Peppers')
  expect(registry().hiddenGroups).toBe(held.hiddenGroups)
  expect(registry().folderMeta).toBe(held.folderMeta)
  expect(heldByProvider()).toEqual([])
})

it('writes made before one draw each build on the one before', async () => {
  await s.act(async () => {
    s.ctx().renameGroup('outer', 'Rows')
    s.ctx().renameGroup('inner', 'Beans')
    s.ctx().setGroupHidden('shed', false)
    s.ctx().setGroupHidden('outer', true)
    s.ctx().setFolderParent('shed', 'outer')
    s.ctx().setFolderParent('inner', null)
    s.ctx().createFolder('Pots', 'Garden')
  })
  expect(registry().taskGroups).toEqual({ outer: 'Rows', inner: 'Beans', shed: 'Shed', made: 'Pots' })
  expect([...registry().hiddenGroups]).toEqual(['outer'])
  expect(registry().folderMeta).toEqual({
    outer: { project: 'Garden', memberCount: 0 },
    inner: { project: 'Garden', memberCount: 1 },
    shed: { project: 'Garden', parent_id: 'outer', memberCount: 0 },
    made: { project: 'Garden', memberCount: 0 },
  })
  await s.act(() => { s.ctx().deleteFolder('made') })
  expect(registry().taskGroups).not.toHaveProperty('made')
  expect(registry().folderMeta).not.toHaveProperty('made')
})

it('a re-read that lands between two writes, before a draw, is built on by the second', async () => {
  await s.act(async () => {
    s.ctx().renameGroup('outer', 'Rows')
    m.groups[0]!.label = 'Rows'
    m.groups[2]!.label = 'Hut'
    s.emit('task:groups-changed', {})
    await new Promise((r) => setTimeout(r, 0))
    s.ctx().renameGroup('inner', 'Beans')
  })
  expect(registry().taskGroups).toEqual({ outer: 'Rows', inner: 'Beans', shed: 'Hut' })
})

it('a new folder of tasks and a task added to one each take their label from the answer, over a rename made meanwhile', async () => {
  const release = holdReads()
  await s.act(async () => {
    s.ctx().groupTasks(['t-1', 't-2'], 'Pots')
    s.ctx().addToGroup('inner', ['t-2'])
    s.ctx().renameGroup('outer', 'Rows')
  })
  expect(registry().taskGroups).toEqual({ outer: 'Rows', inner: 'inner as the server names it', shed: 'Shed', grouped: 'Pots' })
  await release()
})

it('a refused rename, hide or parent shows until the registry is read again, which puts it back', async () => {
  const before = registry()
  m.refuse = true
  const release = holdReads()
  await s.act(async () => {
    s.ctx().renameGroup('inner', 'Beans')
    s.ctx().setGroupHidden('outer', true)
    s.ctx().setFolderParent('inner', null)
  })
  expect(registry().taskGroups.inner).toBe('Beans')
  expect([...registry().hiddenGroups].sort()).toEqual(['outer', 'shed'])
  expect(registry().folderMeta.inner).not.toHaveProperty('parent_id')
  await release()
  expect(registry()).toEqual(before)
})

it('a refused folder move puts back what it overwrote by itself, and leaves a write made meanwhile', async () => {
  const before = registry().folderMeta
  m.refuse = true
  const release = holdReads()
  let refuse = () => {}
  m.holdMove = new Promise<void>((done) => { refuse = done })
  let moved: Promise<boolean> | undefined
  await s.act(() => { moved = s.ctx().moveFolderToProject('outer', 'Kitchen') })
  expect([registry().folderMeta.outer?.project, registry().folderMeta.inner?.project]).toEqual(['Kitchen', 'Kitchen'])
  expect(s.shown().find((t) => t.id === 't-1')?.project).toBe('Kitchen')
  await s.act(() => { s.ctx().createFolder('Pots', 'Garden') })
  await s.act(async () => { refuse(); await moved })
  expect(await moved).toBe(false)
  expect(registry().folderMeta).toEqual({ ...before, made: { project: 'Garden', memberCount: 0 } })
  expect(s.shown().find((t) => t.id === 't-1')?.project).toBe('Garden')
  await release()
})

it('a folder move takes its subtree along', async () => {
  await s.act(async () => { await s.ctx().moveFolderToProject('outer', 'Kitchen') })
  expect([registry().folderMeta.outer?.project, registry().folderMeta.inner?.project, registry().folderMeta.shed?.project]).toEqual(['Kitchen', 'Kitchen', 'Garden'])
  expect(s.shown().find((t) => t.id === 't-1')?.project).toBe('Kitchen')
})
