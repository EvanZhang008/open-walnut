/**
 * What the page reads again as an answer of a node's Threads list comes (web/src/components/org/useOrgThreads.ts
 * startRead): the threads that changed, never the whole list. 2026-12-28, a 5 MB list of 162 threads: one thread
 * that changed made the page write both whole lists as text to compare them (37 to 52 ms), and compare every
 * thread word by word with the row it kept (20 ms), in the script his keys wait behind.
 *
 * Counted, never timed: which rows are written as text, and which are compared, by the page's own reader
 * (api/org-threads.ts) on the route's own answers. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useEffect, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import { _resetThreadsDeltaForTesting, deltaAnswer } from '../../src/web/routes/threads-delta-answer.js'

const server = vi.hoisted(() => ({ list: [] as unknown[], answer: (() => null) as (known: string) => unknown, counts: false }))
vi.mock('@/api/client', () => ({
  apiGet: async (_p: string, params: Record<string, string>) => {
    const was = server.counts
    server.counts = false
    try { return server.answer(params.known!) } finally { server.counts = was }
  },
  apiPatch: async () => ({}), apiPost: async () => ({}),
}))
const bus = vi.hoisted(() => new Map<string, Set<(d: unknown) => void>>())
vi.mock('@/hooks/useWebSocket', () => ({
  useEvent: (name: string, fn: (d: unknown) => void) => {
    const ref = useRef(fn)
    ref.current = fn
    useEffect(() => {
      const h = (d: unknown) => ref.current(d)
      if (!bus.has(name)) bus.set(name, new Set())
      bus.get(name)!.add(h)
      return () => { bus.get(name)!.delete(h) }
    }, [name])
  },
}))
vi.mock('@/contexts/TasksContext', () => ({ useTaskStoreActions: () => null }))
vi.mock('@/hooks/useExperimental', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useExperimental: () => false }))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const { useOrgThreads, resetOrgThreadsForTest } = await import('../../web/src/components/org/useOrgThreads')
const { sameRows, takeRows } = await import('../../web/src/components/org/thread-row-merge')

const NODE = 'garden-lead', THREADS = 60
const at = '2026-12-28T09:00:00.000Z'
const row = (i: number, words = 'Two litres a day.', over: Partial<OrgThread> = {}) => ({
  id: `th-bed${String(i).padStart(8, '0')}`, title: `Bed ${i}`, state: 'answered', createdAt: at, updatedAt: at,
  messages: [{ id: `tm-bed${String(i).padStart(8, '0')}`, at, text: 'How much water?', via: 'chat', answer: { text: words, at } }], ...over,
}) as unknown as OrgThread

let root: ReturnType<typeof createRoot> | undefined
let draws = 0
let shown: OrgThread[] | null = null
function Surface() { draws++; shown = useOrgThreads(NODE, true).threads; return null }

const isRow = (v: unknown): v is OrgThread => !!v && typeof v === 'object' && Array.isArray((v as OrgThread).messages)
/** One read of the node, and what it cost: rows written as text (a list counts each of its rows), rows whose fields were compared, draws. */
async function read(): Promise<{ asText: number; compared: string[]; draws: number }> {
  let asText = 0
  const compared = new Set<string>()
  const text = JSON.stringify, keys = Object.keys, before = draws
  const spies = [
    vi.spyOn(JSON, 'stringify').mockImplementation(((v: unknown, ...rest: []) => {
      if (server.counts) asText += Array.isArray(v) ? v.filter(isRow).length : isRow(v) ? 1 : 0
      return text(v, ...rest)
    }) as typeof JSON.stringify),
    vi.spyOn(Object, 'keys').mockImplementation(((v: object) => { if (server.counts && isRow(v)) compared.add(v.id); return keys(v) }) as typeof Object.keys),
  ]
  server.counts = true
  try {
    await act(async () => { for (const h of bus.get('org-threads:changed') ?? []) h({ taskId: NODE, kind: 'updated' }) })
    await act(async () => { await new Promise((r) => setTimeout(r, 5)) })
  } finally { server.counts = false; for (const s of spies) s.mockRestore() }
  return { asText, compared: [...compared], draws: draws - before }
}

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, IS_REACT_ACT_ENVIRONMENT: true })
})
beforeEach(async () => {
  bus.clear()
  resetOrgThreadsForTest()
  _resetThreadsDeltaForTesting()
  server.list = Array.from({ length: THREADS }, (_, i) => row(i))
  server.answer = (known) => JSON.parse(JSON.stringify(deltaAnswer({ threads: server.list }, known, { each: true })))
  root = createRoot(document.createElement('div'))
  await act(async () => { root!.render(createElement(Surface)) })
  await act(async () => { await new Promise((r) => setTimeout(r, 5)) })
  expect(shown).toHaveLength(THREADS)
  draws = 0
})
afterEach(async () => { await act(async () => { root?.unmount() }) })

describe('an answer of the Threads list', () => {
  it('one thread that changed: that one is compared, and no list is written as text', async () => {
    for (const words of ['Three litres a day.', 'Four litres a day.', 'Five litres a day.']) {
      const was = shown!
      server.list = server.list.map((t, i) => (i === 7 ? row(7, words) : t))
      const cost = await read()
      expect(shown![7]!.messages[0]!.answer!.text).toBe(words)
      expect(shown!.filter((t, i) => t !== was[i]).map((t) => t.id), 'the other threads keep their objects').toEqual([row(7).id])
      expect(cost).toEqual({ asText: 2, compared: [row(7).id], draws: 1 })
    }
  })

  it('after a whole answer the rows held and the rows drawn are two sets: compared once, never at each read since', async () => {
    const was = shown
    // The server restarted: it knows no answer it gave, and sends the whole list, nothing in it changed.
    server.list = server.list.map((t, i) => (i === 3 ? row(3, 'A litre a day.') : t))
    _resetThreadsDeltaForTesting()
    const whole = await read()
    expect(whole.compared, 'the whole answer is compared').toHaveLength(THREADS)
    expect(whole.asText).toBe(2)
    expect(shown!.filter((t, i) => t !== was![i])).toHaveLength(1)
    // Nothing changed since: nothing compared, nothing drawn.
    expect(await read()).toEqual({ asText: 0, compared: [], draws: 0 })
    server.list = server.list.map((t, i) => (i === 7 ? row(7, 'Three litres a day.') : t))
    expect(await read()).toEqual({ asText: 2, compared: [row(7).id], draws: 1 })
  })
})

describe('takeRows and sameRows', () => {
  const copy = (l: OrgThread[]) => JSON.parse(JSON.stringify(l)) as OrgThread[]

  it('answer as the whole comparison does, over any run of changes', () => {
    let seed = 11
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed >> 12) % n }
    let list = Array.from({ length: 12 }, (_, i) => row(i)), drawn = list, next = copy(list), id = 12, kept = 0
    for (let step = 0; step < 400; step++) {
      const kind = rnd(7)
      if (kind === 0 && list.length > 1) list = list.filter((_, i) => i !== rnd(list.length))
      else if (kind === 1) list = [row(id++), ...list]
      else if (kind === 2) list = [...list].reverse()
      else if (kind === 3) list = list.map((t, i) => (i === 0 ? row(Number(t.id.slice(-8)), `${step} litres.`, t.owner ? { owner: t.owner } : {}) : t))
      // A thread of a task below under an id the node's own thread has too.
      else if (kind === 4) list = [...list, { ...list[0]!, owner: { task_id: 'bed-task', title: 'Bed' } }].filter((t, i, l) => l.findIndex((x) => x.id === t.id && x.owner?.task_id === t.owner?.task_id) === i)
      // The page changed a row it drew (its own guess of a write) while the reader hands the same row back: the server's row wins.
      else if (kind === 5) drawn = drawn.map((t, i) => (i === 0 ? { ...t, title: `Mine ${step}` } : t))
      // A held answer's own rows again, or a whole answer of new ones.
      next = rnd(3) ? list.map((t) => next.find((x) => JSON.stringify(x) === JSON.stringify(t)) ?? copy([t])[0]!) : copy(list)
      const was = drawn, same = JSON.stringify(was) === JSON.stringify(next)
      const got = takeRows(was, next)
      expect(got).toEqual(list)
      expect(sameRows(was, got)).toBe(same)
      if (same) { expect(got).toBe(was); kept++ }
      for (const t of got) { const had = was.find((x) => JSON.stringify(x) === JSON.stringify(t)); if (had) expect(t).toBe(had) }
      drawn = got
    }
    expect(kept).toBeGreaterThan(50)
  })

  it('no list yet is never the same as one', () => {
    expect(sameRows(null, [])).toBe(false)
  })
})
