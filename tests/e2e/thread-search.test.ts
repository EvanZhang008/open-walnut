/**
 * Threads are searchable (experiment threads_search), on a real server: a message filed into a
 * lead's Threads is found by keyword as soon as its node syncs (src/core/search/thread-index.ts),
 * the row names the thread, the request and its first message; the default search (agents' `search`
 * op) leaves threads out; a merge moves the hit to the thread that holds the request now; a closed
 * thread is found marked closed, and once its week is over, it is gone; the switch off finds
 * nothing and deletes the thread index's file. Every thread document is in the thread index
 * (src/core/search/thread-search-index.ts), none in the shared one. Meaning is checked on the library with the text embedder
 * (tests/core/search/thread-docs.test.ts): an isolated server runs keyword only.
 *
 * Real: server, threads store, search index and wiring, routes. Mocked: constants.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import { execFileSync } from 'node:child_process'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-search'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { ensureProjectLead } from '../../src/core/org/org-store.js'
import { fileThreadMessage, mergeThread, patchThread, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { getSearchV2Index } from '../../src/core/search/wiring.js'
import { THREAD_DOC_KIND } from '../../src/core/search/thread-docs.js'
import { getThreadSearchIndex, threadSearchIndexPath } from '../../src/core/search/thread-search-index.js'

let server: Server
let port = 0
let lead = ''

interface Row { type: string; title: string; snippet: string; taskId?: string; thread?: { node: string; threadId: string; req?: number; messageId?: string; closed: boolean; done: boolean; at: string } }

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method, headers: { 'content-type': 'application/json' }, ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

async function rows(q: string, types?: string): Promise<Row[]> {
  const r = await api<{ results: Row[] }>('GET', `/api/search?q=${encodeURIComponent(q)}${types ? `&types=${types}` : ''}&semanticWaitMs=0`)
  expect(r.status).toBe(200)
  return r.json.results
}

const threadRows = async (q: string) => (await rows(q, 'thread')).filter((r) => r.type === 'thread')

async function switchTo(on: boolean): Promise<void> {
  expect((await api('PUT', '/api/config', { experimental: { threads_search: on } })).status).toBe(200)
}

const threadDocCount = () => getThreadSearchIndex().docCounts().byKind[THREAD_DOC_KIND] ?? 0
const sharedThreadDocs = () => getSearchV2Index().docCounts().byKind[THREAD_DOC_KIND] ?? 0
const fileThere = () => fs.stat(threadSearchIndexPath()).then(() => true, () => false)

beforeAll(async () => {
  await fs.mkdir(WALNUT_HOME, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  await switchTo(true)
  lead = (await ensureProjectLead('Garden')).id
}, 120_000)

afterAll(async () => {
  await stopServer()
})

describe('thread search on a real server', () => {
  let blueberry = ''
  let blueberryMsg = ''

  it('finds a filed message by keyword at once, naming its thread, request and message', async () => {
    const filed = await fileThreadMessage(lead, { text: 'Should the blueberry bushes get pine needle mulch this autumn?', via: 'chat', at: new Date().toISOString() })
    blueberry = filed.thread.id
    blueberryMsg = filed.thread.messages[0].id
    await vi.waitFor(async () => {
      const hit = (await threadRows('blueberry pine mulch'))[0]
      expect(hit?.thread).toMatchObject({ node: lead, threadId: blueberry, messageId: blueberryMsg, closed: false })
    }, { timeout: 15_000, interval: 100 })
    const hit = (await threadRows('blueberry pine mulch'))[0]
    expect(hit.taskId).toBe(lead)
    expect(hit.snippet.toLowerCase()).toContain('blueberry')
    expect(hit.thread!.at).toMatch(/^\d{4}-\d\d-\d\dT/)
    expect(threadDocCount()).toBeGreaterThan(0)
    expect(sharedThreadDocs()).toBe(0)
  }, 30_000)

  it('leaves threads out of the default search, and the slim rows carry the thread', async () => {
    expect((await rows('blueberry pine mulch')).some((r) => r.type === 'thread')).toBe(false)
    const slim = await api<{ results: Array<{ type: string; id: string; thread?: { threadId: string } }> }>('GET', '/api/search?q=blueberry%20pine&types=thread&slim=1&semanticWaitMs=0')
    expect(slim.json.results[0]).toMatchObject({ type: 'thread', id: lead, thread: { threadId: blueberry } })
    // The frozen v1 search takes the new type too; its default is unchanged.
    const v1 = await api<{ results: Row[] }>('GET', '/api/v1/search?q=blueberry%20pine&types=thread&semanticWaitMs=0')
    expect(v1.status).toBe(200)
    expect(v1.json.results[0]?.type).toBe('thread')
  })

  it('a merge moves the hit to the thread that holds the request now', async () => {
    const fig = await fileThreadMessage(lead, { text: 'When should the fig tree be pruned?', via: 'chat', at: new Date().toISOString(), newThreadId: 'th-figfig000001' } as never)
    const figId = fig.thread.id
    expect(figId).not.toBe(blueberry)
    await vi.waitFor(async () => expect((await threadRows('fig tree pruned'))[0]?.thread?.threadId).toBe(figId), { timeout: 15_000, interval: 100 })
    await mergeThread(lead, figId, blueberry, 'human')
    await vi.waitFor(async () => {
      const found = await threadRows('fig tree pruned')
      expect(found[0]?.thread?.threadId).toBe(blueberry)
      expect(found.some((r) => r.thread?.threadId === figId)).toBe(false)
      // By the title it had: the row says where it went, by name, and opens that thread.
      expect(found.find((r) => r.snippet.startsWith('Merged into "'))).toMatchObject({ title: expect.stringContaining('fig tree'), snippet: expect.stringMatching(/^Merged into ".+"$/), thread: { threadId: blueberry } })
    }, { timeout: 15_000, interval: 100 })
  }, 40_000)

  it('a closed thread is found marked closed, also once its week is over: no list shows it, its id opens it whole, and it can be reopened', async () => {
    await patchThread(lead, blueberry, { close: 'dropped' }, 'human')
    const hit = { threadId: blueberry, closed: true, done: true }, found = async () => (await threadRows('blueberry pine mulch'))[0]?.thread
    await vi.waitFor(async () => expect(await found()).toMatchObject(hit), { timeout: 15_000, interval: 100 })
    const past = new Date(Date.now() - 8 * 24 * 3600_000).toISOString()
    await writeThreadsFor(lead, (cur) => ({ file: { ...cur, threads: cur.threads.map((t) => (t.id === blueberry ? { ...t, closed: { ...t.closed!, at: past } } : t)) }, out: null }))
    const api = async (to: string, body?: unknown) => { const r = await fetch(`http://127.0.0.1:${port}/api/v1${to}`, body ? { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {}); return { status: r.status, body: await r.json() as any } }
    const listed = async () => (await api(`/tasks/${lead}/threads`)).body.threads.map((t: { id: string }) => t.id)
    expect(await listed()).not.toContain(blueberry)
    // The index is made again from nothing: it still holds it.
    await fileThreadMessage(lead, { text: 'Does the blackcurrant need netting?', via: 'chat', at: new Date().toISOString() })
    await vi.waitFor(async () => expect((await threadRows('blackcurrant netting')).length).toBe(1), { timeout: 15_000, interval: 100 })
    expect(await found()).toMatchObject(hit)
    await switchTo(false)
    await switchTo(true)
    await vi.waitFor(async () => expect(await found()).toMatchObject(hit), { timeout: 15_000, interval: 100 })
    // Given another title there it is found by that one, still out of every list.
    expect((await api(`/tasks/${lead}/threads/${blueberry}`, { title: 'Whortleberry corner' })).status).toBe(200)
    await vi.waitFor(async () => expect((await threadRows('whortleberry corner'))[0]).toMatchObject({ title: 'Whortleberry corner', thread: hit }), { timeout: 15_000, interval: 100 })
    expect(await listed()).not.toContain(blueberry)
    expect((await api(`/threads/${blueberry}/holder`)).body).toMatchObject({ thread_id: blueberry, task_id: lead, closed: true })
    const one = await api(`/tasks/${lead}/threads/${blueberry}`)
    expect([one.status, one.body.thread.id, !!one.body.thread.closed, one.body.thread.messages.length > 0]).toEqual([200, blueberry, true, true])
    expect(await listed()).not.toContain(blueberry)
    expect((await api(`/tasks/${lead}/threads/${blueberry}`, { reopen: true })).status).toBe(200)
    expect(await listed()).toContain(blueberry)
  }, 60_000)

  it('a card an older release deleted, put back from the history, is found closed and by its id, is in no list, and goes again when it is taken back', async () => {
    const ago = (days: number) => new Date(Date.now() - days * 24 * 3600_000).toISOString(), id = 'th-0000000000b1', aside = path.join(WALNUT_HOME, 'aside'), door = '/api/v1/org/threads-one-shape'
    const git = (...args: string[]) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: aside })
    await fs.mkdir(path.join(aside, 'org', 'threads'), { recursive: true })
    await fs.writeFile(path.join(aside, 'org', 'threads', `${lead}.json`), JSON.stringify({ version: 1, taskId: lead, threads: [{
      id, title: 'Gooseberry bush', titled: true, state: 'answered', createdAt: ago(40), updatedAt: ago(30), by: 'human', closed: { how: 'acked', at: ago(30), by: 'human' },
      messages: [{ id: 'tm-0000000000b1', at: ago(39), text: 'Should the gooseberry bush be thinned?', via: 'chat', answer: { text: 'Yes, in late winter.', at: ago(38) }, readAt: ago(37) }] }] }))
    git('init', '-q'); git('add', '-A'); git('commit', '-qm', 'x')
    const cards = async () => (await api<{ threads: Array<{ id: string }> }>('GET', `/api/v1/tasks/${lead}/threads`)).json.threads.map((t) => t.id), before = await cards()
    expect((await api('POST', door, { step: 'swept_back', dry_run: true, threads: [id] })).status).toBe(400)
    const dry = await api<{ at: string; cards: { first: string[] } }>('POST', door, { step: 'swept_back', dry_run: true, history: aside })
    expect([dry.status, dry.json.cards.first]).toEqual([200, [id]])
    const wrote = await api<{ at: string; cards: { back: number }; failed: string[] }>('POST', door, { step: 'swept_back', dry_run_at: dry.json.at, threads: [id] })
    expect([wrote.status, wrote.json.cards.back, wrote.json.failed]).toEqual([200, 1, []])
    await vi.waitFor(async () => expect((await threadRows('gooseberry thinned'))[0]?.thread).toMatchObject({ threadId: id, closed: true }), { timeout: 15_000, interval: 100 })
    const one = await api<{ thread: { closed?: unknown; messages: Array<{ text: string }> } }>('GET', `/api/v1/tasks/${lead}/threads/${id}`)
    expect([one.status, !!one.json.thread.closed, one.json.thread.messages[0]!.text]).toEqual([200, true, 'Should the gooseberry bush be thinned?'])
    expect(await cards()).toEqual(before)
    const back = await api<{ taken_back: number }>('POST', door, { step: 'swept_back', restore: 'all', written: wrote.json.at })
    expect([back.status, back.json.taken_back]).toEqual([200, 1])
    await vi.waitFor(async () => expect(await threadRows('gooseberry thinned')).toEqual([]), { timeout: 15_000, interval: 100 })
  }, 60_000)

  it('the switch off finds nothing and deletes the thread index; on again brings it back', async () => {
    await fileThreadMessage(lead, { text: 'Do the raspberry canes need a trellis wire?', via: 'chat', at: new Date().toISOString() })
    await vi.waitFor(async () => expect((await threadRows('raspberry trellis')).length).toBe(1), { timeout: 15_000, interval: 100 })
    expect(await fileThere()).toBe(true)
    await switchTo(false)
    expect(await threadRows('raspberry trellis')).toEqual([])
    await vi.waitFor(async () => expect(await fileThere()).toBe(false), { timeout: 15_000, interval: 100 })
    await switchTo(true)
    await vi.waitFor(async () => expect((await threadRows('raspberry trellis')).length).toBe(1), { timeout: 15_000, interval: 100 })
  }, 60_000)
})
