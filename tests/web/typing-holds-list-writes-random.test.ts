/**
 * Random sessions of typing over a task list the server and the page both write to
 * (web/src/hooks/useHeldWhileTyping.ts, held in useTasks.ts). Each seed makes one script of keys,
 * pauses, presses that leave the text, long bursts with no pause (some past the hold's bound),
 * server events (a task updated, its status written, completed, created, deleted, the echo of the
 * page's own write), the page's own writes (a rename, a create, a delete) and list reads. The
 * script runs twice on a
 * fresh store: once as written, and once with nobody typing (the keys and the leaves left out,
 * the same waits), which is the list as it was before any hold.
 *
 * Held at every step of the typed run:
 *  - a server event that comes while the person types runs neither the page nor the list, and
 *    neither does a key of a burst under way or a list read answered meanwhile;
 *  - a burst with no pause draws the page only at its bound, and there the list shown is the
 *    store's own, row for row;
 *  - the page's own write shows in the same step (the new words, the new row, the row gone);
 *  - whenever nobody is typing, the list shown is the one of the run with no typing at that step,
 *    row for row: nothing held is lost, nothing is shown twice, and a server write older than the
 *    page's own never comes back over it;
 *  - at the end, after a pause, the two lists are the same.
 *
 * The second half (review r3 S1): random drags and sort switches, made from the list on screen
 * while the server adds rows to it, takes rows away and moves rows between projects. After each
 * one: the order sent names every row the store holds in that project once and no row it does not
 * hold; a row the surface did not draw stands where it stood; the rows he drew are in the order
 * he gave them, so those he did not move keep their order among themselves.
 *
 * One seed again: TYPING_SEED=<n> bun run test:focus tests/web/typing-holds-list-writes-random.test.ts
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { loadTypingStore, orderFaults, row, stamp, type FakeServer, type Row, type TypingStore } from '../helpers/typing-list-store'
import { TYPING_HOLD_MAX_MS, TYPING_QUIET_MS } from '../../web/src/utils/typing-now'

const m = vi.hoisted(() => ({ server: { rows: [], ids: 0 } as FakeServer, handlers: new Map<string, (data: unknown) => void>(), random: 0 }))
vi.mock('@/api/ws', () => ({ wsClient: { state: 'connected', onConnectionChange: () => {}, offConnectionChange: () => {} } }))
vi.mock('@/hooks/useWebSocket', () => ({ useEvent: (name: string, fn: (data: unknown) => void) => { m.handlers.set(name, fn) } }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))
vi.mock('@/api/test-run', () => ({ forThisWindow: <T,>(t: T) => t }))
vi.mock('@/api/write-retry', () => ({ withWriteRetry: <T,>(fn: (opId: string) => Promise<T>) => fn('op') }))
vi.mock('@/utils/random-id', () => ({ randomId: () => `r-${++m.random}` }))
vi.mock('@/components/org/handed-work-feed', () => ({ useHandedWorkFeed: () => {} }))
vi.mock('@/utils/task-pill-status', () => ({ startTaskPillStatus: () => ({ stop: () => {}, refresh: () => {} }) }))
vi.mock('@/stores/entity-label-store', () => ({ setTaskLabelFetcher: () => {}, syncTasks: () => {} }))
vi.mock('@/api/tasks', async () => (await import('../helpers/typing-list-store')).tasksApiMock(m))

const FRAME_MS = 16
const STEPS = 140
/** A stop long enough to end a burst. */
const PAUSE_MS = TYPING_QUIET_MS + 50
const SEEDS = process.env.TYPING_SEED ? [Number(process.env.TYPING_SEED)] : Array.from({ length: 24 }, (_, i) => 1000 + i * 7919)

type Step =
  | { k: 'key' } | { k: 'wait'; ms: number } | { k: 'leave' } | { k: 'read' }
  /** Keys with no pause for `ms`: the clocks of the store (a recheck, a retry) run out under it. */
  | { k: 'burst'; ms: number }
  | { k: 'server-status'; id: string; state: string; n: number }
  | { k: 'server-complete'; id: string; n: number }
  | { k: 'server-echo'; id: string }
  | { k: 'server-update'; id: string; title: string; n: number }
  | { k: 'server-create'; id: string; title: string }
  | { k: 'server-delete'; id: string }
  | { k: 'own-update'; id: string; title: string }
  | { k: 'own-create'; title: string }
  | { k: 'own-delete'; id: string }

function rng(seed: number): () => number {
  let a = seed >>> 0
  return () => { a = (a + 0x6D2B79F5) >>> 0; let t = a; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296 }
}

/** One script: the ids it names exist when their step runs (a made-up model of the list goes along). */
function script(seed: number): Step[] {
  const r = rng(seed)
  const pick = <T,>(of: readonly T[]) => of[Math.floor(r() * of.length)]!
  const ids = Array.from({ length: 12 }, (_, i) => `t-${i}`)
  const steps: Step[] = []
  let n = 0
  let made = 0
  let fromServer = 0
  let lastOwn: string | null = null
  while (steps.length < STEPS) {
    const x = r()
    if (x < 0.33) steps.push({ k: 'key' })
    else if (x < 0.56) steps.push({ k: 'wait', ms: pick([10, 40, 90, 120, 200, 350, PAUSE_MS, PAUSE_MS + 250]) })
    // Under the bound, at about the store's own clocks, and past the bound.
    else if (x < 0.58) steps.push({ k: 'burst', ms: pick([8_000, 12_500, TYPING_HOLD_MAX_MS + 1_500]) })
    else if (x < 0.62) steps.push({ k: 'leave' })
    else if (x < 0.70 && ids.length) steps.push({ k: 'server-update', id: pick(ids), title: `server words ${++n}`, n })
    else if (x < 0.75 && ids.length) steps.push({ k: 'server-status', id: pick(ids), state: pick(['working', 'waiting', 'needs']), n: ++n })
    else if (x < 0.77 && ids.length) steps.push({ k: 'server-complete', id: pick(ids), n: ++n })
    else if (x < 0.78 && lastOwn && ids.includes(lastOwn)) steps.push({ k: 'server-echo', id: lastOwn })
    else if (x < 0.81) { const id = `srv-${++fromServer}`; ids.unshift(id); steps.push({ k: 'server-create', id, title: `from the server ${fromServer}` }) }
    else if (x < 0.83 && ids.length > 4) { const id = pick(ids); ids.splice(ids.indexOf(id), 1); steps.push({ k: 'server-delete', id }) }
    else if (x < 0.91 && ids.length) { lastOwn = pick(ids); steps.push({ k: 'own-update', id: lastOwn, title: `own words ${++n}` }) }
    else if (x < 0.95) { ids.unshift(`made-${++made}`); steps.push({ k: 'own-create', title: `made here ${made}` }) }
    else if (x < 0.97 && ids.length > 4) { const id = pick(ids); ids.splice(ids.indexOf(id), 1); steps.push({ k: 'own-delete', id }) }
    else steps.push({ k: 'read' })
  }
  return steps
}

/** What a row shows, without the fields that only say when. */
const look = (rows: readonly Row[]) => JSON.stringify(rows.map((t) => [t.id, t.title, t.phase, t.status, t.project, t.user_status ?? null]))

interface Run { looks: string[]; broken: string[] }

async function run(steps: readonly Step[], typed: boolean): Promise<Run> {
  m.server.rows = Array.from({ length: 12 }, (_, i) => row(`t-${i}`))
  m.server.ids = 0
  m.server.hold = null
  m.random = 0
  const s: TypingStore = await loadTypingStore(m)
  const looks: string[] = []
  const broken: string[] = []
  const has = (id: string) => s.shown().find((t) => t.id === id)
  /** Every answer of the made-up server in: a write's answer never lands in a later step. */
  const answered = async () => { for (let i = 0; i < 12; i++) await Promise.resolve() }
  const patchServer = (id: string, fields: Partial<Row>): Row => {
    const at = m.server.rows.findIndex((t) => t.id === id)
    if (at >= 0) m.server.rows[at] = { ...m.server.rows[at]!, ...fields }
    return at >= 0 ? { ...m.server.rows[at]! } : row(id, fields)
  }
  // At a burst's bound what waited shows in one draw: the list shown is then the store's own.
  let bounds = 0
  s.typing.onTyping((news) => {
    if (news !== 'bound') return
    bounds++
    if (look(s.shown()) !== look(s.ctx().liveTasks() as unknown as Row[])) broken.push(`bound ${bounds}: the list shown is not the list the store holds`)
  })
  try {
    for (const [i, step] of steps.entries()) {
      const at = `step ${i} ${JSON.stringify(step)}`
      const typing = typed && s.typing.typingNow()
      const before = { ...s.draws }
      const boundsBefore = bounds
      if (step.k === 'key') { if (typed) await s.act(() => { s.key() }) }
      else if (step.k === 'leave') { if (typed) await s.act(() => { s.typing.leftText() }) }
      else if (step.k === 'wait') await s.act(() => vi.advanceTimersByTimeAsync(step.ms).then(() => {}))
      else if (step.k === 'burst') {
        if (!typed) await s.act(() => vi.advanceTimersByTimeAsync(step.ms).then(() => {}))
        else {
          for (let t = 0; t < step.ms; t += 400) { await s.act(() => { s.key() }); await s.act(() => vi.advanceTimersByTimeAsync(400).then(() => {})) }
          // Twice the bounds: an answer on a timer that lands between a bound's draw and the next key shows at once.
          const drew = s.draws.page - before.page
          if (drew > 2 * (bounds - boundsBefore)) broken.push(`${at}: ${drew} draws of the page in a burst with no pause that reached its bound ${bounds - boundsBefore} time(s)`)
          if (step.ms > TYPING_HOLD_MAX_MS && bounds === boundsBefore) broken.push(`${at}: a burst past the bound never reached it`)
        }
      }
      else if (step.k === 'read') await s.act(async () => { s.ctx().refetch(); await answered() })
      else if (step.k === 'server-status') {
        const task = patchServer(step.id, { user_status: { state: step.state }, updated_at: stamp(step.n) })
        await s.act(() => { s.emit('task:updated', { task }) })
      } else if (step.k === 'server-complete') {
        const task = patchServer(step.id, { phase: 'COMPLETE', status: 'done', updated_at: stamp(step.n) })
        await s.act(() => { s.emit('task:completed', { task }) })
      } else if (step.k === 'server-echo') {
        const task = m.server.rows.find((t) => t.id === step.id)
        if (task) await s.act(() => { s.emit('task:updated', { task: { ...task } }) })
      }
      else if (step.k === 'server-update') {
        const fresh = { title: step.title, updated_at: stamp(step.n) }
        const i2 = m.server.rows.findIndex((t) => t.id === step.id)
        if (i2 >= 0) m.server.rows[i2] = { ...m.server.rows[i2]!, ...fresh }
        await s.act(() => { s.emit('task:updated', { task: i2 >= 0 ? { ...m.server.rows[i2]! } : row(step.id, fresh) }) })
      } else if (step.k === 'server-create') {
        const made = row(step.id, { title: step.title, phase: 'TODO' })
        m.server.rows = [made, ...m.server.rows]
        await s.act(() => { s.emit('task:created', { task: { ...made } }) })
      } else if (step.k === 'server-delete') {
        m.server.rows = m.server.rows.filter((t) => t.id !== step.id)
        await s.act(() => { s.emit('task:deleted', { id: step.id }) })
      } else if (step.k === 'own-update') {
        const there = !!has(step.id)
        await s.act(async () => { void s.ctx().update(step.id, { title: step.title }); await answered() })
        if (there && has(step.id)?.title !== step.title) broken.push(`${at}: the page's own words are not shown`)
      } else if (step.k === 'own-create') {
        await s.act(async () => { void s.ctx().create({ title: step.title } as never).catch(() => {}); await answered() })
        if (!s.shown().some((t) => t.title === step.title)) broken.push(`${at}: the row the page made is not shown`)
      } else if (step.k === 'own-delete') {
        await s.act(async () => { void s.ctx().deleteTask(step.id); await answered() })
        if (has(step.id)) broken.push(`${at}: the row the page deleted is still shown`)
      }
      if (typing && (step.k.startsWith('server-') || step.k === 'key' || step.k === 'read') && (s.draws.page !== before.page || s.draws.list !== before.list)) {
        broken.push(`${at}: while typing, it ran the page ${s.draws.page - before.page} and the list ${s.draws.list - before.list} time(s)`)
      }
      looks.push(typed && s.typing.typingNow() ? '' : look(s.shown()))
    }
    // The end: a pause longer than the quiet gap and every answer in.
    for (let i = 0; i < 3; i++) await s.act(() => vi.advanceTimersByTimeAsync(PAUSE_MS).then(() => {}))
    looks.push(look(s.shown()))
  } finally {
    await s.unmount()
  }
  return { looks, broken }
}

describe('random typing sessions over a list the server and the page write to', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), FRAME_MS) as unknown as number)
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  it('the script maker names only rows that exist, and makes every kind of step', () => {
    const kinds = new Set(SEEDS.flatMap((seed) => script(seed).map((st) => st.k)))
    if (!process.env.TYPING_SEED) expect([...kinds].sort()).toEqual(['burst', 'key', 'leave', 'own-create', 'own-delete', 'own-update', 'read', 'server-complete', 'server-create', 'server-delete', 'server-echo', 'server-status', 'server-update', 'wait'])
    expect(script(SEEDS[0]!)).toEqual(script(SEEDS[0]!))
  })

  for (const seed of SEEDS) {
    it(`seed ${seed}: typing holds only the server's writes, and loses none`, async () => {
      const steps = script(seed)
      const plain = await run(steps, false)
      const typed = await run(steps, true)
      expect(plain.broken, 'the run with no typing').toEqual([])
      expect(typed.broken, `seed ${seed}`).toEqual([])
      // Held somewhere: a seed that never types over a server write proves nothing.
      const differs = typed.looks.map((l, i) => (l && l !== plain.looks[i] ? `step ${i} ${JSON.stringify(steps[i] ?? 'the end')}` : null)).filter(Boolean)
      expect(differs, `seed ${seed}: the list shown while nobody types, against the run with no typing`).toEqual([])
      expect(typed.looks.at(-1), `seed ${seed}: the list at the end`).toBe(plain.looks.at(-1))
    })
  }

  it('the sessions do hold server writes while someone types (the guard is not empty)', async () => {
    let held = 0
    for (const seed of SEEDS.slice(0, 3)) {
      const steps = script(seed)
      let typing = false
      for (const st of steps) {
        if (st.k === 'key') typing = true
        else if (st.k === 'wait' && st.ms >= TYPING_QUIET_MS) typing = false
        else if (st.k.startsWith('server-') && typing) held++
      }
    }
    if (!process.env.TYPING_SEED) expect(held).toBeGreaterThan(10)
    // And some burst runs past the hold's bound: a session that never does says nothing of it.
    const pastBound = SEEDS.flatMap((seed) => script(seed)).filter((st) => st.k === 'burst' && st.ms > TYPING_HOLD_MAX_MS).length
    if (!process.env.TYPING_SEED) expect(pastBound).toBeGreaterThan(3)
  })
})

// ── Order writes made from the list on screen (review r3 S1) ──

const PROJECTS = ['Here', 'There'] as const
type OrderStep =
  | { k: 'key' } | { k: 'wait'; ms: number }
  | { k: 'server-create'; id: string; project: string }
  | { k: 'server-delete'; id: string }
  | { k: 'server-move'; id: string; project: string; n: number }
  /** A row of `project` dragged: the one at `from` of the rows drawn, dropped at `to` (both 0 to 1). */
  | { k: 'drag'; project: string; from: number; to: number }
  /** The sort switched to Manual with one row moved: the whole list as drawn becomes the order. */
  | { k: 'bake'; from: number; to: number }

function orderScript(seed: number): OrderStep[] {
  const r = rng(seed)
  const pick = <T,>(of: readonly T[]) => of[Math.floor(r() * of.length)]!
  const ids = Array.from({ length: 12 }, (_, i) => `t-${i}`)
  const steps: OrderStep[] = []
  let n = 0
  let fromServer = 0
  while (steps.length < 90) {
    const x = r()
    if (x < 0.30) steps.push({ k: 'key' })
    else if (x < 0.40) steps.push({ k: 'wait', ms: pick([40, 200, 350, PAUSE_MS]) })
    else if (x < 0.50) { const id = `srv-${++fromServer}`; ids.push(id); steps.push({ k: 'server-create', id, project: pick(PROJECTS) }) }
    else if (x < 0.60 && ids.length > 6) { const id = pick(ids); ids.splice(ids.indexOf(id), 1); steps.push({ k: 'server-delete', id }) }
    else if (x < 0.72) steps.push({ k: 'server-move', id: pick(ids), project: pick(PROJECTS), n: ++n })
    else if (x < 0.93) steps.push({ k: 'drag', project: pick(PROJECTS), from: r(), to: r() })
    else steps.push({ k: 'bake', from: r(), to: r() })
  }
  return steps
}

/** One row of `drawn` moved: the one at `from`, to `to` among the others (both 0 to 1). */
function oneMoved(drawn: readonly string[], from: number, to: number): string[] {
  const moved = drawn[Math.floor(from * drawn.length)]!
  const rest = drawn.filter((id) => id !== moved)
  const at = Math.floor(to * (rest.length + 1))
  return [...rest.slice(0, at), moved, ...rest.slice(at)]
}

interface OrderRun {
  broken: string[]
  /** Order writes made, those made from a list that still drew a row the store no longer held there, and those whose project held a row the list did not draw. */
  writes: number
  overGone: number
  overUnseen: number
}

async function orderRun(steps: readonly OrderStep[]): Promise<OrderRun> {
  m.server.rows = Array.from({ length: 12 }, (_, i) => row(`t-${i}`, { project: PROJECTS[i % 2]! }))
  m.server.ids = 0
  m.server.hold = null
  m.random = 0
  const s: TypingStore = await loadTypingStore(m)
  const { reorderTasks } = await import('../../web/src/api/tasks')
  const out: OrderRun = { broken: [], writes: 0, overGone: 0, overUnseen: 0 }
  const idsOf = (rows: ReadonlyArray<{ id: string; project?: unknown }>, project?: string) => rows.filter((t) => project === undefined || t.project === project).map((t) => t.id)
  const stored = (project?: string) => idsOf(s.ctx().liveTasks() as unknown as Row[], project)
  const note = (before: readonly string[], drawn: readonly string[]) => {
    out.writes++
    if (drawn.some((id) => !before.includes(id))) out.overGone++
    if (before.some((id) => !drawn.includes(id))) out.overUnseen++
  }
  try {
    for (const [i, step] of steps.entries()) {
      const at = `step ${i} ${JSON.stringify(step)}`
      if (step.k === 'key') await s.act(() => { s.key() })
      else if (step.k === 'wait') await s.act(() => vi.advanceTimersByTimeAsync(step.ms).then(() => {}))
      else if (step.k === 'server-create') {
        const made = row(step.id, { project: step.project, phase: 'TODO' })
        m.server.rows = [made, ...m.server.rows]
        await s.act(() => { s.emit('task:created', { task: { ...made } }) })
      } else if (step.k === 'server-delete') {
        m.server.rows = m.server.rows.filter((t) => t.id !== step.id)
        await s.act(() => { s.emit('task:deleted', { id: step.id }) })
      } else if (step.k === 'server-move') {
        const at2 = m.server.rows.findIndex((t) => t.id === step.id)
        if (at2 < 0) continue
        m.server.rows[at2] = { ...m.server.rows[at2]!, project: step.project, updated_at: stamp(step.n) }
        await s.act(() => { s.emit('task:updated', { task: { ...m.server.rows[at2]! } }) })
      } else if (step.k === 'drag') {
        const shown = idsOf(s.shown(), step.project)
        if (shown.length < 2) continue
        const drawn = oneMoved(shown, step.from, step.to)
        const before = stored(step.project)
        const calls = vi.mocked(reorderTasks).mock.calls.length
        await s.act(() => { s.ctx().reorder(step.project, drawn) })
        const sent = vi.mocked(reorderTasks).mock.calls.at(-1) as unknown as [string, string[]] | undefined
        note(before, drawn)
        if (vi.mocked(reorderTasks).mock.calls.length !== calls + 1 || sent?.[0] !== step.project) { out.broken.push(`${at}: no order was sent for ${step.project}`); continue }
        out.broken.push(...orderFaults(`${at}: the order sent`, before, drawn, sent[1]))
        if (stored(step.project).join() !== sent[1].join()) out.broken.push(`${at}: the store's own order is not the one sent`)
      } else {
        const shown = idsOf(s.shown())
        if (shown.length < 2) continue
        const drawn = oneMoved(shown, step.from, step.to)
        const before = stored()
        await s.act(() => { s.ctx().bakeOrder(drawn) })
        note(before, drawn)
        out.broken.push(...orderFaults(`${at}: the store's own order`, before, drawn, stored()))
      }
    }
  } finally {
    await s.unmount()
  }
  return out
}

describe('random drags and sort switches over a list the server adds to, takes from and moves rows in', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] })
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => setTimeout(() => cb(performance.now()), FRAME_MS) as unknown as number)
  })
  afterEach(() => { vi.unstubAllGlobals(); vi.useRealTimers() })

  const runs: OrderRun[] = []
  for (const seed of SEEDS) {
    it(`seed ${seed}: an order names the store's own rows, each once, and moves no row he did not draw`, async () => {
      const got = await orderRun(orderScript(seed))
      runs.push(got)
      expect(got.broken, `seed ${seed}`).toEqual([])
    })
  }

  it('the sessions do write orders from a list that drew a row the store no longer held, and over rows the list did not draw (the guard is not empty)', () => {
    if (process.env.TYPING_SEED) return
    const sum = (key: 'writes' | 'overGone' | 'overUnseen') => runs.reduce((n, r) => n + r[key], 0)
    expect(runs).toHaveLength(SEEDS.length)
    expect(sum('writes')).toBeGreaterThan(200)
    expect(sum('overGone'), 'orders written from a list that drew a row that was gone').toBeGreaterThan(20)
    expect(sum('overUnseen'), 'orders written over a row the list did not draw').toBeGreaterThan(20)
  })
})
