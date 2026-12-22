/**
 * The shared task store's optimistic mutators (`useTasks`) for the three writes
 * that used to bypass it entirely.
 *
 * Why these are unit tests and not browser specs: each one is a PREDICTION of
 * what the server will do, and its fidelity to the server's own rules is the
 * whole point. A browser spec can only see that something changed, not that the
 * prediction matches `task-manager.applyUpdates` / `setPluginTaskField` case for
 * case (a `sprint:` convention tag intercepted out of the tag list, a cleared
 * plugin value DELETING its ext key rather than storing '').
 *
 *   . applyTagInstructions   — add / remove / set + the sprint: convention
 *   . applyPluginFieldPatch  — core column vs ext.<pluginId>.<key>, clears
 *   . the mutators themselves — that `update` now applies tag instructions
 *     locally, `setPluginField` patches before the PUT, and `deleteTask`
 *     forwards `force` and reports the outcome instead of swallowing it.
 *
 * HOW the hook runs without a DOM (root vitest is `environment: 'node'`, no
 * jsdom, no @testing-library/react): React's four hook primitives are replaced
 * with stand-ins and `useTasks` is invoked directly — the SAME technique as
 * tests/web/use-project-actions.test.ts, for the same reason. The code under
 * test is the real hook. `useState` slots are keyed by CALL ORDER, which is
 * stable for a hook; the seed assertion in `mount()` fails loudly if slot 0 ever
 * stops being the task list.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import type { Task } from '../../src/core/types'

// The frontend's React lives in web/node_modules, so a mock keyed on the repo
// root's 'react' would silently miss (see use-project-actions.test.ts).
const stateSlots: unknown[] = []
let stateIdx = 0

vi.mock('../../web/node_modules/react', () => ({
  useState: <T,>(initial: T) => {
    const slot = stateIdx++
    if (!(slot in stateSlots)) {
      stateSlots[slot] = typeof initial === 'function' ? (initial as () => T)() : initial
    }
    const set = (next: unknown) => {
      stateSlots[slot] = typeof next === 'function'
        ? (next as (prev: unknown) => unknown)(stateSlots[slot])
        : next
    }
    return [stateSlots[slot], set] as const
  },
  useCallback: <T,>(fn: T) => fn,
  useMemo: <T,>(fn: () => T) => fn(),
  useEffect: () => {},
  // useCommittedRef (useTasks) writes its ref in a layout effect; the commit is not modelled here.
  useLayoutEffect: () => {},
  useRef: <T,>(initial: T) => ({ current: initial }),
  startTransition: (fn: () => void) => fn(),
}))

const eventHandlers = new Map<string, (data: unknown) => void>()
vi.mock('@/hooks/useWebSocket', () => ({
  useEvent: (name: string, handler: (data: unknown) => void) => eventHandlers.set(name, handler),
}))

/** Every write carries the op id its retry minted (web/src/api/write-retry.ts). */
const OP_ID = expect.stringMatching(/^op-[0-9a-f]{28}$/)

const api = {
  fetchTasks: vi.fn(async () => [] as Task[]),
  fetchTaskList: vi.fn(async (opts?: unknown) => ({ tasks: await api.fetchTasks(opts as never), completedHidden: 0 })),
  RECENT_COMPLETED_DAYS: 7,
  fetchTasksByIds: vi.fn(async () => [] as Task[]),
  fetchTaskGroups: vi.fn(async () => [] as unknown[]),
  createTask: vi.fn(),
  updateTask: vi.fn(async () => ({}) as Task),
  toggleCompleteTask: vi.fn(async () => ({}) as Task),
  completeTask: vi.fn(async () => ({}) as Task),
  reorderTasks: vi.fn(async () => {}),
  deleteTask: vi.fn(async (_id: string, _opts?: { force?: boolean }) => {}),
  setPluginFieldValue: vi.fn(async () => {}),
  batchSetPhase: vi.fn(),
  batchDeleteTasks: vi.fn(),
  createTaskGroup: vi.fn(),
  addTasksToGroup: vi.fn(),
  removeTasksFromGroup: vi.fn(),
  renameTaskGroup: vi.fn(),
  setTaskGroupHidden: vi.fn(),
  createEmptyFolder: vi.fn(),
  deleteTaskFolder: vi.fn(),
  setTaskFolderParent: vi.fn(),
  moveFolderToProject: vi.fn(),
}
vi.mock('@/api/tasks', () => api)

const { useTasks, applyTagInstructions, applyPluginFieldPatch } = await import('@/hooks/useTasks')

function task(over: Partial<Task> = {}): Task {
  return {
    id: 'task-1',
    title: 'Store fixture',
    status: 'todo',
    phase: 'TODO',
    priority: 'none',
    project: 'Walnut',
    source: 'local',
    created_at: '2026-09-01T00:00:00.000Z',
    updated_at: '2026-09-01T00:00:00.000Z',
    ...over,
  } as Task
}

/** Invoke the real hook over a seeded task list. Returns its mutators. */
function mount(tasks: Task[]) {
  eventHandlers.clear()
  stateSlots.length = 0
  // Slot 0 is the list with its count of the page's own writes and of the completed rows its
  // read left out (useTasks ListStore).
  stateSlots[0] = { list: tasks, own: 0, completedHidden: 0 }
  stateIdx = 0
  const store = useTasks()
  // Slot 0 is the task list. If a new useState ever lands before it this fails
  // here rather than quietly testing an unrelated slot.
  expect(store.tasks).toBe(tasks)
  return store
}

/** The task list as the store holds it NOW (after the mutators' setTasks). */
function rows(): Task[] {
  return (stateSlots[0] as { list: Task[] }).list
}

beforeEach(() => {
  vi.clearAllMocks()
  api.fetchTasks.mockResolvedValue([])
  api.fetchTaskGroups.mockResolvedValue([])
  api.deleteTask.mockResolvedValue(undefined)
  api.setPluginFieldValue.mockResolvedValue(undefined)
  api.updateTask.mockResolvedValue(task())
})

describe('task phase event ownership', () => {
  it.each(['session_id', 'plan_session_id', 'exec_session_id'] as const)(
    'a session hint cannot replace the committed phase through %s', (slot) => {
      mount([task({ [slot]: 'session-1', phase: 'NEED_ACTION', status: 'in_progress', unread: true })])
      eventHandlers.get('session:status-changed')?.({
        sessionId: 'session-1', phase: 'IN_PROGRESS', process_status: 'running',
      })
      expect(rows()[0]).toMatchObject({ phase: 'NEED_ACTION', unread: true })
      eventHandlers.get('task:updated')?.({
        task: task({ [slot]: 'session-1', phase: 'IN_PROGRESS', status: 'in_progress', unread: false }),
      })
      expect(rows()[0]).toMatchObject({ phase: 'IN_PROGRESS', unread: false })
    },
  )

  it('marking a task read cannot swallow a concurrent committed phase change', () => {
    const store = mount([task({ phase: 'IN_PROGRESS', status: 'in_progress', unread: true })])
    store.update('task-1', { unread: false })
    eventHandlers.get('task:updated')?.({
      task: task({ phase: 'NEED_ACTION', status: 'in_progress', unread: true }),
    })
    expect(rows()[0]).toMatchObject({ phase: 'NEED_ACTION', unread: true })
  })

  it('a delayed phase hint cannot reopen a completed task', () => {
    mount([task({ session_id: 'session-1', phase: 'COMPLETE', status: 'done' })])
    eventHandlers.get('session:status-changed')?.({
      sessionId: 'session-1', phase: 'IN_PROGRESS',
      status: { sessionId: 'session-1', processStatus: 'running' },
    })
    expect(rows()[0]).toMatchObject({ phase: 'COMPLETE', status: 'done' })
  })
})

describe('a task:deleted from the server', () => {
  // The r5 gate's L-27: a merge sent `{ task }` alone, the handler read only `id`, and every other
  // open window kept the merged task until a reload.
  it('removes the row it names, by its id or by its task', () => {
    mount([task({ id: 'keep' }), task({ id: 'by-id' }), task({ id: 'by-task' })])
    eventHandlers.get('task:deleted')?.({ id: 'by-id', task: task({ id: 'by-id' }) })
    expect(rows().map((t) => t.id)).toEqual(['keep', 'by-task'])
    eventHandlers.get('task:deleted')?.({ task: task({ id: 'by-task' }) })
    expect(rows().map((t) => t.id)).toEqual(['keep'])
  })

  it('an event that names no task removes nothing', () => {
    const tasks = [task({ id: 'keep' })]
    mount(tasks)
    eventHandlers.get('task:deleted')?.({})
    eventHandlers.get('task:deleted')?.({ task: null })
    expect(rows()).toBe(tasks)
  })
})

describe('applyTagInstructions', () => {
  it('unions add_tags onto the existing tags, keeping order and deduping', () => {
    expect(applyTagInstructions({ tags: ['k:a', 'k:b'] }, { add_tags: ['k:b', 'k:c'] }))
      .toEqual({ tags: ['k:a', 'k:b', 'k:c'] })
  })

  // Mirrors the server's tag model (src/core/tag-model.ts): a plain word is the label it is stored as.
  it('adds and removes a plain word as its label, the way the server stores it', () => {
    expect(applyTagInstructions({ tags: ['label:a'] }, { add_tags: ['a', 'B'] }))
      .toEqual({ tags: ['label:a', 'label:B'] })
    expect(applyTagInstructions({ tags: ['label:a', 'sev:2'] }, { remove_tags: ['a'] }))
      .toEqual({ tags: ['sev:2'] })
  })

  it('filters remove_tags out', () => {
    expect(applyTagInstructions({ tags: ['a', 'b', 'c'] }, { remove_tags: ['b'] }))
      .toEqual({ tags: ['a', 'c'] })
  })

  it('clears `tags` (not [] ) when the last tag is removed — mirrors the server delete', () => {
    expect(applyTagInstructions({ tags: ['a'] }, { remove_tags: ['a'] }))
      .toEqual({ tags: undefined })
  })

  it('set_tags replaces everything', () => {
    expect(applyTagInstructions({ tags: ['k:a', 'k:b'] }, { set_tags: ['k:z', 'k:z', 'k:y'] }))
      .toEqual({ tags: ['k:z', 'k:y'] })
  })

  it('touches nothing when the update carries no tag instruction', () => {
    expect(applyTagInstructions({ tags: ['a'] }, {})).toEqual({})
  })

  // The sprint: convention — the server redirects these into the sprint COLUMN,
  // so a client prediction that left them in the tag list would show a tag that
  // never exists on the server.
  it('intercepts a sprint: tag into the sprint column instead of the tag list', () => {
    expect(applyTagInstructions({ tags: ['a'] }, { add_tags: ['sprint:Feb 2 - Feb 13'] }))
      .toEqual({ sprint: 'Feb 2 - Feb 13' })
  })

  it('removing a sprint: tag clears the sprint column', () => {
    expect(applyTagInstructions({ tags: ['a'], sprint: 'Old' }, { remove_tags: ['sprint:Old'] }))
      .toEqual({ sprint: undefined })
  })

  it('keeps the plain tags of a mixed set_tags and drops the sprint one', () => {
    expect(applyTagInstructions({ tags: ['a'] }, { set_tags: ['keep', 'sprint:S1'] }))
      .toEqual({ tags: ['label:keep'], sprint: 'S1' })
  })
})

describe('applyPluginFieldPatch', () => {
  const extField = { pluginId: 'plugin-a', key: 'iteration' }
  const sprintField = { pluginId: 'plugin-a', key: 'sprint', coreField: 'sprint' as const }

  it('writes a core-column field onto the column', () => {
    expect(applyPluginFieldPatch({ sprint: 'Old' }, sprintField, 'New')).toEqual({ sprint: 'New' })
  })

  it('clears a core-column field', () => {
    expect(applyPluginFieldPatch({ sprint: 'Old' }, sprintField, null)).toEqual({ sprint: undefined })
  })

  it('writes anything else into ext.<pluginId>.<key>', () => {
    expect(applyPluginFieldPatch({}, extField, 'IT-7'))
      .toEqual({ ext: { 'plugin-a': { iteration: 'IT-7' } } })
  })

  it('keeps the plugin\'s other keys and the other plugins', () => {
    const base = { ext: { 'plugin-a': { id: 'PA-1', iteration: 'IT-6' }, 'plugin-b': { key: 'BE-2' } } }
    expect(applyPluginFieldPatch(base, extField, 'IT-7')).toEqual({
      ext: { 'plugin-a': { id: 'PA-1', iteration: 'IT-7' }, 'plugin-b': { key: 'BE-2' } },
    })
  })

  it('DELETES the ext key on a clear rather than storing an empty string', () => {
    const base = { ext: { 'plugin-a': { id: 'PA-1', iteration: 'IT-6' } } }
    expect(applyPluginFieldPatch(base, extField, null))
      .toEqual({ ext: { 'plugin-a': { id: 'PA-1' } } })
    expect(applyPluginFieldPatch(base, extField, ''))
      .toEqual({ ext: { 'plugin-a': { id: 'PA-1' } } })
  })
})

describe('update() with tag instructions', () => {
  it('applies the resulting tags locally (in stored form) and still sends the instruction', () => {
    const store = mount([task({ tags: ['label:a'] })])
    store.update('task-1', { add_tags: ['b'] })
    expect(rows()[0].tags).toEqual(['label:a', 'label:b'])
    expect(api.updateTask).toHaveBeenCalledWith('task-1', { add_tags: ['b'] }, { opId: OP_ID })
  })

  it('bumps updated_at (a tag change is content, unlike the read marker)', () => {
    // Removing the plain word removes the label it is stored as.
    const store = mount([task({ tags: ['label:a'] })])
    store.update('task-1', { remove_tags: ['a'] })
    expect(rows()[0].updated_at).not.toBe('2026-09-01T00:00:00.000Z')
    expect(rows()[0].tags).toBeUndefined()
  })

  it('leaves a non-optimistic-only update to the echo', () => {
    const store = mount([task({ tags: ['a'] })])
    store.update('task-1', { add_depends_on: ['task-2'] } as Parameters<typeof store.update>[1])
    expect(rows()[0].updated_at).toBe('2026-09-01T00:00:00.000Z')
    expect(api.updateTask).toHaveBeenCalled()
  })
})

describe('setPluginField()', () => {
  it('patches the row BEFORE the PUT and sends the write', () => {
    const store = mount([task({ ext: { 'plugin-a': { id: 'PA-1' } } })])
    const field = { pluginId: 'plugin-a', key: 'iteration' }
    store.setPluginField('task-1', field, 'IT-7')
    expect(rows()[0].ext).toEqual({ 'plugin-a': { id: 'PA-1', iteration: 'IT-7' } })
    expect(api.setPluginFieldValue).toHaveBeenCalledWith('task-1', field, 'IT-7', { opId: OP_ID })
  })

  it('takes ext from the caller\'s copy — the list payload carries none', () => {
    // The home list row (`fields=list`) has no `ext` at all, so a patch derived
    // from the row alone would wipe the plugin's identity keys.
    const store = mount([task()])
    store.setPluginField(
      'task-1',
      { pluginId: 'plugin-a', key: 'iteration' },
      'IT-7',
      { ext: { 'plugin-a': { id: 'PA-1', short_id: 'A-1' } } },
    )
    expect(rows()[0].ext).toEqual({ 'plugin-a': { id: 'PA-1', short_id: 'A-1', iteration: 'IT-7' } })
  })

  it('writes a core-column field on the row', () => {
    const store = mount([task({ sprint: 'Old' })])
    store.setPluginField('task-1', { pluginId: 'plugin-a', key: 'sprint', coreField: 'sprint' }, 'New')
    expect(rows()[0].sprint).toBe('New')
  })

  it('ignores an id the list does not carry', () => {
    const store = mount([task()])
    store.setPluginField('other', { pluginId: 'plugin-a', key: 'iteration' }, 'IT-7')
    expect(rows()[0].ext).toBeUndefined()
  })
})

describe('deleteTask()', () => {
  it('removes the row before the DELETE and reports success', async () => {
    const store = mount([task(), task({ id: 'task-2' })])
    const done = store.deleteTask('task-1')
    expect(rows().map((t) => t.id)).toEqual(['task-2'])
    await expect(done).resolves.toBe(true)
    expect(api.deleteTask).toHaveBeenCalledWith('task-1', { opId: OP_ID })
  })

  it('forwards force — the toast Undo may have to delete past the session guard', async () => {
    const store = mount([task()])
    await store.deleteTask('task-1', { force: true })
    expect(api.deleteTask).toHaveBeenCalledWith('task-1', { force: true, opId: OP_ID })
  })

  it('resolves FALSE instead of rejecting when the server refuses', async () => {
    api.deleteTask.mockRejectedValue(Object.assign(new Error('409 has active children'), { status: 409 }))
    const store = mount([task()])
    await expect(store.deleteTask('task-1')).resolves.toBe(false)
  })
})

// The Waiting clock prediction mirrors task-manager.updateTask: the PATCH
// response is dropped and the write's own echo is swallowed, so a wrong guess
// here is what the row shows until the next refetch.
describe('the optimistic Waiting clock', () => {
  // DEFAULT_WAIT_MS: 4 hours (src/core/types.ts).
  const CLOCK_MS = 4 * 3_600_000
  const isDefaultClock = (iso: string | undefined, before: number) =>
    !!iso && Date.parse(iso) - before >= CLOCK_MS && Date.parse(iso) - before < CLOCK_MS + 60_000

  it('setPhase(WAITING) on a To Do task predicts the 4-hour default and stamps phase_changed_at', () => {
    const before = Date.now()
    const store = mount([task({ phase_changed_at: '2026-09-01T00:00:00.000Z' })])
    store.setPhase('task-1', 'WAITING')
    const row = rows()[0]
    expect(row.phase).toBe('WAITING')
    expect(row.status).toBe('todo')
    expect(isDefaultClock(row.wait_until, before), row.wait_until).toBe(true)
    expect(Date.parse(row.phase_changed_at!)).toBeGreaterThanOrEqual(before)
  })

  it('update({phase: WAITING, wait_until}) keeps the named time; "" means no clock', () => {
    const store = mount([task()])
    store.update('task-1', { phase: 'WAITING', wait_until: '2026-10-06T10:00:00.000Z' })
    expect(rows()[0].wait_until).toBe('2026-10-06T10:00:00.000Z')
    store.update('task-1', { wait_until: '' })
    expect(rows()[0]).toMatchObject({ phase: 'WAITING', wait_until: undefined })
  })

  // The status menu's Waiting then its until pick: two writes, two echoes, which may come
  // back in either order, and a stale broadcast of the status write (the default clock) may
  // still arrive while the pick's write is unanswered. The row ends on the user's pick.
  it.each([
    ['the status echo first', ['status', 'pick']],
    ['the pick echo first, the status echo late', ['pick', 'status']],
  ] as const)('Waiting then an until pick keeps the pick whatever order the echoes come in: %s', async (_label, order) => {
    const PICK = '2026-10-06T10:00:00.000Z'
    let answerPick = () => {}
    api.updateTask
      .mockResolvedValueOnce(task({ phase: 'WAITING' }))
      .mockImplementationOnce(() => new Promise<Task>((resolve) => { answerPick = () => resolve(task({ phase: 'WAITING', wait_until: PICK })) }))
    const store = mount([task()])
    store.setPhase('task-1', 'WAITING')
    const defaultClock = rows()[0].wait_until!
    expect(defaultClock).not.toBe(PICK)
    store.update('task-1', { phase: 'WAITING', wait_until: PICK })
    expect(rows()[0].wait_until).toBe(PICK)
    const echo = { status: { wait_until: defaultClock }, pick: { wait_until: PICK } }
    for (const write of order) {
      eventHandlers.get('task:updated')?.({ task: task({ phase: 'WAITING', ...echo[write] }) })
      expect(rows()[0].wait_until, `after the ${write} echo`).toBe(PICK)
    }
    // Both echo guards are spent: a stale broadcast carrying the default clock reaches the
    // merge, and the pick, still unanswered, is laid over it.
    await new Promise((resolve) => setTimeout(resolve, 0))
    eventHandlers.get('task:updated')?.({ task: task({ phase: 'WAITING', wait_until: defaultClock }) })
    expect(rows()[0].wait_until).toBe(PICK)
    answerPick()
    await new Promise((resolve) => setTimeout(resolve, 0))
    eventHandlers.get('task:updated')?.({ task: task({ phase: 'WAITING', wait_until: PICK }) })
    expect(rows()[0].wait_until).toBe(PICK)
    expect(api.updateTask.mock.calls.map((c) => c[1])).toEqual([{ phase: 'WAITING' }, { phase: 'WAITING', wait_until: PICK }])
  })

  it('a task already waiting keeps its clock on a same-phase write, and loses it on the way out', () => {
    const store = mount([task({ phase: 'WAITING', wait_until: '2026-10-06T10:00:00.000Z', phase_changed_at: '2026-09-01T00:00:00.000Z' })])
    store.setPhase('task-1', 'WAITING')
    expect(rows()[0]).toMatchObject({ wait_until: '2026-10-06T10:00:00.000Z', phase_changed_at: '2026-09-01T00:00:00.000Z' })
    store.update('task-1', { title: 'Renamed while parked' })
    expect(rows()[0].wait_until).toBe('2026-10-06T10:00:00.000Z')
    store.setPhase('task-1', 'IN_PROGRESS')
    expect(rows()[0]).toMatchObject({ phase: 'IN_PROGRESS', wait_until: undefined })
  })
})

// Watch (Task.watched_at) mirrors task-manager.updateTask: '' stops watching and
// the row holds no key at all, never an empty string.
describe('the optimistic Watch', () => {
  it('update({watched_at}) shows the watch at once and "" removes the key', () => {
    const store = mount([task({ phase: 'COMPLETE', status: 'done' })])
    store.update('task-1', { watched_at: '2026-10-29T08:30:00.000Z' })
    expect(rows()[0]).toMatchObject({ watched_at: '2026-10-29T08:30:00.000Z', phase: 'COMPLETE', status: 'done' })
    expect(api.updateTask).toHaveBeenCalledWith('task-1', { watched_at: '2026-10-29T08:30:00.000Z' }, { opId: OP_ID })
    store.update('task-1', { watched_at: '' })
    expect('watched_at' in rows()[0]).toBe(false)
    expect(rows()[0].phase).toBe('COMPLETE')
  })
})

// Background (Task.background_at) mirrors task-manager.updateTask: '' takes the task out with no
// key left, and Background and Watching hold a task one at a time.
describe('the optimistic Background', () => {
  it('update({background_at}) shows it at once, ends a watch, and "" removes the key', () => {
    const store = mount([task({ phase: 'NEED_ACTION', watched_at: '2026-10-29T08:30:00.000Z' } as Partial<Task>)])
    store.update('task-1', { background_at: '2026-11-11T19:10:00.000Z' })
    expect(rows()[0]).toMatchObject({ background_at: '2026-11-11T19:10:00.000Z', phase: 'NEED_ACTION' })
    expect('watched_at' in rows()[0]).toBe(false)
    store.update('task-1', { watched_at: '2026-11-11T19:20:00.000Z' })
    expect(rows()[0].watched_at).toBe('2026-11-11T19:20:00.000Z')
    expect('background_at' in rows()[0]).toBe(false)
    store.update('task-1', { background_at: '2026-11-11T19:30:00.000Z' })
    store.update('task-1', { background_at: '' })
    expect('background_at' in rows()[0]).toBe(false)
  })
})

// A field only the server derives (user_status) follows a hand's change at once: the store lays a
// prediction over the row (web/src/hooks/status-prediction.ts) until the server's own status comes.
const { ApiError } = await import('../../web/src/api/api-error')
describe('the status a change predicts', () => {
  const later = new Date(Date.now() + 3 * 86_400_000).toISOString()
  const asleep = {
    state: 'waiting', kind: 'time', waitingOn: `Snoozed until ${later}`, until: later, snoozed: { until: later, ask: 'Pick a venue' },
  } as unknown as Task['user_status']
  const snoozedRow = () => task({ phase: 'NEED_ACTION', start_date: later, user_status: asleep } as Partial<Task>)

  it('a snooze cleared reads Needs you on the click, over an echo the server has not derived again', () => {
    const store = mount([snoozedRow()])
    store.update('task-1', { start_date: '' })
    expect(rows()[0].user_status).toMatchObject({ state: 'needs', ask: 'Pick a venue' })
    expect(rows()[0].user_status?.snoozed).toBeUndefined()
    // The write's own echo still carries the snoozed status: the prediction stays over it.
    eventHandlers.get('task:updated')?.({ task: task({ phase: 'NEED_ACTION', user_status: asleep } as Partial<Task>) })
    expect(rows()[0].user_status?.state).toBe('needs')
    // The server's derived status is the answer, whatever it says.
    eventHandlers.get('task:updated')?.({ task: task({ phase: 'NEED_ACTION', user_status: { state: 'needs', ask: 'Pick a venue', source: 'report' } } as Partial<Task>) })
    expect(rows()[0].user_status).toEqual({ state: 'needs', ask: 'Pick a venue', source: 'report' })
  })

  it('a refused unsnooze puts the snoozed status back', async () => {
    api.updateTask.mockRejectedValueOnce(new ApiError(409, 'The task is locked'))
    // The store's re-read of the row stays out: the snoozed status back is the undo's own doing.
    api.fetchTasksByIds.mockReturnValueOnce(new Promise<Task[]>(() => {}))
    const store = mount([snoozedRow()])
    const ok = await store.update('task-1', { start_date: '' })
    expect(ok).toBe(false)
    expect(rows()[0].user_status).toEqual(asleep)
  })

  it('an answer on its way holds Working over a server row that has not taken it yet, for its own time', () => {
    vi.useFakeTimers()
    try {
      const needs = { state: 'needs', ask: 'Sign it?', source: 'letter' } as unknown as Task['user_status']
      const store = mount([task({ phase: 'NEED_ACTION', user_status: needs } as Partial<Task>)])
      let pending = true
      store.predictStatus('task-1', (row) => (row.user_status?.state === 'needs' ? { state: 'working' } as Task['user_status'] : row.user_status),
        { keepMs: 60_000, holds: (row) => pending && row.user_status?.state === 'needs' })
      expect(rows()[0].user_status?.state).toBe('working')
      // Past the default 10 s: still Working (2026-11-19, the Org page's flicker).
      vi.advanceTimersByTime(12_000)
      expect(rows()[0].user_status?.state).toBe('working')
      // The server re-derives a Needs you of its own before the session took the answer: held.
      eventHandlers.get('task:updated')?.({ task: task({ phase: 'NEED_ACTION', user_status: { state: 'needs', ask: 'Its turn ended', source: 'fallback' } } as Partial<Task>) })
      expect(rows()[0].user_status?.state).toBe('working')
      // The server's Working is the answer, and the prediction is gone.
      pending = false
      eventHandlers.get('task:updated')?.({ task: task({ phase: 'IN_PROGRESS', user_status: { state: 'working' } } as Partial<Task>) })
      expect(rows()[0].user_status).toEqual({ state: 'working' })
    } finally {
      vi.useRealTimers()
    }
  })

  it('two changes predicted on one row: the second refused takes back only its own share', () => {
    const counts = (shown: number) => ({ state: 'needs', threads: { shown, needs: shown } } as unknown as Task['user_status'])
    const less = (row: Task) => counts((row.user_status?.threads?.shown ?? 0) - 1)
    const store = mount([task({ phase: 'NEED_ACTION', user_status: counts(14) } as Partial<Task>)])
    const backFirst = store.predictStatus('task-1', less)
    const backSecond = store.predictStatus('task-1', less)
    expect(rows()[0].user_status?.threads?.shown).toBe(12)
    // The second thread's write is refused: the first one's count stays.
    backSecond()
    expect(rows()[0].user_status?.threads?.shown).toBe(13)
    // The server's echo of the first write has not derived the status again: still 13.
    eventHandlers.get('task:updated')?.({ task: task({ phase: 'NEED_ACTION', user_status: counts(14) } as Partial<Task>) })
    expect(rows()[0].user_status?.threads?.shown).toBe(13)
    // Its own refusal later takes the last layer, and the server's word is back.
    backFirst()
    expect(rows()[0].user_status?.threads?.shown).toBe(14)
    // Nothing stands: an undo called twice changes nothing.
    backSecond()
    expect(rows()[0].user_status?.threads?.shown).toBe(14)
  })

  it('two changes predicted, the first answered by the server while the second is still out: both layers read over the answer', () => {
    // The Org page's make counts the list as drawn (statusWithThreads), the same whichever layer runs it.
    const counts = (shown: number) => ({ state: 'needs', threads: { shown, needs: shown } } as unknown as Task['user_status'])
    let drawn = 14
    const asDrawn = (row: Task) => ({ ...row.user_status, threads: { shown: drawn, needs: drawn } } as unknown as Task['user_status'])
    const store = mount([task({ phase: 'NEED_ACTION', user_status: counts(14) } as Partial<Task>)])
    let out = 0
    drawn = 13; out = 1
    store.predictStatus('task-1', asDrawn, { live: () => out > 0 })
    drawn = 12; out = 2
    store.predictStatus('task-1', asDrawn, { live: () => out > 0 })
    expect(rows()[0].user_status?.threads?.shown).toBe(12)
    // The server derived the first change (13) while the second is out: the layers read over it.
    out = 1
    eventHandlers.get('task:updated')?.({ task: task({ phase: 'NEED_ACTION', user_status: counts(13) } as Partial<Task>) })
    expect(rows()[0].user_status?.threads?.shown).toBe(12)
    // No write out any more: the next server status is the answer as it is.
    out = 0
    eventHandlers.get('task:updated')?.({ task: task({ phase: 'NEED_ACTION', user_status: counts(12) } as Partial<Task>) })
    expect(rows()[0].user_status?.threads?.shown).toBe(12)
    eventHandlers.get('task:updated')?.({ task: task({ phase: 'NEED_ACTION', user_status: counts(11) } as Partial<Task>) })
    expect(rows()[0].user_status?.threads?.shown).toBe(11)
  })

  it('a caller that words a refusal itself hears it, and the store reports nothing', async () => {
    api.updateTask.mockRejectedValueOnce(new ApiError(400, 'No such phase'))
    api.completeTask.mockRejectedValueOnce(new ApiError(409, 'Open subtasks'))
    const store = mount([task({ phase: 'IN_PROGRESS', status: 'in_progress' })])
    const heard: string[] = []
    expect(await store.setPhase('task-1', 'NEED_ACTION', { onError: (e) => heard.push(e.message) })).toBe(false)
    expect(await store.complete('task-1', { onError: (e) => heard.push(e.message) })).toBe(false)
    expect(heard).toEqual(['No such phase', 'Open subtasks'])
    // The operation-error banner (the store's own report) stays empty.
    expect(stateSlots.some((v) => typeof v === 'string' && /No such phase|Open subtasks/.test(v))).toBe(false)
  })
})
