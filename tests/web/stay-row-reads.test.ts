/**
 * How often the held cards of tasks below are read one by one, and drawn for it (web/src/components/org/stay-row-read.ts).
 * 2026-12-28, his page: 124 of these reads in 85 minutes. Every held card was read again at every change of any
 * task below, at every turn end of the node's own session and when another card joined them, reads piled up while
 * one was out, and each answer drew the list, new words or not.
 *
 * Counted, never timed, with real React and the page's own reader of one thread. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act, useEffect, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const server = vi.hoisted(() => ({ rows: new Map<string, object | null>(), asked: [] as string[], hold: null as Promise<void> | null }))
vi.mock('@/api/client', () => ({
  apiGet: async (path: string) => {
    const id = decodeURIComponent(path.split('/').pop()!)
    server.asked.push(id)
    const thread = server.rows.get(id)
    if (server.hold) await server.hold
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
function List({ m, node }: { m: Stays; node: string }) { draws++; out = useStayRows(node, LIVE, m); return null }
const show = async (m: Stays, node = NODE) => { await act(async () => { root!.render(h(List, { m, node })) }) }
/** What `step` made the page read and draw. */
async function cost(step: () => unknown): Promise<{ asked: string[]; draws: number }> {
  server.asked = []; draws = 0
  await act(async () => { await step() })
  return { asked: [...server.asked], draws }
}
const tell = (d: object) => { for (const fn of [...bus.get('org-threads:changed') ?? []]) fn({ taskId: NODE, ...d }) }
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
