/**
 * A key typed while the server's write of the task list waits to be drawn runs none of the list's
 * readers, and the write shows once the typing ends.
 *
 * 2026-12-17: in real use the keys over their 50 ms budget came while the server wrote the task
 * list, and each `[budget] key over budget` line named the scheduler's callback and the components
 * that ran between the key and its frame: Home (MainPage) and its task panel (TodoPanel). A key's
 * own write is urgent, so React dropped the write's half-made draw and started it again behind
 * the key: one write, and each key of the burst ran the body of the list's readers once more.
 *
 * Mounted with real React: the real task store (useTasks, TasksProvider), a page that reads the
 * whole list as MainPage does, a memo list under it as TodoPanel is, a text box with its own
 * state (tests/helpers/typing-list-store.ts). The first block runs on React's own scheduler, as
 * the page does, with bodies heavier than one of its 5 ms slices; the rest under act.
 */
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadTypingStore, row, stamp, type FakeServer, type TypingStore } from '../helpers/typing-list-store'

const m = vi.hoisted(() => ({ server: { rows: [], ids: 0 } as FakeServer, handlers: new Map<string, (data: unknown) => void>() }))
vi.mock('@/api/ws', () => ({ wsClient: { state: 'connected', onConnectionChange: () => {}, offConnectionChange: () => {} } }))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: (name: string, fn: (data: unknown) => void) => { m.handlers.set(name, fn) } }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('@/api/test-run', () => ({ forThisWindow: <T,>(t: T) => t }))
vi.mock('@/api/write-retry', () => ({ withWriteRetry: <T,>(fn: (opId: string) => Promise<T>) => fn('op') }))
vi.mock('@/components/org/handed-work-feed', () => ({ useHandedWorkFeed: () => {} }))
vi.mock('@/utils/task-pill-status', () => ({ startTaskPillStatus: () => ({ stop: () => {}, refresh: () => {} }) }))
vi.mock('@/stores/entity-label-store', () => ({ setTaskLabelFetcher: () => {}, syncTasks: () => {} }))
vi.mock('@/api/tasks', async () => (await import('../helpers/typing-list-store')).tasksApiMock(m))

const FRAME_MS = 16
let s: TypingStore
const titleOf = (id: string) => s.shown().find((t) => t.id === id)?.title
/** A status write of another task, as an agent's turn sends it. */
const write = (n: number, id = 't-3') => s.emit('task:updated', { task: row(id, { title: `step ${n}`, updated_at: stamp(n) }) })
const seed = () => { m.server.rows = Array.from({ length: 40 }, (_, i) => row(`t-${i}`)); m.server.ids = 0; m.server.hold = null; m.server.updateMs = 0; m.server.completedHidden = 0 }

describe('on React\'s own scheduler, with bodies heavier than a slice', () => {
  const tick = () => new Promise<void>((r) => setImmediate(r))
  const settle = (ms: number) => new Promise<void>((r) => setTimeout(r, ms))
  beforeEach(async () => { seed(); s = await loadTypingStore(m, { burnMs: 8 }); s.ownScheduler() })
  afterEach(async () => { await s.unmount() })
  /** Until the page's body ran once more and React gave way: a draw of the list is half made. */
  const untilPageDrew = async (from: number) => { for (const until = Date.now() + 5_000; Date.now() < until && s.draws.page === from;) await tick() }
  /** Until it holds, however long the machine takes (a wait of a fixed length fails on a loaded one). */
  const until = async (what: string, holds: () => boolean) => {
    for (const end = Date.now() + 5_000; Date.now() < end && !holds();) await settle(5)
    expect(holds(), what).toBe(true)
  }
  const shows = (title: string) => () => titleOf('t-3') === title

  it('a write alone draws the page and the list once; a key alone draws its box only', async () => {
    const before = { ...s.draws }
    write(1)
    await until('the write shows', shows('step 1'))
    expect({ page: s.draws.page - before.page, list: s.draws.list - before.list }).toEqual({ page: 1, list: 1 })
    const mid = { ...s.draws }
    s.key()
    await until('the key shows', () => s.boxText() === 'x')
    await settle(50)
    expect({ page: s.draws.page - mid.page, list: s.draws.list - mid.list, box: s.draws.box - mid.box }).toEqual({ page: 0, list: 0, box: 1 })
  })

  it('a key typed while a write is half drawn runs neither the page nor the list again', async () => {
    const before = { ...s.draws }
    write(1)
    await untilPageDrew(before.page)
    expect({ page: s.draws.page - before.page, list: s.draws.list - before.list }, 'the write was half drawn: the page ran, the list had not').toEqual({ page: 1, list: 0 })
    const atKey = { ...s.draws }
    s.key()
    await until('the key shows', () => s.boxText() === 'x')
    await settle(200)
    expect({ page: s.draws.page - atKey.page, list: s.draws.list - atKey.list, box: s.draws.box - atKey.box }, 'draws after the key, while typing').toEqual({ page: 0, list: 0, box: 1 })
    expect(titleOf('t-3'), 'held: not shown yet').toBe('T-3')
    // The typing ends: the write shows, once.
    await until('the write shows once the typing ended', shows('step 1'))
    expect({ page: s.draws.page - atKey.page, list: s.draws.list - atKey.list }, 'draws once the typing ended').toEqual({ page: 1, list: 1 })
  })

  it('five keys after a write run neither once; before, each ran the page again', async () => {
    const before = { ...s.draws }
    write(1)
    await untilPageDrew(before.page)
    const atKeys = { ...s.draws }
    for (let k = 0; k < 5; k++) { s.key(); await settle(3) }
    await until('the keys show', () => s.boxText() === 'xxxxx')
    await settle(200)
    expect({ page: s.draws.page - atKeys.page, list: s.draws.list - atKeys.list, box: s.draws.box - atKeys.box }).toEqual({ page: 0, list: 0, box: 5 })
    await until('the write shows once the typing ended', shows('step 1'))
    expect({ page: s.draws.page - atKeys.page, list: s.draws.list - atKeys.list }).toEqual({ page: 1, list: 1 })
  })

  it('a key typed while what was held is being shown takes it back, and it shows after the next pause', async () => {
    s.key()
    write(1)
    const held = { ...s.draws }
    // The pause: what was held starts to draw, the page first.
    await untilPageDrew(held.page)
    expect({ page: s.draws.page - held.page, list: s.draws.list - held.list }, 'what was held was half drawn').toEqual({ page: 1, list: 0 })
    const atKey = { ...s.draws }
    s.key()
    await until('the key shows', () => s.boxText() === 'xx')
    await settle(200)
    expect({ page: s.draws.page - atKey.page, list: s.draws.list - atKey.list }, 'the key took it back').toEqual({ page: 0, list: 0 })
    expect(titleOf('t-3')).toBe('T-3')
    await until('it shows after the next pause', shows('step 1'))
    expect({ page: s.draws.page - atKey.page, list: s.draws.list - atKey.list }).toEqual({ page: 1, list: 1 })
  })

  // Review r4 S2. The count of completed rows a list read left out was set as the answer came,
  // ahead of the list it counts, which follows as a background draw. A key typed in between held
  // each as it stood: the old list, with the new count, for the whole burst (the whole archive's
  // answer says nothing is left out, over a list that still leaves rows out).
  it('a key typed after an answer came and before its list is drawn: the count on show stays the one of the list on show', async () => {
    const archive = () => s.shown().some((t) => t.id === 'done-long-ago')
    m.server.completedHidden = 5
    s.ctx().refetch()
    await until('the first read\'s count shows', () => s.ctx().completedHidden === 5)
    await settle(50)
    // The whole archive: nothing is left out of it, and it brings a row more.
    m.server.completedHidden = 0
    m.server.rows = [...m.server.rows, row('done-long-ago', { status: 'done', phase: 'COMPLETE' })]
    s.ctx().ensureAllTasks()
    // Until something of the answer is on show: before, that was its count alone.
    for (const end = Date.now() + 5_000; Date.now() < end && s.ctx().completedHidden !== 0 && !archive();) await tick()
    s.key()
    await until('the key shows', () => s.boxText() === 'x')
    for (let k = 0; k < 3; k++) { await settle(40); s.key() }
    await settle(100)
    expect(s.ctx().completedHidden === 0, `the count on show says nothing is left out (${s.ctx().completedHidden}) only over the list that leaves nothing out`).toBe(archive())
    await until('both show once the typing ended', () => s.ctx().completedHidden === 0 && archive())
  })
})

describe('what waits and what shows (under act, the clock held)', () => {
  beforeEach(async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), FRAME_MS) as unknown as number)
    seed()
    s = await loadTypingStore(m)
  })
  afterEach(async () => { await s.unmount(); vi.unstubAllGlobals(); vi.useRealTimers() })
  const wait = (ms: number) => s.act(() => vi.advanceTimersByTimeAsync(ms).then(() => {}))
  const key = () => s.act(() => { s.key() })
  const emit = (fn: () => void) => s.act(fn)

  it('a write that comes while typing draws no reader, and shows after the pause', async () => {
    await key()
    const before = { ...s.draws }
    for (let n = 1; n <= 6; n++) { await emit(() => write(n)); await wait(60); await key() }
    expect({ page: s.draws.page - before.page, list: s.draws.list - before.list }, 'six writes, seven keys').toEqual({ page: 0, list: 0 })
    expect(titleOf('t-3')).toBe('T-3')
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(titleOf('t-3')).toBe('step 6')
    expect({ page: s.draws.page - before.page, list: s.draws.list - before.list }, 'all six shown in one draw').toEqual({ page: 1, list: 1 })
  })

  // Which presses leave the text (Enter, Escape, Tab, the pointer, the box losing the caret, the
  // page hidden) is the watch's own: tests/web/typing-now.test.ts.
  it('leaving the text shows what waited after the next frame, not in the frame of the press', async () => {
    await key()
    await emit(() => write(1))
    expect(titleOf('t-3')).toBe('T-3')
    const before = { ...s.draws }
    await s.act(() => { s.typing.leftText() })
    expect(titleOf('t-3')).toBe('T-3')
    expect(s.draws.page - before.page).toBe(0)
    await wait(FRAME_MS + 1)
    expect(titleOf('t-3')).toBe('step 1')
  })

  it('the page\'s own write shows at once, with what waited before it, and the hold goes on', async () => {
    await key()
    await emit(() => write(1))
    const before = { ...s.draws }
    await s.act(() => { void s.ctx().update('t-5', { title: 'Renamed here' }) })
    expect(titleOf('t-5'), 'own write, while typing').toBe('Renamed here')
    expect(titleOf('t-3'), 'the server write from before it came along').toBe('step 1')
    expect(s.draws.page - before.page).toBeGreaterThan(0)
    // Still typing: the next server write waits again.
    await key()
    const held = { ...s.draws }
    await emit(() => write(2))
    expect(titleOf('t-3')).toBe('step 1')
    expect(s.draws.page - held.page).toBe(0)
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(titleOf('t-3')).toBe('step 2')
    expect(titleOf('t-5')).toBe('Renamed here')
  })

  it('a server write older than the page\'s own, shown later, does not put the old words back', async () => {
    await key()
    // The server's row of t-5 from before the rename, then the rename.
    await emit(() => s.emit('task:updated', { task: row('t-5', { title: 'Old words from the server', updated_at: stamp(1) }) }))
    await s.act(() => { void s.ctx().update('t-5', { title: 'Renamed here' }) })
    await key()
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(titleOf('t-5')).toBe('Renamed here')
  })

  it('a row the page made while typing is there at once', async () => {
    await key()
    await s.act(async () => { await s.ctx().create({ title: 'Made while typing' } as never) })
    expect(s.shown().some((t) => t.title === 'Made while typing')).toBe(true)
  })

  // Review r1 N1: the list he sees can be a burst older than the store's, and a toggle works on
  // the store's row here and on the server's there, so a Complete pressed on a row its agent had
  // just completed opened it again.
  it('a toggle of a row its agent completed while he typed writes nothing and shows the row as it is', async () => {
    const done = { phase: 'COMPLETE', status: 'done' }
    await key()
    m.server.rows = m.server.rows.map((r) => (r.id === 't-3' ? { ...r, ...done } : r))
    await emit(() => s.emit('task:updated', { task: row('t-3', { ...done, updated_at: stamp(1) }) }))
    expect(s.shown().find((t) => t.id === 't-3')?.status, 'the row he sees is still open').toBe('active')
    // He presses its ring: complete it.
    let took: boolean | undefined
    await s.act(async () => { took = await s.ctx().toggleComplete('t-3', false) })
    expect(took).toBe(true)
    expect(m.server.rows.find((r) => r.id === 't-3')?.phase, 'the server\'s row: not toggled back open').toBe('COMPLETE')
    expect(s.shown().find((t) => t.id === 't-3')?.status, 'shown as it is, with the press').toBe('done')
    // The other way round: a row he sees done that was opened again meanwhile.
    await key()
    m.server.rows = m.server.rows.map((r) => (r.id === 't-3' ? { ...r, phase: 'TODO', status: 'todo' } : r))
    await emit(() => s.emit('task:updated', { task: row('t-3', { phase: 'TODO', status: 'todo', updated_at: stamp(2) }) }))
    expect(s.shown().find((t) => t.id === 't-3')?.status).toBe('done')
    await s.act(async () => { await s.ctx().toggleComplete('t-3', true) })
    expect(m.server.rows.find((r) => r.id === 't-3')?.phase, 'not completed again').toBe('TODO')
    // A row that is as he sees it toggles as ever.
    await s.act(async () => { await s.ctx().toggleComplete('t-4', false) })
    expect(m.server.rows.find((r) => r.id === 't-4')?.phase).toBe('COMPLETE')
  })

  // Review r1 N3: every own write was counted before it ran, so one that changed nothing let go
  // of everything that waited, in a draw between two keys.
  it('a write of the page\'s own that changes nothing lets nothing through', async () => {
    await key()
    await emit(() => write(1))
    const before = { ...s.draws }
    await s.act(() => {
      s.ctx().patchTasksLocal({ 'no-such-task': { title: 'Nobody' } })
      s.ctx().patchTasksLocal({ 't-5': { title: 'T-5' } })
    })
    expect(titleOf('t-3'), 'still held').toBe('T-3')
    expect({ page: s.draws.page - before.page, list: s.draws.list - before.list }).toEqual({ page: 0, list: 0 })
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(titleOf('t-3')).toBe('step 1')
  })

  // Review r1 N2: these went through the page's own setter, so each one let go of what waited at
  // a moment he was typing in.
  it('a snapshot the server answered and a prediction that ran out wait for the typing like any server write', async () => {
    await key()
    // The Focus Bar's pull of another window's pin.
    await s.act(() => { s.ctx().patchTasksLocal({ 't-7': { pinned: true, pin_order: 0 } }, { server: true }) })
    expect(s.shown().find((t) => t.id === 't-7')?.pinned, 'the pull\'s rows wait').toBeFalsy()
    // His own act (a status predicted) shows at once, with the pull that waited before it.
    await s.act(() => { s.ctx().predictStatus('t-8', () => ({ state: 'waiting' }) as never, { keepMs: 400 }) })
    expect(s.shown().find((t) => t.id === 't-7')?.pinned).toBe(true)
    await key()
    await emit(() => write(1))
    const before = { ...s.draws }
    // The prediction runs out while he types on: a timer's doing.
    for (let i = 0; i < 4; i++) { await wait(150); await key() }
    expect(s.ctx().liveTasks().find((t) => t.id === 't-8')?.user_status, 'the store took the prediction back').toBeUndefined()
    expect(titleOf('t-3'), 'and what waited still waits').toBe('T-3')
    expect({ page: s.draws.page - before.page, list: s.draws.list - before.list }).toEqual({ page: 0, list: 0 })
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(titleOf('t-3')).toBe('step 1')
  })

  // 2026-12-18, the typing spec's sweep in a browser: the task search asks for the whole archive
  // with its first words (ensureAllTasks), and the answer came while he typed on. The count of
  // completed rows a list read leaves out was set as the answer came, apart from the list it
  // counts, which waited: the task context was a new value, and Home drew twice between two keys.
  it('the count of completed rows a list read left out waits with the list it counts', async () => {
    m.server.completedHidden = 5
    await s.act(() => { s.ctx().refetch() })
    await wait(0)
    expect(s.ctx().completedHidden, 'nobody typing: the count shows as it comes').toBe(5)
    await key()
    const before = { ...s.draws }
    // The whole archive: nothing is left out of it, and it brings a row more.
    m.server.completedHidden = 0
    m.server.rows = [...m.server.rows, row('done-long-ago', { status: 'done', phase: 'COMPLETE' })]
    await s.act(() => { s.ctx().ensureAllTasks() })
    for (let i = 0; i < 3; i++) { await wait(60); await key() }
    expect({ page: s.draws.page - before.page, list: s.draws.list - before.list }, 'the answer came while he typed').toEqual({ page: 0, list: 0 })
    expect(s.ctx().completedHidden, 'the count on show is the one of the list on show').toBe(5)
    expect(s.shown().some((t) => t.id === 'done-long-ago')).toBe(false)
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(s.ctx().completedHidden).toBe(0)
    expect(s.shown().some((t) => t.id === 'done-long-ago')).toBe(true)
    expect({ page: s.draws.page - before.page, list: s.draws.list - before.list }, 'the count and its list in one draw').toEqual({ page: 1, list: 1 })
  })

  // Review r4 S2: the count was a state of its own, set as the answer came and ahead of the list,
  // which follows as a background draw. One answer rebuilt the task context twice. It is written
  // with its list now (one store), so it costs no draw of its own.
  it('nobody typing: the count comes in the draw that brings its rows, not in one of its own', async () => {
    const drawsOf = async (answer: () => void) => {
      const from = s.draws.page
      answer()
      await s.act(() => { s.ctx().refetch() })
      await wait(0)
      return s.draws.page - from
    }
    const rowsAlone = await drawsOf(() => { m.server.rows = [...m.server.rows, row('one-more')] })
    const rowsAndCount = await drawsOf(() => { m.server.rows = [...m.server.rows, row('another')]; m.server.completedHidden = 5 })
    expect(s.ctx().completedHidden).toBe(5)
    expect(s.shown().some((t) => t.id === 'another')).toBe(true)
    expect(rowsAlone, 'an answer with a row more draws the page').toBeGreaterThan(0)
    expect(rowsAndCount, 'an answer with a row more and another count draws it as often').toBe(rowsAlone)
  })

  // Review r1 N4: a write worked out from the list on screen misses what the server wrote while
  // he typed. The press that makes such a write is handled before what waited is shown.
  it('the store hands a write the list it holds, and a move works from it, while the list on screen waits', async () => {
    const api = await import('../../web/src/api/tasks')
    await key()
    // While he types: the server moves t-9 (a child of t-2) to another project, and makes a task.
    await emit(() => s.emit('task:updated', { task: row('t-9', { project: 'Elsewhere', parent_task_id: 't-2', updated_at: stamp(1) }) }))
    await emit(() => s.emit('task:created', { task: row('made-by-server', { project: 'Elsewhere', updated_at: stamp(2) }) }))
    expect(s.shown().some((t) => t.id === 'made-by-server'), 'not on screen yet').toBe(false)
    expect(s.shown().find((t) => t.id === 't-9')?.project).toBe('')
    // He moves t-9 out from under its parent: its group's new order is the one the store holds.
    // The server answers after the page drew the move, as over any network.
    m.server.updateMs = 40
    await s.act(() => { s.ctx().reparentTask('t-9', null) })
    await wait(60)
    const sent = vi.mocked(api.reorderTasks).mock.calls.at(-1)
    expect(sent?.[0], 'the group the task is in now').toBe('Elsewhere')
    expect(sent?.[1]).toEqual(expect.arrayContaining(['t-9', 'made-by-server']))
    expect(s.ctx().liveTasks().some((t) => t.id === 'made-by-server'), 'the list a write works from holds what the server made').toBe(true)
  })

  it('a burst at its bound shows what waited once, and holds again from there', async () => {
    await key()
    await emit(() => write(1))
    const step = s.typing.TYPING_QUIET_MS / 2
    const keys = Math.ceil(s.typing.TYPING_HOLD_MAX_MS / step)
    for (let i = 0; i < keys; i++) { await wait(step); await key() }
    expect(titleOf('t-3'), 'the bound is told after the frame of the key that reached it').toBe('T-3')
    const before = { ...s.draws }
    await wait(FRAME_MS + 1)
    expect(titleOf('t-3')).toBe('step 1')
    expect({ page: s.draws.page - before.page, list: s.draws.list - before.list }).toEqual({ page: 1, list: 1 })
    // The burst goes on: the next write waits again.
    await wait(80)
    await key()
    await emit(() => write(2))
    expect(titleOf('t-3')).toBe('step 1')
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(titleOf('t-3')).toBe('step 2')
  })

  it('a list still on its first load is not held: it shows as it arrives, typing or not', async () => {
    await s.unmount()
    let answer!: () => void
    m.server.hold = new Promise<void>((resolve) => { answer = resolve })
    m.server.rows = [row('first')]
    s = await loadTypingStore(m)
    expect(s.ctx().loading).toBe(true)
    await key()
    m.server.hold = null
    await s.act(async () => { answer(); await Promise.resolve() })
    expect(s.ctx().loading).toBe(false)
    expect(s.shown().map((t) => t.id)).toEqual(['first'])
  })

  it('a slow key\'s line says a list write was waiting, or was shown', async () => {
    const { markFrameCause, frameCause } = await import('../../web/src/utils/frame-cause')
    const calm = markFrameCause(performance.now())
    expect(frameCause(calm)).not.toHaveProperty('listWrite')
    await key()
    await emit(() => write(1))
    await wait(120)
    const mark = markFrameCause(performance.now())
    expect(frameCause(mark).listWrite).toMatch(/^waiting\(1[0-9][0-9]ms\)$/)
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(frameCause(mark).listWrite).toBe('shown')
    await wait(50)
    expect(frameCause(markFrameCause(performance.now()))).not.toHaveProperty('listWrite')
  })
})

// The task context is one object for all its readers: Home, the list and everything else that
// reads it draws when any field it is rebuilt for moves. Each such field is listed here with what
// moves it, so a new one says whether the server can move it while he types before it lands.
describe('the fields the task context is rebuilt for, and what moves each', () => {
  const FIELDS: Record<string, string> = {
    tasks: 'held: the list on show waits for his typing; his own writes show at once (the tests above)',
    ownWrites: 'his own: it moves only with a write of this page',
    completedHidden: 'held: with the list it counts (the test of the count above)',
    loading: 'the first load: true until the first answer comes, never again (a list on its first load is not held)',
    operationError: 'his own, then left: the answer to something he just did shows at once, and a timer takes it down 6 s later, whatever he is doing then',
    taskGroups: 'left: a folder made, renamed or deleted elsewhere (the server\'s task:groups-changed and the read that follows) shows as it comes',
    hiddenGroups: 'left: the same read as the folders\' names',
    folderMeta: 'left: the same read. One that brings nothing new keeps its objects and draws nobody (folder-registry.ts). Holding it needs the page\'s own folder writes told apart from the server\'s, as the list\'s are',
    error: 'left: a list read that failed for good says so as it fails',
  }

  it('every one is listed', () => {
    const src = readFileSync(join(import.meta.dirname, '..', '..', 'web/src/contexts/TasksContext.tsx'), 'utf8')
    const deps = /const value = useMemo<TasksContextValue>\(\(\) => t,[^[]*\[([^\]]*)\]\);/.exec(src)
    expect(deps, 'TasksContext.tsx: the memo that makes the context\'s value').not.toBeNull()
    const fields = deps![1]!.split(',').map((d) => d.trim().replace(/^t\./, '')).filter(Boolean)
    expect(fields.sort(), 'A field the task context is rebuilt for draws Home and the list when it moves. Say what moves a new one: if the server can while he types, hold it with the list (useHeldWhileTyping in useTasks.ts) or say why it is left').toEqual(Object.keys(FIELDS).sort())
    for (const [field, what] of Object.entries(FIELDS)) expect(what.length, field).toBeGreaterThan(20)
  })
})
