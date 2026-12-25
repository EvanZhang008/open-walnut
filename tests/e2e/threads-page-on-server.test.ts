/**
 * One page of a task's Threads is cut where they are kept (src/ops/threads-page.ts, `rows` on
 * GET /api/v1/tasks/:id/threads; 2026-12-24: a lead's list of 155 threads was 4.3 to 4.7 MB, and
 * thread_list and an agent's `api` read brought all of it over a slow link to show 20 rows).
 *
 *   1. a page of 20 of 150 long threads is a page's size;
 *   2. thread_list answers what it answered when it cut the whole list itself, for the same arguments;
 *   3. an agent's `api` read of the list is rows, and its pages reach every thread once;
 *   4. the web's and the phone's reads carry what they always did: nothing of the page, every message.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-threads-page'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { executeOp, getOp } from '../../src/ops/index.js'
import { agentAnswer } from '../../src/ops/answer.js'
import { withOutcome } from '../../src/ops/outcome.js'
import { fitPage, nextPageCall, pageBudget, pageWords, receiptBase, THREAD_LIST_PAGE, threadRow, type Page, type ThreadLike } from '../../src/ops/org-answer-shapes.js'
import { askLean, PAGE_BYTES_MAX } from '../../src/ops/threads-page.js'

type Row = Record<string, unknown> & { id: string }
type Answer = Record<string, unknown> & { threads: Row[]; page?: Page }

let base = ''
let lead = ''
const SID = '11111111-2222-4333-8444-555555555555'
const N = 150
const at = (n: number) => new Date(Date.UTC(2026, 11, 1) + n * 60_000).toISOString()
const hex = (n: number) => n.toString(16).padStart(6, '0')
const STATES = ['answered', 'working', 'needs', 'pending', 'new']
/** 150 invented requests, every sixth closed today, each with 10 long messages and answers. */
const stored = Array.from({ length: N }, (_, i) => ({
  id: `th-${hex(0xa00000 + i)}`, title: `Orchard request ${i}`, titled: true, state: STATES[i % 5],
  ask: `Row ${i} of the orchard`, latest: `Row ${i} is pruned`, reply: 'The row is pruned. '.repeat(20), replyAt: at(i + 60),
  createdAt: at(i), updatedAt: at(i + 100), tasks: ['t-one'],
  opener: { from: 'node', at: at(i), text: 'The first post of it. '.repeat(120) },
  messages: Array.from({ length: 10 }, (_, j) => ({
    id: `tm-${hex(0xb00000 + i * 100 + j)}`, at: at(i + j), via: 'chat', text: `Look at row ${i}, part ${j}. `.repeat(30),
    answer: { text: `Part ${j} is pruned. `.repeat(100), at: at(i + j + 1) },
  })),
  ...(i % 6 === 5 ? { closed: { how: 'acked', at: new Date().toISOString(), by: 'human' } } : {}),
}))
const CLOSED = stored.filter((t) => t.closed).length

async function read(query = '', sid?: string): Promise<{ status: number; text: string; json: Answer }> {
  const res = await fetch(`${base}/api/v1/tasks/${lead}/threads${query}`, sid ? { headers: { 'x-walnut-caller-sid': sid } } : {})
  const text = await res.text()
  return { status: res.status, text, json: JSON.parse(text) as Answer }
}
const op = async (name: string, args: Record<string, unknown>, more: Record<string, unknown> = { callerSid: SID, forAgent: 'mcp' }) => {
  const r = await executeOp(name, args, { apiBase: `${base}/api/v1`, origin: LOCAL_ORIGIN, ...more })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: Answer }).result
}

beforeAll(async () => {
  lead = (await ensureProjectLead('Orchard')).id
  const file = path.join(WALNUT_HOME, 'org', 'threads', `${lead}.json`)
  await fs.mkdir(path.dirname(file), { recursive: true })
  await fs.writeFile(file, JSON.stringify({ version: 1, taskId: lead, threads: stored }))
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
}, 60_000)
afterAll(async () => { await stopServer() })

describe('one page, cut on the server', () => {
  it('is the size of its rows, not of the store', async () => {
    const whole = await read()
    const page = await read('?rows=lean')
    const bodies = await read('?rows=lean&bodies=1')
    const threads = await read('?rows=whole&limit=5')
    expect(whole.text.length).toBeGreaterThan(4_000_000)
    expect(page.text.length).toBeLessThan(20_000)
    expect(bodies.text.length).toBeLessThan(whole.text.length / 7)
    expect(page.json.page).toEqual({ offset: 0, shown: 20, total: N, next_offset: 20 })
    expect(page.json).toMatchObject({ open_count: N - CLOSED, closed_count: CLOSED })
    expect(page.text).not.toContain('Look at row 1, part 0. Look at row 1, part 0. Look at row 1, part 0. Look at row 1, part 0. Look')
    // A page of whole threads is those threads as the whole list gives them.
    expect(threads.json.threads).toEqual(whole.json.threads.slice(0, 5))
  })

  it('whole threads: no page is over its bytes, and the pages reach every thread once, whole', async () => {
    const seen: string[] = []
    let offset: number | undefined = 0
    while (offset !== undefined) {
      const { text, json } = await read(`?rows=whole&limit=100&offset=${offset}`)
      expect(Buffer.byteLength(text)).toBeLessThan(PAGE_BYTES_MAX * 1.2)
      expect(json.page!.shown).toBe(json.threads.length)
      for (const t of json.threads) { seen.push(t.id); expect((t.messages as unknown[]).length).toBe(10) }
      offset = json.page!.next_offset
    }
    const all = (await read()).json.threads.map((t) => t.id)
    expect(seen).toEqual(all)
  })

  it('narrows by ids and state before it cuts, and says which ids are not there', async () => {
    const working = await read('?rows=lean&state=working&limit=3&offset=2')
    expect(working.json.threads).toHaveLength(3)
    expect(working.json.threads.every((t) => t.state === 'working')).toBe(true)
    expect(working.json.page!.total).toBe(stored.filter((t) => !t.closed && t.state === 'working').length)
    const named = await read(`?rows=lean&ids=${stored[5].id},th-ffffff`)
    expect(named.json.threads.map((t) => [t.id, t.state])).toEqual([[stored[5].id, 'closed']])
    expect(named.json.missing).toEqual(['th-ffffff'])
    for (const bad of ['rows=all', 'rows=lean&state=lost', 'rows=lean&limit=0', 'rows=lean&offset=-1']) expect((await read(`?${bad}`)).status, bad).toBe(400)
  })
})

/** Thread_list's answer as it was made until 2026-12-24: the whole list over, then this cut. */
function cutHere(list: Answer, args: Record<string, unknown>): unknown {
  const ids = args.ids as string[] | undefined
  const state = args.state as string | undefined
  const said = `"${String(list.title)}" has ${list.threads.filter((t) => !t.closed).length} open thread(s)${list.closed_count ? ` (${String(list.closed_count)} closed this week)` : ''}.`
  const narrowed = ids || state || args.offset !== undefined || args.limit !== undefined
  const rows = list.threads.filter((t) => (!ids || ids.includes(t.id)) && (!state || (state === 'closed' ? t.closed : state === 'open' ? !t.closed : !t.closed && t.state === state)))
  const missing = ids?.filter((x) => !list.threads.some((t) => t.id === x)) ?? []
  const offset = Number(args.offset ?? 0)
  const result = withOutcome({ ...list, ...(narrowed ? { matched: rows.length } : {}), ...(missing.length ? { missing } : {}) },
    !narrowed ? said : `${said} ${rows.length} match${state ? ` state ${state}` : ''}${ids ? ` of the ${ids.length} id(s) asked` : ''}.${missing.length ? ` Not here: ${missing.join(', ')} (a closed thread is kept a week; a merged one is under the thread it went to).` : ''}`,
    'No further action is required.')
  const want = rows.slice(offset, offset + Number(args.limit ?? THREAD_LIST_PAGE)).map((t) => threadRow(t as unknown as ThreadLike, { bodies: args.bodies === true, bodyMax: args.body_max as number | undefined }))
  const shape = (max: number) => fitPage(want, offset, rows.length, (some, page) => {
    const more = nextPageCall('thread_list', args, page)
    return { ...receiptBase(result, ['missing']), threads: some, page, outcome: `${result.outcome} Showing ${pageWords(page, 'threads')}.`, next: `${more ? `Next page: ${more}. ` : ''}Read one thread with thread_get {"id":"<id>"} (its messages and their ids).` }
  }, pageBudget(max))
  return agentAnswer({ ...getOp('thread_list')!, answer: { ...getOp('thread_list')!.answer!, shape: ({ max }) => shape(max) } }, args, result, false, 'mcp')
}

describe('thread_list', () => {
  const asks: Array<Record<string, unknown>> = [
    {}, { limit: 5 }, { offset: 20 }, { offset: 130, limit: 30 }, { closed: true, offset: 120 }, { state: 'closed' }, { state: 'needs', limit: 4 }, { state: 'open', offset: 100 },
    { ids: [stored[3].id, stored[5].id, 'th-ffffff'] }, { limit: 2, bodies: true }, { bodies: true, body_max: 200 },
  ]
  it.each(asks.map((a) => [JSON.stringify(a), a] as const))('answers the rows it always did for %s', async (_name, asked) => {
    const args: Record<string, unknown> = { task: lead, ...asked }
    const openOnly = !(args.closed || args.state === 'closed' || args.ids)
    const whole = (await read(openOnly ? '?open=1' : '', SID)).json
    expect(await op('thread_list', args)).toEqual(JSON.parse(JSON.stringify(cutHere(whole, args))))
  })

  it('gives `_full` the page\'s threads whole', async () => {
    const full = await op('thread_list', { task: lead, limit: 3, _full: true })
    expect(full.threads).toHaveLength(3)
    expect(full.threads.every((t) => Array.isArray(t.messages) && t.messages.length === 10)).toBe(true)
  })

  it('cuts here what a server from before the page sends whole', async () => {
    const handler = getOp('thread_list')!.handler!
    const old = async (_m: string, p: string) => (await read(new URL(p, 'http://x').searchParams.has('open') ? '?open=1' : '', SID)).json
    const now = async (_m: string, p: string) => (await read(new URL(p, 'http://x').search, SID)).json
    const args = { task: lead, state: 'answered', limit: 6, offset: 3 }
    const agent = { kind: 'agent', answer: {} } as never
    const said = async (call: unknown) => agentAnswer(getOp('thread_list')!, args, await handler(args, call as never, agent), false, 'mcp')
    expect(JSON.parse(JSON.stringify(await said(old)))).toEqual(JSON.parse(JSON.stringify(await said(now))))
  })
})

describe('an agent\'s read of the list through `api`', () => {
  it('is rows that say how to read one thread, and its pages reach every thread once', async () => {
    for (const surface of ['mcp', 'cli']) {
      const seen: string[] = []
      let offset: number | undefined = 0
      while (offset !== undefined) {
        const got: Answer = await op('api', { method: 'GET', path: `/api/v1/tasks/${lead}/threads?offset=${offset}` }, { callerSid: SID, forAgent: surface })
        expect(got._cut, surface).toBeUndefined()
        expect(String(got.next)).toContain(`GET /api/v1/tasks/${lead}/threads/<th-id>`)
        seen.push(...got.threads.map((t) => t.id))
        offset = got.page!.next_offset
      }
      expect(seen.length, surface).toBe(N)
      expect(new Set(seen).size, surface).toBe(N)
    }
  })

  it('leaves other paths, a read that says its form, and a person\'s read as they are', async () => {
    expect(askLean('/api/v1/tasks/t-1/threads')).toBe('/api/v1/tasks/t-1/threads?rows=lean')
    expect(askLean('/api/v1/tasks/t-1/threads?open=1')).toBe('/api/v1/tasks/t-1/threads?open=1&rows=lean')
    for (const p of ['/api/v1/tasks/t-1/threads?rows=whole', '/api/v1/tasks/t-1/threads/th-000001', '/api/v1/tasks/t-1', '/api/v1/tasks?q=/threads']) expect(askLean(p)).toBe(p)
    const mine = await op('api', { method: 'GET', path: `/api/v1/tasks/${lead}/threads` }, { answerReader: 'program' })
    expect(mine.threads).toHaveLength(N)
    expect(mine.page).toBeUndefined()
  })
})

describe('the web\'s and the phone\'s reads', () => {
  const words = (rows: Row[]) => rows.map((t) => (t.messages as Array<{ id: string; text: string; answer: { text: string } }>).map((m) => [m.id, m.text, m.answer.text]))
  it('are the whole list, with nothing of the page in them', async () => {
    const byId = new Map(stored.map((t) => [t.id, t]))
    const keys = ['closed_count', 'shown_count', 'task_id', 'threads', 'title']
    for (const [query, n, more] of [['', N, []], ['?known=&delta=1', N, ['digest']], ['?open=1', N - CLOSED, []], ['?limit=7', 7, []]] as const) {
      const { json } = await read(query)
      expect(Object.keys(json).sort(), query).toEqual([...keys, ...more].sort())
      expect(json.threads, query).toHaveLength(n)
      expect(words(json.threads), query).toEqual(words(json.threads.map((t) => byId.get(t.id) as unknown as Row)))
    }
    // The phone's two reads: his words whole, each answer whole or cut and saying so.
    for (const [query, n] of [['?open=1&answer_max=200', N - CLOSED], ['?closed=1&limit=30&answer_max=120', CLOSED]] as const) {
      const { json } = await read(query)
      expect(Object.keys(json).sort(), query).toEqual(keys)
      expect(json.threads, query).toHaveLength(n)
      for (const t of json.threads) {
        for (const [i, m] of (t.messages as Array<{ text: string; answer: { text: string; clipped?: boolean } }>).entries()) {
          const was = byId.get(t.id)!.messages[i]
          expect(m.text).toBe(was.text)
          expect(m.answer.clipped === true || m.answer.text === was.answer.text).toBe(true)
        }
      }
    }
  })
})
