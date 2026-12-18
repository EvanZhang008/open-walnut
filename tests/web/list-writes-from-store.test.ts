/**
 * The task store works a write out from its own list, whatever list the surface drew.
 *
 * Each case runs one of the store's order writes, or its toggle, the way a surface does when the
 * list it draws is older than the store's: the server wrote while the person typed (the list on
 * screen waits for the typing, useHeldWhileTyping.ts), and the press that makes the write is
 * handled before the list follows. A case answers with what went wrong, in words; none is right.
 * The names are those list-writes-registry.json lists as `order` and `drawn`: a listed name with
 * no case here fails (tests/web/list-writes-registry.test.ts is the rest of the guard).
 *
 * Review r2 of 2026-12-18: R2-2 (an order sent as the surface drew it left out a task the server
 * had just made, and the task moved), R2-3 (a refused order stayed drawn under the error line
 * until he stopped typing), R2-6 (the toggle compared the store's own shown list, not the row the
 * surface drew; hiding a row for its Undo was no write of the page's own).
 * Review r3: S1 (a drawn row the store no longer held took a slot in the order, which moved a row
 * nobody drew, and that order was sent), S2 (a refused write whose list read failed for good left
 * its mark, and the next list answer, whatever it was for, showed in the middle of his typing).
 *
 * Mounted with real React over a made-up server (tests/helpers/typing-list-store.ts).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadTypingStore, orderFaults, row, stamp, type FakeServer, type TypingStore } from '../helpers/typing-list-store'
import registry from './list-writes-registry.json'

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
const HERE = 'Here'
const THERE = 'There'
let s: TypingStore
const wait = (ms: number) => s.act(() => vi.advanceTimersByTimeAsync(ms).then(() => {}))
const key = () => s.act(() => { s.key() })
const emit = (name: string, task: Record<string, unknown>) => s.act(() => { s.emit(name, { task }) })
const api = () => import('../../web/src/api/tasks')
const idsOf = (rows: ReadonlyArray<{ id: string; project?: unknown }>, project?: string) => rows.filter((t) => project === undefined || t.project === project).map((t) => t.id)
const shownIds = (project?: string) => idsOf(s.shown(), project)
const storeIds = (project?: string) => idsOf(s.ctx().liveTasks(), project)

/** Twelve rows in one project and four in another, as the server holds them: two of the other's stand in the middle of the list. */
const seed = () => {
  const here = Array.from({ length: 12 }, (_, i) => row(`h-${i}`, { project: HERE }))
  const there = Array.from({ length: 4 }, (_, i) => row(`t-${i}`, { project: THERE }))
  m.server.rows = [...here.slice(0, 6), ...there.slice(0, 2), ...here.slice(6), ...there.slice(2)]
  m.server.ids = 0
  m.server.hold = null
  m.server.updateMs = 0
}

/**
 * He types, and the server writes meanwhile: it moves t-1 into Here (it stands in the middle of
 * Here's rows in the store's list), makes a task in Here and one in There (each goes first in the
 * store's list), and completes h-3. The list on screen shows none of it yet.
 */
async function serverWroteWhileHeTyped(): Promise<void> {
  await key()
  await emit('task:updated', row('t-1', { project: HERE, updated_at: stamp(1) }))
  await emit('task:created', row('made-here', { project: HERE, updated_at: stamp(2) }))
  await emit('task:created', row('made-there', { project: THERE, updated_at: stamp(3) }))
  m.server.rows = m.server.rows.map((r) => (r.id === 'h-3' ? { ...r, phase: 'COMPLETE', status: 'done' } : r))
  await emit('task:updated', row('h-3', { project: HERE, phase: 'COMPLETE', status: 'done', updated_at: stamp(4) }))
  expect(shownIds(HERE), 'the list on screen: as before the server wrote').toEqual(Array.from({ length: 12 }, (_, i) => `h-${i}`))
  expect(storeIds(HERE), 'the store holds what the server wrote').toEqual(expect.arrayContaining(['t-1', 'made-here']))
}

/** One case per order write and per toggle of the store: what went wrong, in words. */
const CASES: Record<string, () => Promise<string[]>> = {
  // A drag on Home: the surface hands the project's rows as it drew them, one of them moved.
  reorder: async () => {
    await serverWroteWhileHeTyped()
    const before = storeIds(HERE)
    const drawn = ['h-7', ...shownIds(HERE).filter((id) => id !== 'h-7')]
    await s.act(() => { s.ctx().reorder(HERE, drawn) })
    const sent = vi.mocked((await api()).reorderTasks).mock.calls.at(-1)
    return [
      ...(sent?.[0] === HERE ? [] : [`the order was sent for ${String(sent?.[0])}`]),
      ...orderFaults('the order sent', before, drawn, (sent?.[1] ?? []) as string[]),
      ...orderFaults('the store\'s own order', before, drawn, storeIds(HERE)),
    ]
  },
  // A sort switched to Manual: the order the list shows becomes the list's own.
  bakeOrder: async () => {
    await serverWroteWhileHeTyped()
    const before = storeIds()
    const drawn = [...shownIds()].reverse()
    await s.act(() => { s.ctx().bakeOrder(drawn) })
    // t-1 changed project, not place: the surface drew it, among There's rows.
    return orderFaults('the store\'s own order', before, drawn, storeIds())
  },
  // A row dropped into another project, next to one of its rows.
  moveTask: async () => {
    await serverWroteWhileHeTyped()
    m.server.updateMs = 40
    await s.act(() => { s.ctx().moveTask('h-5', THERE, 't-2') })
    const want = storeIds(THERE)
    await wait(60)
    const sent = vi.mocked((await api()).reorderTasks).mock.calls.at(-1)
    const order = (sent?.[1] ?? []) as string[]
    return [
      ...(sent?.[0] === THERE ? [] : [`the order was sent for ${String(sent?.[0])}`]),
      ...(order.includes('made-there') ? [] : ['the order sent: made-there, which the surface did not draw, is left out']),
      ...(order.indexOf('h-5') === order.indexOf('t-2') - 1 ? [] : ['the order sent: the row is not where he dropped it']),
      ...(order.join() === want.join() ? [] : ['the order sent is not the store\'s own order of that project']),
    ]
  },
  // A child moved out from under its parent: its group's new order is sent.
  reparentTask: async () => {
    await key()
    await emit('task:updated', row('h-9', { project: THERE, parent_task_id: 'h-2', updated_at: stamp(1) }))
    await emit('task:created', row('made-there', { project: THERE, updated_at: stamp(2) }))
    m.server.updateMs = 40
    await s.act(() => { s.ctx().reparentTask('h-9', null) })
    await wait(60)
    const sent = vi.mocked((await api()).reorderTasks).mock.calls.at(-1)
    const order = (sent?.[1] ?? []) as string[]
    return [
      ...(sent?.[0] === THERE ? [] : [`the order was sent for ${String(sent?.[0])}, not the project the store holds the row in`]),
      ...(['h-9', 'made-there'].every((id) => order.includes(id)) ? [] : ['the order sent leaves out a row the surface did not draw']),
    ]
  },
  // A ring pressed on a row the surface drew open, which its agent completed meanwhile; and the
  // surface's list is older than the store's shown one too (Home, back in the middle of a burst).
  toggleComplete: async () => {
    const wrong: string[] = []
    const phase = (id: string) => m.server.rows.find((r) => r.id === id)?.phase
    await serverWroteWhileHeTyped()
    // The typing ends: the store's shown list says done, as its own does. The surface still draws the row open.
    await wait(s.typing.TYPING_QUIET_MS + 1)
    if (s.shown().find((t) => t.id === 'h-3')?.status !== 'done') wrong.push('the scene: the store should show the row done by now')
    let took: boolean | undefined
    await s.act(async () => { took = await s.ctx().toggleComplete('h-3', false) })
    if (took !== true) wrong.push('a toggle of a row already there did not answer as done')
    if (phase('h-3') !== 'COMPLETE') wrong.push('a row drawn open that was already completed was opened again')
    // The other way round: drawn done, opened again meanwhile.
    m.server.rows = m.server.rows.map((r) => (r.id === 'h-3' ? { ...r, phase: 'TODO', status: 'todo' } : r))
    await emit('task:updated', row('h-3', { project: HERE, phase: 'TODO', status: 'todo', updated_at: stamp(5) }))
    await s.act(async () => { await s.ctx().toggleComplete('h-3', true) })
    if (phase('h-3') !== 'TODO') wrong.push('a row drawn done that was already opened again was completed')
    // A row that is as it was drawn toggles, both ways.
    await s.act(async () => { await s.ctx().toggleComplete('h-4', false) })
    if (phase('h-4') !== 'COMPLETE') wrong.push('a row drawn as it is was not completed')
    await s.act(async () => { await s.ctx().toggleComplete('h-4', true) })
    if (phase('h-4') !== 'TODO') wrong.push('a row drawn as it is was not opened again')
    return wrong
  },
}

beforeEach(async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance', 'Date'] })
  vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), FRAME_MS) as unknown as number)
  seed()
  s = await loadTypingStore(m)
})
afterEach(async () => { await s.unmount(); vi.unstubAllGlobals(); vi.useRealTimers(); vi.doUnmock('../../web/src/hooks/task-list-merge') })

describe('each order write and the toggle, run from a list older than the store\'s', () => {
  const listed = Object.entries(registry.writers).filter(([, w]) => w.kind === 'order' || w.kind === 'drawn').map(([name]) => name)

  it('every one the registry lists has a case here, and every case is listed', () => {
    expect(Object.keys(CASES).sort()).toEqual([...listed].sort())
  })

  for (const name of Object.keys(CASES)) {
    it(`${name}: what the server wrote meanwhile is neither left out, moved nor undone`, async () => {
      expect(await CASES[name]!()).toEqual([])
    })
  }

  // The leak of review r2 R2-2 put back: the order goes out as the surface drew it.
  it('an order sent as the surface drew it is caught', async () => {
    await s.unmount()
    vi.doMock('../../web/src/hooks/task-list-merge', async (original) => ({
      ...(await original<typeof import('../../web/src/hooks/task-list-merge')>()),
      mergeVisibleOrder: (_whole: readonly string[], drawn: readonly string[]) => [...drawn],
    }))
    s = await loadTypingStore(m)
    const wrong = await CASES.reorder!()
    expect(wrong).toContain('the order sent: made-here, which the surface did not draw, is left out')
    expect(wrong).toContain('the order sent: t-1, which the surface did not draw, is left out')
  })
})

// Review r3 S1. The list on screen holds a row the server took away while he typed; the store's
// own list no longer does, and it holds a row nobody drew in the middle of the others.
describe('a drag and a sort switch over a row the server took away while he typed', () => {
  const tookAway = async (id: string) => {
    m.server.rows = m.server.rows.filter((r) => r.id !== id)
    await s.act(() => { s.emit('task:deleted', { id }) })
  }

  it('a drag sends the store\'s own rows: the row that is gone takes no slot, and a row nobody drew keeps its own', async () => {
    await key()
    await tookAway('h-1')
    // t-1 comes into Here on the server: it stands between h-5 and h-6 in the store, and nobody drew it there.
    await emit('task:updated', row('t-1', { project: HERE, updated_at: stamp(1) }))
    expect(shownIds(HERE), 'the list on screen: as before the server wrote').toEqual(Array.from({ length: 12 }, (_, i) => `h-${i}`))
    const before = storeIds(HERE)
    expect(before).toEqual(['h-0', 'h-2', 'h-3', 'h-4', 'h-5', 't-1', 'h-6', 'h-7', 'h-8', 'h-9', 'h-10', 'h-11'])
    // He drags the last row to the top.
    const drawn = ['h-11', ...shownIds(HERE).filter((id) => id !== 'h-11')]
    await s.act(() => { s.ctx().reorder(HERE, drawn) })
    const sent = vi.mocked((await api()).reorderTasks).mock.calls.at(-1)
    expect(sent?.[1], 'the order sent').toEqual(['h-11', 'h-0', 'h-2', 'h-3', 'h-4', 't-1', 'h-5', 'h-6', 'h-7', 'h-8', 'h-9', 'h-10'])
    expect(orderFaults('the order sent', before, drawn, (sent?.[1] ?? []) as string[])).toEqual([])
    expect(storeIds(HERE), 'the store\'s own order is the one sent').toEqual(sent?.[1])
  })

  it('a sort switched to Manual keeps a row nobody drew where it stood, though the order names a row that is gone', async () => {
    // h-6 is hidden while its delete can be undone: the store holds it, no surface draws it.
    await s.act(() => { s.ctx().hideTasks(['h-6']) })
    await key()
    await tookAway('h-1')
    const drawn = ['h-2', ...shownIds().filter((id) => id !== 'h-2')]
    expect(drawn.slice(0, 3), 'the order he sees holds the row that is gone').toEqual(['h-2', 'h-0', 'h-1'])
    await s.act(() => { s.ctx().bakeOrder(drawn) })
    await wait(s.typing.TYPING_QUIET_MS + 1)
    await s.act(() => { s.ctx().unhideTasks(['h-6']) })
    expect(shownIds(), 'the list, the hidden row back').toEqual(['h-2', 'h-0', 'h-3', 'h-4', 'h-5', 't-0', 't-1', 'h-6', 'h-7', 'h-8', 'h-9', 'h-10', 'h-11', 't-2', 't-3'])
  })
})

describe('a write the server refused, and a row hidden for its Undo', () => {
  // Review r2 R2-3: an order has no ids to read again, so the whole list is, and that answer was
  // taken in as the server's own: held while he typed, with the error line already showing.
  it('a refused order is taken back at once, though he types on', async () => {
    const { reorderTasks } = await api()
    await key()
    vi.mocked(reorderTasks).mockRejectedValueOnce(new Error('The server said no'))
    const before = shownIds(HERE)
    await s.act(() => { s.ctx().reorder(HERE, ['h-7', ...before.filter((id) => id !== 'h-7')]) })
    await wait(1)
    await key()
    expect(s.typing.typingNow(), 'he types on').toBe(true)
    expect(s.ctx().operationError, 'the error line').toBe('The server said no')
    expect(shownIds(HERE), 'the list is back as the server holds it').toEqual(before)
  })

  // Review r3 S2: the mark of a refused write stood until a list answer landed. A reread that
  // failed for good never landed, so the mark stood for the next answer, minutes later.
  it('a refused order whose reread fails for good leaves no mark: the next list answer waits for the typing', async () => {
    const { reorderTasks, fetchTaskList } = await api()
    // The socket's connect check runs a second after the mount, and reads the list again when no
    // read of it is in order (as after a failed one). It is over before the scene, so the only
    // list reads below are the two the scene makes. (Left to run, it took the mark itself.)
    await wait(1_001)
    const reads = vi.mocked(fetchTaskList).mock.calls.length
    await key()
    vi.mocked(reorderTasks).mockRejectedValueOnce(new Error('The server said no'))
    vi.mocked(fetchTaskList).mockRejectedValueOnce(new Error('The list could not be read'))
    const before = shownIds(HERE)
    await s.act(() => { s.ctx().reorder(HERE, ['h-7', ...before.filter((id) => id !== 'h-7')]) })
    await wait(1)
    expect(s.ctx().error, 'the reread failed for good').toBe('The list could not be read')
    // He stops, and types again later; the list is read for another reason.
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(vi.mocked(fetchTaskList).mock.calls.length - reads, 'the reread, and no other read since').toBe(1)
    await key()
    m.server.rows = m.server.rows.map((r) => (r.id === 'h-3' ? { ...r, title: 'Renamed on the server', updated_at: stamp(1) } : r))
    await s.act(() => { s.ctx().refetch() })
    await wait(1)
    await key()
    expect(s.typing.typingNow(), 'he types').toBe(true)
    expect((s.ctx().liveTasks() as unknown as Array<{ id: string; title: string }>).find((t) => t.id === 'h-3')?.title, 'the store took the answer').toBe('Renamed on the server')
    expect(s.shown().find((t) => t.id === 'h-3')?.title, 'held: this answer is the server\'s, not a write of his').toBe('H-3')
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(s.shown().find((t) => t.id === 'h-3')?.title).toBe('Renamed on the server')
  })

  it('a list read again for any other reason still waits for the typing', async () => {
    await key()
    m.server.rows = m.server.rows.map((r) => (r.id === 'h-3' ? { ...r, title: 'Renamed on the server', updated_at: stamp(1) } : r))
    await s.act(() => { s.ctx().refetch() })
    await wait(1)
    expect(s.shown().find((t) => t.id === 'h-3')?.title, 'held').toBe('H-3')
    await wait(s.typing.TYPING_QUIET_MS + 1)
    expect(s.shown().find((t) => t.id === 'h-3')?.title).toBe('Renamed on the server')
  })

  // Review r2 R2-6: only the hidden set changed, so a list that waits for his typing (Home's,
  // back on screen in the middle of a burst) kept the deleted row for the rest of the burst.
  it('hiding a row for its Undo, and putting it back, are writes of the page\'s own', async () => {
    await key()
    await emit('task:updated', row('h-3', { project: HERE, title: 'step 1', updated_at: stamp(1) }))
    const own = s.ctx().ownWrites
    await s.act(() => { s.ctx().hideTasks(['h-9']) })
    expect(s.ctx().ownWrites, 'counted').toBe(own + 1)
    expect(shownIds(HERE)).not.toContain('h-9')
    expect(s.shown().find((t) => t.id === 'h-3')?.title, 'what waited shows with it, as with any write of his').toBe('step 1')
    // Hidden already: nothing to count, nothing let through.
    await key()
    await emit('task:updated', row('h-3', { project: HERE, title: 'step 2', updated_at: stamp(2) }))
    await s.act(() => { s.ctx().hideTasks(['h-9']) })
    expect(s.ctx().ownWrites).toBe(own + 1)
    expect(s.shown().find((t) => t.id === 'h-3')?.title, 'still held').toBe('step 1')
    await s.act(() => { s.ctx().unhideTasks(['h-9']) })
    expect(s.ctx().ownWrites).toBe(own + 2)
    expect(shownIds(HERE)).toContain('h-9')
    expect(s.shown().find((t) => t.id === 'h-3')?.title).toBe('step 2')
  })
})
