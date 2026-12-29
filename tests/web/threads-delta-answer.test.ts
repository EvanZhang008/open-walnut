/**
 * A changed Threads list comes back as what changed (src/web/routes/threads-delta-answer.ts), and the
 * page puts it together to exactly the list a whole read gives (web/src/api/org-threads.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest'
import express from 'express'
import type { AddressInfo } from 'node:net'
import { BASES_MAX, _resetThreadsDeltaForTesting, answerDeltaWhenAsked, deltaAnswer } from '../../src/web/routes/threads-delta-answer.js'
import { noteTurnCardsRead, turnCardsRead } from '../../src/core/org/turn-cards-read.js'
import { answerUnchangedWhenKnown } from '../../src/web/routes/threads-known-digest.js'

type Row = { id: string; title: string; n: number; words?: string; cards_read?: Record<string, number> }
type Body = { task_id: string; title: string; threads: Row[]; closed_count: number }
const server = vi.hoisted(() => ({ body: {} as unknown, asks: [] as Array<Record<string, string>>, sent: [] as unknown[] }))

vi.mock('@/api/client', async () => {
  const { deltaAnswer: answer } = await import('../../src/web/routes/threads-delta-answer.js')
  return {
    apiGet: async (_p: string, params: Record<string, string>) => {
      server.asks.push(params)
      const said = JSON.parse(JSON.stringify(params.delta === '1' ? answer(server.body as Record<string, unknown>, params.known!, { each: params.each === '1' }) ?? server.body : server.body)) as unknown
      server.sent.push(said)
      return said
    },
    apiPatch: async () => ({}), apiPost: async () => ({}),
  }
})
const { fetchOrgThreads, forgetHeldThreads } = await import('../../web/src/api/org-threads')
const { cardsReadWith } = await import('../../web/src/components/org/cards-read')
/** The server's rows as the page keeps them: the node's count of written turn ends is beside the list, on no thread (cards-read.ts). */
const kept = (rows: Row[]) => rows.map(({ cards_read: _count, ...r }) => r)

const row = (i: number, n = 0): Row => ({ id: `th-${String(i).padStart(6, '0')}`, title: `Orchard ${i}`, n, words: 'apples '.repeat(100) })
const body = (threads: Row[], over: Partial<Body> = {}): Body => ({ task_id: 'n1', title: 'Lead', threads, closed_count: 0, ...over })
const said = (b: Body, known: string) => deltaAnswer(b as unknown as Record<string, unknown>, known) as { digest: string; base?: string; unchanged?: boolean; order?: string[]; threads?: Row[]; closed_count?: number }

beforeEach(() => { _resetThreadsDeltaForTesting(); forgetHeldThreads(); server.asks = []; server.sent = [] })

describe('what the server answers', () => {
  it('whole first, unchanged for the same list, then only the thread that changed', () => {
    const rows = [row(1), row(2), row(3)]
    const first = said(body(rows), '')
    expect(first.threads).toEqual(rows)
    expect(first.order).toBeUndefined()
    expect(said(body(rows.map((r) => ({ ...r }))), first.digest)).toEqual({ unchanged: true, digest: first.digest })
    const next = said(body([row(2, 5), row(1), row(3)]), first.digest)
    expect(next.base).toBe(first.digest)
    expect(next.threads).toEqual([row(2, 5)])
    expect(next.order).toEqual([row(2).id, row(1).id, row(3).id])
    expect(next.digest).not.toBe(first.digest)
  })

  it('a change outside the threads is told with no thread', () => {
    const first = said(body([row(1)]), '')
    const next = said(body([row(1)], { closed_count: 4 }), first.digest)
    expect(next).toMatchObject({ closed_count: 4, threads: [], order: [row(1).id] })
  })

  it('answers whole when it does not know the digest, and says no when ids cannot tell the rows apart', () => {
    expect(said(body([row(1)]), 'd12.of-another-server').threads).toEqual([row(1)])
    expect(said(body([row(1), row(1)]), '')).toBeNull()
    expect(deltaAnswer({ threads: [{ title: 'no id' }] }, '')).toBeNull()
    expect(deltaAnswer({ error: 'x' }, '')).toBeNull()
  })

  it('a fact of the node that every thread carries is sent once, and changing it sends no thread', () => {
    const list = (count: number, over: Partial<Row>[] = [{}, {}, {}]) => {
      const cards_read = { 'sid-garden': count }
      return body(over.map((o, i) => ({ ...row(i), cards_read, ...o })))
    }
    const ask = (b: Body, known: string) => deltaAnswer(b as unknown as Record<string, unknown>, known, { each: true }) as ReturnType<typeof said> & { each?: unknown }
    const first = ask(list(1), '')
    expect(first.threads).toEqual(list(1).threads)
    expect(first.each).toBeUndefined()
    expect(ask(list(1), first.digest)).toEqual({ unchanged: true, digest: first.digest })
    const next = ask(list(2), first.digest)
    expect(next).toMatchObject({ base: first.digest, threads: [], each: { cards_read: { 'sid-garden': 2 } } })
    // A thread that changed as well comes whole; one that gains or loses the field is a changed one.
    expect(ask(list(3, [{}, { n: 8 }, {}]), next.digest).threads!.map((t) => t.id)).toEqual([row(1).id])
    expect(ask(list(2, [{}, { cards_read: undefined }, {}]), next.digest).threads!.map((t) => t.id)).toEqual([row(1).id])
    // One thread with an object of its own there: no fact of the node, each thread says its own.
    expect(ask(list(2, [{}, { cards_read: { 'sid-garden': 2 } }, {}]), next.digest).each).toBeUndefined()
    // A page from before `each` reads every thread whole.
    const old = said(list(1), '')
    expect(said(list(2), old.digest).threads).toHaveLength(3)
  })

  it('after a restart the same threads are not sent again, and the first turn end sends none', () => {
    const list = (cards_read: Record<string, number>, n = 0) => body([0, 1, 2].map((i) => ({ ...row(i, i ? 0 : n), cards_read })))
    const ask = (b: Body, known: string) => deltaAnswer(b as unknown as Record<string, unknown>, known, { each: true }) as ReturnType<typeof said> & { each?: unknown }
    const held = ask(list({ 'sid-garden': 7 }), '')
    _resetThreadsDeltaForTesting()
    const back = ask(list(turnCardsRead('n1')), held.digest)
    expect(back).toMatchObject({ base: held.digest, threads: [], each: { cards_read: {} } })
    noteTurnCardsRead('n1', 'sid-garden')
    expect(ask(list(turnCardsRead('n1')), back.digest)).toMatchObject({ base: back.digest, threads: [], each: { cards_read: { 'sid-garden': 1 } } })
    // One thread changed while it was down: this server does not know which, so all of them.
    _resetThreadsDeltaForTesting()
    expect(ask(list({}, 5), held.digest).threads).toHaveLength(3)
  })

  it('a page that reads 40 changed lists again after a reconnect gets none of them whole', () => {
    const lead = (n: number, v: number) => body([row(n, v), row(n + 1000)], { task_id: `n${n}` })
    const held = Array.from({ length: 40 }, (_, n) => said(lead(n, 0), '').digest)
    expect(held.map((d, n) => said(lead(n, 1), d).base)).toEqual(held)
  })

  it('keeps the last answers only, and one in use stays', () => {
    const first = said(body([row(1)]), '')
    for (let i = 0; i < BASES_MAX * 2; i++) {
      said(body([row(2, i)]), '')
      expect(said(body([row(1, 100 + i)]), first.digest).base).toBe(first.digest)
    }
    const old = said(body([row(3)]), '')
    for (let i = 0; i < BASES_MAX; i++) said(body([row(4, i)]), '')
    expect(said(body([row(3, 1)]), old.digest).base).toBeUndefined()
  })
})

describe('what the page draws', () => {
  it('keeps the node\'s count of written turn ends beside the list, and every thread the same object when only it moved', async () => {
    forgetHeldThreads()
    const list = (count: number, n = 0) => { const cards_read = { 'sid-garden': count }; return [{ ...row(1, n), cards_read }, { ...row(2), cards_read }, row(3)] }
    server.body = body(list(1))
    const first = await fetchOrgThreads('n1')
    server.body = body(list(2))
    const moved = await fetchOrgThreads('n1')
    expect(moved).toEqual(kept(list(2)))
    expect([first, moved].map(cardsReadWith)).toEqual([{ 'sid-garden': 1 }, { 'sid-garden': 2 }])
    moved.forEach((t, i) => expect(t).toBe(first[i]))
    expect((server.sent.at(-1) as { threads: unknown[] }).threads).toEqual([])
    server.body = body(list(2, 5))
    const one = await fetchOrgThreads('n1')
    expect(one).toEqual(kept(list(2, 5)))
    expect(one[1]).toBe(moved[1])
    // One thread of its own carries the count itself (no fact of several): read off it, and gone with it.
    server.body = body([{ ...row(1), cards_read: { 'sid-garden': 4 } }])
    const alone = await fetchOrgThreads('n1')
    expect([alone, cardsReadWith(alone)]).toEqual([kept([row(1)]), { 'sid-garden': 4 }])
    // A thread of a task below changed beside it: the answer says nothing of the count, so it is the one held.
    const below = (n: number) => ({ ...row(3, n), owner: { task_id: 't2', title: 'Bed' } }) as Row
    server.body = body([{ ...row(1), cards_read: { 'sid-garden': 4 } }, below(1)])
    expect(cardsReadWith(await fetchOrgThreads('n1'))).toEqual({ 'sid-garden': 4 })
    expect((server.sent.at(-1) as { threads: Row[] }).threads.map((t) => t.id)).toEqual([below(1).id])
    server.body = body([row(1), below(1)])
    expect(cardsReadWith(await fetchOrgThreads('n1'))).toEqual({})
    // The server restarted: the whole list, with no count.
    server.body = body(list(6))
    await fetchOrgThreads('n1')
    _resetThreadsDeltaForTesting()
    server.body = body(kept(list(6)) as Row[])
    expect(cardsReadWith(await fetchOrgThreads('n1'))).toEqual({})
  })

  it('is the whole list after any run of changes, with the threads that did not change the same objects', async () => {
    let seed = 7
    const rnd = (n: number) => { seed = (seed * 1103515245 + 12345) % 2147483648; return (seed >> 12) % n }
    let rows = Array.from({ length: 30 }, (_, i) => row(i))
    let nextId = 30
    let held: unknown[] = []
    for (let step = 0; step < 300; step++) {
      const kind = rnd(8)
      if (kind === 0 && rows.length) rows = rows.filter((_, i) => i !== rnd(rows.length))
      else if (kind === 1) rows = [row(nextId++), ...rows]
      else if (kind === 2) rows = [...rows].reverse()
      else if (kind === 3) _resetThreadsDeltaForTesting()
      else if (kind === 4) rows = []
      else if (kind === 5) rows = rows.map((r, i) => (i === 0 ? { ...r, n: r.n + 1 } : r))
      else if (kind === 6) { const cards_read = { 'sid-garden': rnd(5), 'sid-other': 1 }; rows = rows.map((r, i) => (i % 5 === 4 ? r : { ...r, cards_read: rnd(20) ? cards_read : { 'sid-own': i } })) }
      if (rows.length === 0 && rnd(2)) rows = Array.from({ length: 12 }, () => row(nextId++))
      server.body = body(rows, { closed_count: rnd(2) })
      const before = new Map((held as Row[]).map((r) => [r.id, r]))
      const wasWhole = server.asks.length
      const got = await fetchOrgThreads('n1')
      expect(got).toEqual(kept(rows))
      const last = server.sent.at(-1) as { order?: string[]; threads?: Row[] }
      if (last.order && !(last as { each?: unknown }).each) for (const r of got as unknown as Row[]) if (!last.threads!.some((t) => t.id === r.id)) expect(r).toBe(before.get(r.id))
      expect(server.asks.length - wasWhole).toBe(1)
      held = got
    }
    expect(server.sent.filter((s) => (s as { order?: unknown }).order).length).toBeGreaterThan(100)
    expect(server.sent.filter((s) => (s as { each?: unknown }).each).length).toBeGreaterThan(20)
  })

  it('reads whole once when the answer is built on a list it does not hold', async () => {
    server.body = body([row(1), row(2)])
    await fetchOrgThreads('n1')
    const real = server.body
    server.body = { digest: 'dx', base: 'someone-elses', order: ['th-000009'], threads: [] }
    const asked = fetchOrgThreads('n1')
    server.body = real
    expect((await asked).map((t) => t.id)).toEqual(['th-000001', 'th-000002'])
    expect(server.asks.at(-1)!.known).toBe('')
  })
})

describe('over HTTP', () => {
  it('a small answer for a small change; without delta, or in a host\'s own terms, whole as before', async () => {
    let rows = Array.from({ length: 200 }, (_, i) => row(i))
    const app = express()
    app.use((req, res, next) => { if (req.query.terms) res.locals.hostTermsAtExit = true; next() })
    app.get('/threads', (req, res) => { answerDeltaWhenAsked(req, res); answerUnchangedWhenKnown(req, res); res.json(body(rows)) })
    const listening = app.listen(0)
    try {
      await new Promise((r) => listening.once('listening', r))
      const read = async (q: string) => { const text = await (await fetch(`http://127.0.0.1:${(listening.address() as AddressInfo).port}/threads?${q}`)).text(); return { bytes: text.length, json: JSON.parse(text) as { digest?: string; unchanged?: boolean; order?: string[]; threads?: Row[] } } }
      const first = await read('known=&delta=1')
      rows = rows.map((r, i) => (i === 50 ? { ...r, n: 9 } : r))
      const next = await read(`known=${first.json.digest}&delta=1`)
      expect(next.json.threads).toEqual([rows[50]])
      expect(next.bytes).toBeLessThan(first.bytes / 20)
      expect((await read(`known=${next.json.digest}&delta=1`)).json.unchanged).toBe(true)
      for (const q of [`known=${first.json.digest}`, `known=${first.json.digest}&delta=1&terms=1`]) {
        const whole = (await read(q)).json
        expect(whole.order).toBeUndefined()
        expect(whole.threads).toEqual(rows)
      }
      expect((await read('')).json).toEqual(body(rows))
    } finally { listening.close() }
  })
})
