/**
 * How often the held cards of tasks below are read one by one, and drawn for it (web/src/components/org/stay-row-read.ts).
 * 2026-12-28, his page: 124 of these reads in 85 minutes. Every held card was read again at every change of any
 * task below, at every turn end of the node's own session and when another card joined them, reads piled up while
 * one was out, and each answer drew the list, new words or not.
 *
 * That read at any change also corrected a card by chance, so what tells of it now is held here too: its task's own
 * events (whether it takes a reply now, its title), a reconnect, and a read that is slow, failed or overtaken.
 *
 * Counted, never timed, with real React and the page's own reader of one thread. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act, useEffect, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const server = vi.hoisted(() => ({ rows: new Map<string, object | null>(), asked: [] as string[], hold: null as Promise<void> | null, holds: new Map<string, Promise<void>>() }))
vi.mock('@/api/client', () => ({
  apiGet: async (path: string) => {
    const id = decodeURIComponent(path.split('/').pop()!)
    server.asked.push(id)
    const thread = server.rows.get(id)
    const hold = server.holds.get(id) ?? server.hold
    if (hold) await hold
    if (!thread) throw new Error('404')
    return JSON.parse(JSON.stringify({ thread }))
  },
}))
const bus = vi.hoisted(() => new Map<string, Set<(d: unknown) => void>>())
vi.mock('@/hooks/useWebSocket', () => ({
  useEvent: (name: string, fn: (d: unknown) => void) => {
    const ref = useRef(fn)
    ref.current = fn
    useEffect(() => {
      const hear = (d: unknown) => ref.current(d)
      if (!bus.has(name)) bus.set(name, new Set())
      bus.get(name)!.add(hear)
      return () => { bus.get(name)!.delete(hear) }
    }, [name])
  },
}))

const { useStayRows } = await import('../../web/src/components/org/stay-row-read')
type Thread = import('../../web/src/api/org-threads').OrgThread
type Stays = import('../../web/src/components/org/ack-stay').AckStays

const NODE = 'node-garden', at = '2026-12-28T09:00:00.000Z'
const HEDGE = 'task-hedge', POND = 'task-pond', SHED = 'task-shed'
const card = (n: number, task: string, words = 'It is fine.', more: object = {}): Thread => ({
  id: `th-card0000000${n}`, title: `Card ${n}`, state: 'answered', createdAt: at, updatedAt: at, owner: { task_id: task, title: task },
  messages: [{ id: `tm-card0000000${n}`, at, text: 'How is it?', via: 'chat', answer: { text: words, at } }], ...more,
}) as unknown as Thread
const A = card(1, HEDGE), B = card(2, HEDGE), C = card(3, POND)
const holding = (...rows: Thread[]): Stays => ({ stays: new Map(rows.map((row) => [row.id, { row }])), deadline: null }) as unknown as Stays
const LIVE: Thread[] = []

let root: ReturnType<typeof createRoot> | undefined
let draws = 0
let out: ReturnType<typeof useStayRows>
/** Every card any draw named away: one held only for its place leaves the page at that draw (ack-stay-draw.ts placeLost). */
const saidAway = new Set<string>()
function List({ m, node }: { m: Stays; node: string }) { draws++; out = useStayRows(node, LIVE, m); for (const id of out.away) saidAway.add(id); return null }
const show = async (m: Stays, node = NODE) => { await act(async () => { root!.render(h(List, { m, node })) }) }
/** What `step` made the page read and draw. */
async function cost(step: () => unknown): Promise<{ asked: string[]; draws: number }> {
  server.asked = []; draws = 0
  await act(async () => { await step() })
  return { asked: [...server.asked], draws }
}
const tell = (d: object) => { for (const fn of [...bus.get('org-threads:changed') ?? []]) fn({ taskId: NODE, ...d }) }
const hear = (name: string, d?: unknown) => { for (const fn of [...bus.get(name) ?? []]) fn(d) }
const below = (owner: string) => cost(() => tell({ kind: 'below', owner }))
const words = (id: string) => out.rows!.find((t) => t.id === id)?.messages[0]!.answer!.text
const NOTHING = { asked: [], draws: 0 }

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(async () => {
  bus.clear()
  server.hold = null
  server.holds.clear()
  saidAway.clear()
  server.rows = new Map([A, B, C].map((t) => [t.id, t]))
  root = createRoot(document.createElement('div'))
  await show(holding(A, B, C))
  expect(out.rows!.map((t) => t.id)).toEqual([A.id, B.id, C.id])
})
afterEach(async () => { await act(async () => { root?.unmount() }) })

describe('the held cards of tasks below, read one by one', () => {
  it('a change of one task below reads the cards of that task alone', async () => {
    expect((await below(HEDGE)).asked).toEqual([A.id, B.id])
    expect((await below(POND)).asked).toEqual([C.id])
    expect(await below(SHED)).toEqual(NOTHING)
  })

  it('a turn end that only counts its written lines reads none; a change of the node itself reads all', async () => {
    expect(await cost(() => tell({ kind: 'cards-read' }))).toEqual(NOTHING)
    expect(await cost(() => tell({ kind: 'marked' }))).toEqual(NOTHING)
    expect((await cost(() => tell({ kind: 'updated', threadId: 'th-other' }))).asked).toEqual([A.id, B.id, C.id])
  })

  it('a read that brings nothing new draws nothing, whatever the list alone says of the row', async () => {
    const was = out.rows
    server.rows.set(C.id, { ...C, shown: true, counted: false, unread: [], changedAt: '2026-12-28T10:00:00.000Z' })
    expect(await below(POND)).toEqual({ asked: [C.id], draws: 0 })
    expect(out.rows).toBe(was)
  })

  it('new words draw once, and the other cards keep their objects', async () => {
    const was = out.rows!
    server.rows.set(B.id, card(2, HEDGE, 'Trimmed.'))
    expect(await below(HEDGE)).toEqual({ asked: [A.id, B.id], draws: 1 })
    expect(words(B.id)).toBe('Trimmed.')
    expect([out.rows![0], out.rows![2]].every((t, i) => t === was[i * 2])).toBe(true)
  })

  it('changes heard while a card is being read are one more read of it, which has the last words', async () => {
    let answer = () => {}
    server.hold = new Promise((r) => { answer = r })
    const { asked } = await cost(() => {
      tell({ kind: 'below', owner: POND })
      for (let i = 1; i <= 5; i++) { server.rows.set(C.id, card(3, POND, `Words ${i}.`)); tell({ kind: 'below', owner: POND }) }
    })
    expect(asked).toEqual([C.id])
    expect((await cost(async () => { server.hold = null; answer(); await new Promise((r) => setTimeout(r, 5)) })).asked).toEqual([C.id])
    expect(words(C.id)).toBe('Words 5.')
  })

  it('a card that joins the held ones is read alone, and one that left and is missing again is read again', async () => {
    const D = card(4, SHED)
    server.rows.set(D.id, D)
    expect((await cost(() => show(holding(A, B, C, D)))).asked).toEqual([D.id])
    expect((await cost(() => show(holding(A, B, C)))).asked).toEqual([])
    expect((await cost(() => show(holding(A, B, C, D)))).asked).toEqual([D.id])
  })
})

describe('no news is missed', () => {
  it('a card that moved is read at the changes of the task it is on now', async () => {
    server.rows.set(C.id, card(3, SHED))
    // A move tells both tasks (threads-store.ts moveThread).
    await below(POND)
    server.rows.set(C.id, card(3, SHED, 'Moved, then answered.'))
    expect((await below(SHED)).asked).toEqual([C.id])
    expect(words(C.id)).toBe('Moved, then answered.')
  })

  it('a card whose read failed or found none is read at the next change of any task', async () => {
    server.rows.set(C.id, null)
    await below(POND)
    expect(out.away.has(C.id)).toBe(true)
    server.rows.set(C.id, C)
    expect((await below(SHED)).asked).toEqual([C.id])
    expect(out.away.has(C.id)).toBe(false)
    expect(words(C.id)).toBe('It is fine.')
  })

  it('another node shown: its held cards are read for it, and a late answer for the one before is not drawn on it', async () => {
    let answer = () => {}
    server.hold = new Promise((r) => { answer = r })
    server.rows.set(C.id, card(3, POND, 'For the garden.'))
    await below(POND)
    server.hold = null
    server.rows.set(C.id, card(3, POND, 'For the farm.'))
    expect((await cost(() => show(holding(C), 'node-farm'))).asked).toEqual([C.id])
    expect(words(C.id)).toBe('For the farm.')
    await cost(async () => { answer(); await new Promise((r) => setTimeout(r, 5)) })
    expect(words(C.id)).toBe('For the farm.')
  })
})

/** A held promise and what ends it. */
function gate(): { held: Promise<void>; open: () => void } { let open = () => {}; const held = new Promise<void>((r) => { open = r }); return { held, open } }
const settled = () => new Promise((r) => setTimeout(r, 5))

describe('what a held card says of its task', () => {
  const row = (n: number) => out.rows!.find((t) => t.id === `th-card0000000${n}`)!
  const pond = (more: object = {}) => ({ task: { id: POND, title: POND, project: 'Garden', session_id: 's-pond', user_status: { state: 'working' }, ...more } })
  const MACHINE = { user_status: { state: 'waiting', kind: 'machine' } }
  const updated = (d: unknown) => cost(() => hear('task:updated', d))

  it('its task runs again, told by task:updated alone: that card is read once and no longer says it is not running', async () => {
    server.rows.set(C.id, card(3, POND, 'It is fine.', { can_answer_now: false }))
    expect((await updated(pond(MACHINE))).asked).toEqual([C.id])
    expect(row(3).can_answer_now).toBe(false)
    server.rows.set(C.id, card(3, POND, 'It is fine.', { can_answer_now: true }))
    expect(await updated(pond())).toEqual({ asked: [C.id], draws: 1 })
    expect(row(3).can_answer_now).toBe(true)
    // The same again, what no row says of it, and another task's: none.
    expect(await updated(pond())).toEqual(NOTHING)
    expect(await updated(pond({ user_status: { state: 'waiting', kind: 'time' }, note: 'Pump cleaned.' }))).toEqual(NOTHING)
    expect(await updated({ task: { id: SHED, title: SHED } })).toEqual(NOTHING)
  })

  it('a new name, a new session, done or deleted: that task\'s cards are read', async () => {
    await updated(pond())
    server.rows.set(C.id, { ...C, owner: { task_id: POND, title: 'Clean the pond' } })
    expect((await updated(pond({ title: 'Clean the pond' }))).asked).toEqual([C.id])
    expect(row(3).owner!.title).toBe('Clean the pond')
    expect((await updated(pond({ title: 'Clean the pond', session_id: 's-pond-2' }))).asked).toEqual([C.id])
    expect((await cost(() => hear('task:completed', pond()))).asked).toEqual([C.id])
    server.rows.set(A.id, null); server.rows.set(B.id, null)
    expect((await cost(() => hear('task:deleted', { id: HEDGE, task: { id: HEDGE } }))).asked).toEqual([A.id, B.id])
    expect([...out.away]).toEqual([A.id, B.id])
  })

  it('many tasks changed at once: the cards of those it names, and every card when it names none', async () => {
    expect((await updated({ task: null, taskIds: [SHED, POND] })).asked).toEqual([C.id])
    expect(await updated({ task: null, taskIds: [SHED] })).toEqual(NOTHING)
    expect((await updated({ task: null })).asked).toEqual([A.id, B.id, C.id])
  })

  it('what its task said is forgotten where a change of it may go unheard: off the server, and while it is not held', async () => {
    expect((await updated(pond())).asked).toEqual([C.id])
    // Its host went down unheard, and the read after the reconnect says so; then it is back as last heard.
    server.rows.set(C.id, card(3, POND, 'It is fine.', { can_answer_now: false }))
    await cost(() => hear('_ws:reconnected'))
    expect(row(3).can_answer_now).toBe(false)
    server.rows.set(C.id, card(3, POND, 'It is fine.', { can_answer_now: true }))
    expect((await updated(pond())).asked).toEqual([C.id])
    expect(row(3).can_answer_now).toBe(true)
    await show(holding(A, B))
    await show(holding(A, B, C))
    expect((await updated(pond())).asked).toEqual([C.id])
  })
})

describe('no news is missed: off the server, slow, failed, overtaken', () => {
  it('after a reconnect each held card is read once, and what changed meanwhile is drawn', async () => {
    server.rows.set(C.id, card(3, POND, 'Finished while you were away.', { closed: { how: 'done', at, by: `task:${POND}` } }))
    expect((await cost(() => hear('_ws:reconnected'))).asked).toEqual([A.id, B.id, C.id])
    expect(words(C.id)).toBe('Finished while you were away.')
    expect(await cost(() => hear('_ws:reconnected'))).toEqual({ asked: [A.id, B.id, C.id], draws: 0 })
  })

  it('a card read beside a slow one is drawn when its own read is in, and read again at its next change', async () => {
    const slow = gate()
    server.holds.set(A.id, slow.held)
    server.rows.set(B.id, card(2, HEDGE, 'Trimmed.'))
    await cost(async () => { tell({ kind: 'below', owner: HEDGE }); await settled() })
    expect(words(B.id)).toBe('Trimmed.')
    server.rows.set(B.id, card(2, HEDGE, 'Trimmed twice.'))
    expect((await cost(async () => { tell({ kind: 'below', owner: HEDGE }); await settled() })).asked).toEqual([B.id])
    expect(words(B.id)).toBe('Trimmed twice.')
    await act(async () => { server.holds.clear(); slow.open(); await settled() })
  })

  it('cards with new words draw once when their reads land together, and once each when they do not', async () => {
    const news = (say: string) => { for (const [n, t] of [[1, HEDGE], [2, HEDGE], [3, POND]] as const) server.rows.set(`th-card0000000${n}`, card(n, t, say)) }
    news('Watered.')
    expect(await cost(() => tell({ kind: 'updated' }))).toEqual({ asked: [A.id, B.id, C.id], draws: 1 })
    news('Watered twice.')
    const gates = [A, B, C].map((t) => { const g = gate(); server.holds.set(t.id, g.held); return g })
    await cost(() => tell({ kind: 'updated' }))
    let apart = 0
    for (const g of gates) apart += (await cost(async () => { g.open(); await settled() })).draws
    expect(apart).toBe(3)
    expect([A, B, C].map((t) => words(t.id))).toEqual(Array(3).fill('Watered twice.'))
  })

  it('a read that failed after a newer change was heard never says the card is gone', async () => {
    const failing = gate(), next = gate()
    server.holds.set(C.id, failing.held)
    server.rows.set(C.id, null)
    await below(POND)
    server.rows.set(C.id, card(3, POND, 'Cleaned.'))
    await below(POND)
    // The read after it takes a while: what the page draws until then is the card as it was.
    server.holds.set(C.id, next.held)
    expect((await cost(async () => { failing.open(); await settled() })).asked).toEqual([C.id])
    expect([...saidAway]).toEqual([])
    expect(words(C.id)).toBe('It is fine.')
    await cost(async () => { next.open(); await settled() })
    expect(words(C.id)).toBe('Cleaned.')
    expect([...saidAway]).toEqual([])
  })

  it('a card that moved, and was written on by its new task while the read that brings the move was out, has those words', async () => {
    const moving = gate()
    server.holds.set(C.id, moving.held)
    server.rows.set(C.id, card(3, SHED, 'Moved.'))
    await below(POND)
    server.rows.set(C.id, card(3, SHED, 'Moved, then answered.'))
    await below(SHED)
    expect((await cost(async () => { server.holds.clear(); moving.open(); await settled() })).asked).toEqual([C.id])
    expect(words(C.id)).toBe('Moved, then answered.')
  })
})
