/**
 * While Home is away (App.tsx keeps it mounted behind every other route), a task write draws none
 * of its task list; once Home is shown the list paints as it was held, and the latest one follows a
 * frame later, never in the commit that shows the page (TasksContext.tsx TasksHeldWhileAway, around
 * MainPage's TodoPanel). The page itself keeps reading the live list: its controllers act on it
 * while another page is shown.
 *
 * Without the hold, every task write on another route (the Org page, for example) draws hidden Home's
 * whole task list, TodoPanel and its rows, which costs render time for a list nobody can see.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement, act, memo, useState } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { Task } from '@open-walnut/core'
import type { HeldList } from '../../web/src/contexts/TasksContext'

const store = vi.hoisted(() => ({ set: null as null | ((v: { tasks: unknown[]; loading: boolean; ownWrites?: number }) => void), first: { tasks: [] as unknown[], loading: false } as { tasks: unknown[]; loading: boolean; ownWrites?: number } }))
vi.mock('@/hooks/useTasks', () => ({
  useTasks: () => {
    const [list, set] = useState(store.first)
    store.set = set
    return { tasks: list.tasks, liveTasks: () => list.tasks, ownWrites: list.ownWrites ?? 0, loading: list.loading, taskGroups: {}, hiddenGroups: new Set(), folderMeta: {}, completedHidden: 0, error: null, operationError: null, refreshing: false }
  },
}))
vi.mock('@/components/org/handed-work-feed', () => ({ useHandedWorkFeed: () => {} }))
vi.mock('@/utils/task-pill-status', () => ({ startTaskPillStatus: () => ({ stop: () => {}, refresh: () => {} }) }))
vi.mock('@/stores/entity-label-store', () => ({ setTaskLabelFetcher: () => {}, syncTasks: () => {} }))
vi.mock('@/api/tasks', () => ({ fetchTasksBulk: async () => [] }))

const { TasksProvider, TasksHeldWhileAway, useTasksContext, useTasksRefreshing, useHeldReleases, useTaskRowsSelect } = await import('../../web/src/contexts/TasksContext')
const { RouteShownSignalContext } = await import('../../web/src/contexts/RouteShownContext')
const typing = await import('../../web/src/utils/typing-now')

const task = (id: string, title: string) => ({ id, title, phase: 'IN_PROGRESS', project: 'Walnut' }) as unknown as Task
const titles = (list: readonly Task[]) => list.map((t) => t.title)
/** The page's signal as App.tsx owns it (useRouteShownSignal): moved in the commit that shows or hides the page. */
function pageSignal(shown: boolean) {
  const watchers = new Set<(s: boolean) => void>()
  return {
    shown,
    watch(fn: (s: boolean) => void) { watchers.add(fn); return () => { watchers.delete(fn) } },
    set(next: boolean) { if (this.shown === next) return; this.shown = next; for (const fn of [...watchers]) fn(next) },
  }
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})

describe('Home away holds its task list', () => {
  let root: ReturnType<typeof createRoot> | undefined
  const seen = { pageDraws: 0, pageList: [] as readonly Task[], listDraws: 0, list: [] as readonly Task[], rowDraws: 0, rowList: [] as readonly Task[], refreshing: [] as boolean[], releases: 0 }
  /** A row under the list that reads the whole context itself, as the task list's own pieces do. */
  /** A row's piece (a Leader pill): its own rows from the store, never the whole context (tasks-context-readers-ratchet). */
  const Row = memo(function Row() { seen.rowDraws++; seen.rowList = useTaskRowsSelect((tasks) => tasks.filter((t) => t.id === 't-1'), []); return null })
  /** A piece that reads the whole context: React 19 draws it for every write, under the hold too. */
  let wholeDraws = 0
  const WholeReader = memo(function WholeReader() { wholeDraws++; useTasksContext(); return null })
  /** The task list (TodoPanel): a memo drawn from the list it is handed. */
  const List = memo(function List({ list }: { list: HeldList }) {
    seen.listDraws++
    // TodoPanel reads the whole context itself (its archive): the hold's own provider keeps it still.
    useTasksContext()
    seen.list = list.tasks
    seen.releases = useHeldReleases()
    return [createElement(Row, { key: 'r' }), createElement(WholeReader, { key: 'w' })]
  })
  /** A reader of the list's read flag under the hold (the completed archive while it loads, useArchiveFetch). */
  function Watcher() { seen.refreshing.push(useTasksRefreshing(true)); return null }
  /** The page (MainPage): reads the live list for its controllers, hands TodoPanel its list through the hold. */
  function Page() {
    const { tasks, loading, error, taskGroups, hiddenGroups, folderMeta } = useTasksContext()
    seen.pageDraws++
    seen.pageList = tasks
    return createElement(TasksHeldWhileAway, { list: { tasks, loading, loadError: error, taskGroups, hiddenGroups, folderMeta } }, (held: HeldList) => [createElement(List, { key: 'l', list: held }), createElement(Watcher, { key: 'w' })])
  }
  const write = async (tasks: Task[], loading = false) => { await act(async () => { store.set!({ tasks, loading }) }) }
  const mount = async (signal: ReturnType<typeof pageSignal>) => {
    await act(async () => { root!.render(createElement(TasksProvider, null, createElement(RouteShownSignalContext.Provider, { value: signal }, createElement(Page)))) })
  }

  beforeEach(() => {
    wholeDraws = 0
    vi.useFakeTimers()
    vi.stubGlobal('requestAnimationFrame', (cb: (t: number) => void) => setTimeout(() => cb(performance.now()), 16))
    store.first = { tasks: [task('t-1', 'Ship the fix')], loading: false }
    Object.assign(seen, { pageDraws: 0, pageList: [], listDraws: 0, list: [], rowDraws: 0, rowList: [], refreshing: [], releases: 0 })
    root = createRoot(document.createElement('div'))
  })
  afterEach(async () => {
    await act(async () => { root?.unmount() })
    vi.unstubAllGlobals()
    vi.useRealTimers()
  })

  it('draws neither the list nor its rows for task writes while away; the page reads each write', async () => {
    const signal = pageSignal(true)
    await mount(signal)
    await act(async () => { signal.set(false) })
    const before = { list: seen.listDraws, row: seen.rowDraws }
    const first = seen.list[0]!
    for (let i = 0; i < 20; i++) await write([first, task('t-9', `Another task, step ${i}`), task(`t-new-${i}`, 'Made while away')])
    expect(seen.listDraws - before.list, 'task list draws for 20 task writes while Home is away').toBe(0)
    expect(seen.rowDraws - before.row, 'its rows\' pieces').toBe(0)
    expect(titles(seen.list)).toEqual(['Ship the fix'])
    expect(titles(seen.pageList), 'the page\'s controllers read the live list').toEqual(['Ship the fix', 'Another task, step 19', 'Made while away'])
  })

  it('a row\'s piece that reads its own rows draws only for them; one that reads the whole context draws for every write', async () => {
    const signal = pageSignal(true)
    await mount(signal)
    const before = { row: seen.rowDraws, whole: wholeDraws, list: seen.listDraws }
    // On show: another task's write draws the list, but not the first task's own piece (a row
    // object is kept while its task is unchanged, replaced when it changes).
    const first = seen.list[0]!
    await write([first, task('t-9', 'Another task')])
    expect(seen.listDraws - before.list).toBe(1)
    expect(seen.rowDraws - before.row, 'own-rows piece, another task written').toBe(0)
    const changed = task('t-1', 'Ship the fix today')
    await write([changed, task('t-9', 'Another task')])
    expect(seen.rowDraws - before.row, 'own-rows piece, its task written').toBe(1)
    // While away the list is held, yet the whole-context reader below it still draws for each write:
    // why a row's pieces must not read it.
    await act(async () => { signal.set(false) })
    const away = { whole: wholeDraws, row: seen.rowDraws }
    for (let i = 0; i < 3; i++) await write([changed, task('t-9', `Another task ${i}`)])
    expect(wholeDraws - away.whole, 'whole-context reader under a held list').toBe(3)
    expect(seen.rowDraws - away.row).toBe(0)
  })

  it('paints the held list in the commit that shows the page, reads as refreshing, and is current one frame later', async () => {
    const signal = pageSignal(true)
    await mount(signal)
    await act(async () => { signal.set(false) })
    await write([task('t-1', 'Ship the fix today'), task('t-2', 'Made while away')])
    await act(async () => { signal.set(true) })
    expect(titles(seen.list), 'the list in the commit that shows the page').toEqual(['Ship the fix'])
    expect(seen.refreshing.at(-1), 'a held list reads as refreshing').toBe(true)
    const releases = seen.releases
    await act(async () => { await vi.advanceTimersByTimeAsync(17) })
    expect(titles(seen.list), 'the list one frame after the page shows').toEqual(['Ship the fix today', 'Made while away'])
    // A row's own piece follows its task from the store's rows, held list or not.
    expect(titles(seen.rowList)).toEqual(['Ship the fix today'])
    expect(seen.refreshing.at(-1)).toBe(false)
    expect(seen.releases - releases, 'a held list let go is told once (its order lands with it)').toBe(1)
  })

  // A key drops the draw that lets the held list go and starts it again: the list's body once more
  // for each key typed while it ran (2026-12-17, tests/web/typing-holds-list-writes.test.ts).
  it('a held list waits for the typing to end when he comes back and types at once', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    const signal = pageSignal(true)
    await mount(signal)
    await act(async () => { signal.set(false) })
    await write([task('t-1', 'Ship the fix today'), task('t-2', 'Made while away')])
    await act(async () => { signal.set(true); typing.typed() })
    const before = seen.listDraws
    for (let i = 0; i < 5; i++) await act(async () => { await vi.advanceTimersByTimeAsync(100); typing.typed() })
    expect(titles(seen.list), 'held through the typing').toEqual(['Ship the fix'])
    expect(seen.listDraws - before, 'list draws for five keys after the page came back').toBe(0)
    expect(seen.refreshing.at(-1), 'still read as refreshing').toBe(true)
    await act(async () => { await vi.advanceTimersByTimeAsync(typing.TYPING_QUIET_MS + 1) })
    expect(titles(seen.list), 'once the typing ended').toEqual(['Ship the fix today', 'Made while away'])
    expect(seen.refreshing.at(-1)).toBe(false)
    // Nothing held from an absence: typing holds nothing here, the list follows each write.
    await act(async () => { typing.typed() })
    await write([task('t-1', 'Renamed while typing')])
    expect(titles(seen.list)).toEqual(['Renamed while typing'])
    await act(async () => { await vi.advanceTimersByTimeAsync(typing.TYPING_QUIET_MS + 1) })
  })

  // Review r1 N6: back on Home with something held, he adds rows one after another; each key took
  // the release back, and no row he made showed until he stopped.
  it('what the page itself writes shows at once on a Home he came back to and types on', async () => {
    vi.useRealTimers()
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    const signal = pageSignal(true)
    await mount(signal)
    await act(async () => { signal.set(false) })
    await write([task('t-1', 'Ship the fix today'), task('t-2', 'Made while away')])
    await act(async () => { signal.set(true); typing.typed() })
    for (let i = 0; i < 3; i++) await act(async () => { await vi.advanceTimersByTimeAsync(100); typing.typed() })
    expect(titles(seen.list), 'held through the typing').toEqual(['Ship the fix'])
    // His own write (a quick add): the store counts it, and the list here follows with it.
    await act(async () => { store.set!({ tasks: [task('t-1', 'Ship the fix today'), task('t-2', 'Made while away'), task('t-3', 'Added here')], loading: false, ownWrites: 1 }) })
    expect(titles(seen.list), 'his own row, and all that waited before it').toEqual(['Ship the fix today', 'Made while away', 'Added here'])
    expect(seen.refreshing.at(-1)).toBe(false)
    // Still typing: nothing is held from an absence any more, so the next write just shows.
    await act(async () => { typing.typed() })
    await write([task('t-1', 'Renamed by the server')])
    expect(titles(seen.list)).toEqual(['Renamed by the server'])
    await act(async () => { await vi.advanceTimersByTimeAsync(typing.TYPING_QUIET_MS + 1) })
  })

  it('tells no release for writes while the page is on show, nor for a show with nothing held', async () => {
    const signal = pageSignal(true)
    await mount(signal)
    await write([task('t-1', 'Ship the fix today')])
    await act(async () => { signal.set(false) })
    await act(async () => { signal.set(true) })
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    await write([task('t-1', 'Ship the fix tonight')])
    expect(titles(seen.list)).toEqual(['Ship the fix tonight'])
    expect(seen.releases).toBe(0)
  })

  it('keeps holding when the page is hidden again before that frame', async () => {
    const signal = pageSignal(true)
    await mount(signal)
    await act(async () => { signal.set(false) })
    await write([task('t-1', 'Ship the fix today')])
    await act(async () => { signal.set(true) })
    await act(async () => { signal.set(false) })
    const before = seen.listDraws
    await act(async () => { await vi.advanceTimersByTimeAsync(300) })
    expect(seen.listDraws - before).toBe(0)
    expect(titles(seen.list)).toEqual(['Ship the fix'])
  })

  it('never holds a list still on its first load (the app opened on another page)', async () => {
    store.first = { tasks: [], loading: true }
    await mount(pageSignal(false))
    await write([task('t-1', 'Ship the fix')])
    expect(titles(seen.list)).toEqual(['Ship the fix'])
    const before = seen.listDraws
    await write([task('t-1', 'Ship the fix today')])
    expect(seen.listDraws - before, 'loaded, it is held from then on').toBe(0)
  })
})

describe('only the task list is held, never the page', () => {
  const WEB = path.join(__dirname, '../../web/src')
  const page = fs.readFileSync(path.join(WEB, 'pages/MainPage.tsx'), 'utf8')
  it('MainPage hands TodoPanel every list prop through the hold, and reads its own list live', () => {
    expect(page.match(/<TasksHeldWhileAway\b/g)?.length, 'one hold in Home').toBe(1)
    // The live list, through the collapsed panel's first-screen wait (FirstListAfterPaint), into the hold.
    const site = /<FirstListAfterPaint list=\{\{ tasks: focusTasks, loading, loadError: tasksError, taskGroups, hiddenGroups, folderMeta \}\} shown=\{todoShown\} onDrawn=\{keepTodoScroll\}>\{\(first\) => \(\s*<TasksHeldWhileAway list=\{first\}>\{\(held\) => \(\s*<TodoPanel\b([\s\S]*?)\/>\)\}<\/TasksHeldWhileAway>\)\}<\/FirstListAfterPaint>/.exec(page)
    expect(site, 'the TodoPanel prop site under the hold').toBeTruthy()
    for (const prop of ['tasks', 'loading', 'loadError', 'taskGroups', 'hiddenGroups', 'folderMeta']) {
      expect(site![1], `TodoPanel's ${prop}`).toMatch(new RegExp(`\\n\\s+${prop}=\\{held\\.${prop}\\}\\n`))
    }
    // The page's controllers (the ask slot, a task located on Home, the dock, a refused completion,
    // the first draft) act on the live list while he is elsewhere: MainPage is never under a hold.
    expect(page).toMatch(/\nexport function MainPage\(\{ visible = true, navigateRef \}: MainPageProps\) \{\n  countRender\('MainPage'\);/)
  })
  // A registration, not a proof. It reads TodoPanel.tsx as text: it says the handler looks the
  // parent up in the store's own rows, and that a released list is ordered in its own commit, and
  // it is red when either line is reworded. It cannot say the panel behaves: no test here mounts
  // TodoPanel. The store's side (its own list holds what the server made while the list on screen
  // waits) is the case 'the store hands a write the list it holds, and a move works from it, while
  // the list on screen waits' in tests/web/typing-holds-list-writes.test.ts.
  it('the task list finds a new task\'s parent in the store, and draws a released list\'s order in the commit that brings it (the call sites, as text)', () => {
    const panel = fs.readFileSync(path.join(WEB, 'components/tasks/TodoPanel.tsx'), 'utf8')
    // Every row the store holds, on screen yet or not: a parent made while the list was held (for
    // an absence, or for his typing) is found, so its child does not land under a closed parent.
    expect(panel).toMatch(/const stored = taskStore\?\.storedTasks\(\) \?\? tasks;/)
    expect(panel).toMatch(/const parentTask = stored\.find\(\(t\) => t\.id === task\.parent_task_id\) \?\? matchParentRef\(stored, task\)/)
    expect(panel).toMatch(/if \(sortSettingsRef\.current !== sortSettings \|\| structural \|\| released\) \{/)
    expect(panel).toMatch(/settingsChanged: sortedWith !== sortSettings \|\| orderedAt !== heldReleases/)
  })
})
