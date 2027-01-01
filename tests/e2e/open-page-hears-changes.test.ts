/**
 * A page he keeps open all day reads a task's cards again when the server tells it that one changed, and at no other time. So each change the
 * server makes by itself, or for another task, is told at once, and what the page reads then is the card as it is: what it asks him, under
 * which id, with which choices. The page here is a real socket that reads on exactly the events the page reads on (useOrgThreads.ts); it never loads again.
 *
 * What's real: server, stores, routes, the socket, the message queue, the status sync on its own clock. Mocked: constants and the Claude CLI. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-open-page-hears-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { threadsDbOnNow } from '../../src/core/org/threads-backend.js'
import { eachMessageRead } from '../../src/core/org/reads-nothing.js'
import { status5Of } from '../../src/core/org/thread-status5.js'
import { pressWire } from '../../src/core/org/box-ref.js'
import { marksOnly } from '../../src/lib/threads-change.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { asAsked } from '../../web/src/components/org/kept-question.js'

const KIND = { user_kind: 'user_own', user_kind_why: 'He works in the garden himself' }
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
/** How soon he sees it. */
const SOON_MS = 3_000
const TREE = 'Which tree is best beside a gate?', PICKS = ['Apple', 'Pear'], MORE = 'The apple fruits sooner.'

interface Node { id: string; sid: string }
let port = 0, n = 0
async function call(method: string, p: string, body?: unknown, sid?: string): Promise<any> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  expect(res.status, `${method} ${p}: ${text.slice(0, 500)}`).toBeLessThan(300)
  return text ? JSON.parse(text) : undefined
}
async function node(name: string): Promise<Node> {
  n += 1
  const { id } = (await call('POST', '/api/tasks', { title: `${name} ${n}`, source: 'local' })).task as { id: string }, sid = `${String(n).padStart(8, '0')}-aaaa-4bbb-8ccc-dddddddddddd`
  await createSessionRecord(sid, id, '', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  return { id, sid }
}

/** What a card says to him. */
interface Says { state: string; ask?: string; askId?: string; picks: string[]; aside: boolean; closed: boolean }
const saysOf = (t: OrgThread): Says => { const a = asAsked(t as never) as OrgThread; return { state: a.state, ...(a.state === 'needs' ? { ask: a.ask, askId: a.askId } : {}), picks: a.state === 'needs' ? (a.options ?? []).map((o) => o.label) : [], aside: !!t.snoozed && Date.parse(t.snoozed.until) > Date.now(), closed: !!t.closed } }
/** His open page on the threads of one task. */
class Page {
  rows: OrgThread[] = []; heard: Array<{ at: number; name: string; kind?: string; rows: Map<string, Says> }> = []
  private ws!: WebSocket; private busy: Promise<void> = Promise.resolve()
  constructor(readonly w: Node) {}
  async read(): Promise<void> { this.rows = (await call('GET', `/api/v1/tasks/${this.w.id}/threads?rows=whole&limit=100`)).threads }
  async open(): Promise<this> {
    this.ws = new WebSocket(`ws://127.0.0.1:${port}/ws`, { headers: { 'user-agent': BROWSER } })
    await new Promise<void>((resolve, reject) => { this.ws.once('open', () => resolve()); this.ws.once('error', reject) })
    this.ws.on('message', (raw) => {
      const f = JSON.parse(raw.toString()) as { type: string; name?: string; data?: any }
      if (f.type !== 'event') return
      const id = f.data?.task?.id ?? f.data?.taskId, mine = id === this.w.id
      // The page's own two reasons to read (useOrgThreads.ts): a change of this task's threads, and of a task one of its cards is about.
      const reads = f.name === 'org-threads:changed' ? mine && !marksOnly(f.data)
        : f.name === 'task:updated' && this.rows.some((t: any) => t.askOwner?.task === id || t.tasks?.includes(id) || (mine && !!(t.reportAsk || t.heldAsk)))
      if (!reads) return
      const at = Date.now()
      this.busy = this.busy.then(async () => { await this.read(); this.heard.push({ at, name: f.name!, kind: f.data?.kind, rows: new Map(this.rows.map((t) => [t.id, saysOf(t)])) }) })
    })
    await this.read(); return this
  }
  close(): void { this.ws.close() }
  /** His words, sent over the page's own socket. */
  async say(message: string, extra: object): Promise<void> {
    const id = `r-${++n}`
    const answer = new Promise<{ ok?: boolean; error?: string }>((resolve) => { const on = (raw: WebSocket.RawData): void => { const f = JSON.parse(raw.toString()); if (f.type === 'res' && f.id === id) { this.ws.off('message', on); resolve(f) } }; this.ws.on('message', on) })
    this.ws.send(JSON.stringify({ type: 'req', id, method: 'session:send', payload: { sessionId: this.w.sid, message, ...extra } }))
    const a = await answer; expect(a.ok, a.error).toBe(true)
  }
  /** Once `act` ran (or its time `due` came), an event goes out within SOON_MS, and the card `of` what the page reads on it is `want`. */
  async sees(what: string, act: () => Promise<unknown>, of: (rows: ReadonlyMap<string, Says>) => Says | undefined, want: object, due?: number): Promise<void> {
    await this.busy; this.heard = []; await act(); const from = due ?? Date.now()
    const is = (s: Says | undefined): boolean => { try { expect(s).toMatchObject(want); return true } catch { return false } }
    const right = (): boolean => { const last = this.heard.at(-1); return !!last && is(of(last.rows)) }
    await vi.waitUntil(right, { timeout: Math.max(0, from - Date.now()) + SOON_MS, interval: 25 }).catch(() => {})
    expect(right(), `${what}: in ${SOON_MS} ms the page heard ${JSON.stringify(this.heard.map((h) => [h.at - from, h.name, h.kind, of(h.rows)]))}`).toBe(true)
  }
}
const report = (w: Node, more: object = {}) => call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'needs', ask: TREE, ask_more: MORE, ask_kind: 'single', ask_options: PICKS, ...KIND, ...more }, w.sid)
const patch = (w: Node, id: string, body: object, sid?: string) => call('PATCH', `/api/v1/tasks/${w.id}/threads/${id}`, body, sid)
async function answers(page: Page, id: string, words: string, pick?: string): Promise<void> {
  const t = page.rows.find((x) => x.id === id)!, a = asAsked(t as never) as OrgThread
  await page.say(words, { threadId: id, ...pressWire({ ask: a.askId!, ...(pick ? { pick } : {}) }) })
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  port = (server.address() as AddressInfo).port
}, 120_000)
afterAll(async () => { await stopServer(); vi.restoreAllMocks(); await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

describe.each([['the database', true], ['files', false]] as const)('on %s', (_store, onDb) => {
  beforeAll(async () => {
    await call('PUT', '/api/config', { experimental: { ...LIVE_THREADS_FLAGS, threads_sqlite: onDb } })
    await vi.waitFor(() => expect([askThreadsNow(), eachMessageRead(), threadsDbOnNow()]).toEqual([true, true, onDb]), { timeout: 15_000 })
  }, 30_000)
  const only = (rows: ReadonlyMap<string, Says>) => [...rows.values()][0]
  const waits = { state: 'needs', ask: TREE, picks: PICKS, aside: false, closed: false }

  it.each([['by typing', 'Neither, a plum', undefined], ['with a choice', 'Apple', 'Apple']] as const)('a question on a card Walnut opened, answered %s and asked again', async (how, words, pick) => {
    const w = await node('Orchard'), page = await new Page(w).open()
    await page.sees(`${how}: asked first`, () => report(w), only, waits)
    const id = page.rows[0]!.id, askId = asAsked(page.rows[0] as never).askId
    await page.sees(`${how}: answered`, () => answers(page, id, words, pick), only, { state: 'working' })
    await page.sees(`${how}: asked again, same words`, () => report(w, { same_ask_reason: 'The nursery has no plum left.' }), (r) => r.get(id), { ...waits, askId })
    await page.sees(`${how}: answered again`, () => answers(page, id, words, pick), only, { state: 'working' })
    await page.sees(`${how}: asked again, more said`, () => report(w, { ask_more: 'The pear is cheaper now.', same_ask_reason: 'The pear is cheaper now.' }), (r) => r.get(id), { ...waits, askId })
    page.close()
  }, 180_000)

  it('the one card of a task, which it opened itself, comes back from his snooze', async () => {
    const w = await node('Well'), page = await new Page(w).open()
    await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title: 'The well', text: 'The well came up this morning.', reply: 'A pump costs more, a bucket is slow and sure.', from: 'task', state: 'needs', ask: 'Pump or bucket?', options: [{ label: 'Pump' }, { label: 'Bucket' }], ...KIND }, w.sid)
    await vi.waitFor(async () => { await page.read(); expect(page.rows.length).toBe(1) })
    let due = 0
    const own = page.rows[0]!.id, at = (r: ReadonlyMap<string, Says>) => r.get(own)
    await page.sees('the one card snoozed', () => patch(w, own, { snooze: new Date(due = Date.now() + 4_000).toISOString() }), at, { aside: true })
    await page.sees('the one card: time up', async () => {}, at, { state: 'needs', picks: ['Pump', 'Bucket'], aside: false }, due)
    page.close()
  }, 120_000)

  it.each([['as it was first asked', false], ['asked again after his question about it', true]] as const)('a question put aside as an item of its task (Snooze this ask), %s: its card is the one put aside', async (_how, back) => {
    const w = await node('Hedge'), page = await new Page(w).open()
    await page.sees('asked', () => report(w), only, waits)
    if (back) {
      await page.sees('his question', () => page.say('Which one needs less water?', { threadId: page.rows[0]!.id }), only, { state: expect.any(String) })
      // Its words are told to the task once, and nothing is asked by that report.
      await expect(report(w, { ask_more: 'The pear needs less.' })).rejects.toThrow('same_ask')
      await page.sees('asked again', () => report(w, { ask_more: 'The pear needs less.' }), only, waits)
    }
    /** One snooze, read by both: what the card says, and the row of its task. */
    const both = async () => { await page.read(); const t = page.rows.find((x) => !x.closed)!, s = (await call('GET', `/api/v1/tasks/${w.id}`)).task.user_status; return { card: [status5Of(t as never, Date.now()).thread, t.snoozed?.until], row: [s.state, s.snoozed?.until] } }
    const item = async (): Promise<string> => (await call('GET', `/api/v1/tasks/${w.id}`)).task.user_status.actions.find((x: { kind: string }) => x.kind === 'ask').id
    const aside = async (ms: number): Promise<number> => { const due = Date.now() + ms; await call('PUT', `/api/v1/tasks/${w.id}/actions/${await item()}/snooze`, { until: new Date(due).toISOString() }); return due }
    let due = 0
    await page.sees('the item snoozed', async () => { due = await aside(4_000) }, only, { aside: true })
    const until = new Date(due).toISOString()
    expect(await both()).toEqual({ card: ['wait', until], row: ['waiting', until] })
    await page.sees('the item: time up', async () => {}, only, waits, due)
    // Put off once more: the end that counts is the later one.
    await page.sees('snoozed again', async () => { await aside(3_000); due = await aside(7_000) }, only, { aside: true })
    await page.sees('snoozed again: time up', async () => {}, only, waits, due)
    // Taken back on either side, it asks at once on both.
    const asks = { card: ['decide', undefined], row: ['needs', undefined] }
    for (const [side, take] of [['its card', () => patch(w, page.rows[0]!.id, { snooze: '' })], ['its row', async () => call('PUT', `/api/v1/tasks/${w.id}/actions/${await item()}/snooze`, { until: null })]] as const) {
      await page.sees(`snoozed, then taken back on ${side}`, async () => { await aside(600_000) }, only, { aside: true })
      await page.sees(`taken back on ${side}`, take, only, waits)
      expect(await both(), side).toEqual(asks)
    }
    // The task's own snooze of the item rests its row, and it brings that one back; his own stands, and the answer says until when.
    const byTask = async (at: string | null) => call('PUT', `/api/v1/tasks/${w.id}/actions/${await item()}/snooze`, { until: at }, w.sid)
    const later = new Date(Date.now() + 600_000).toISOString()
    await byTask(later)
    expect((await both()).row, 'snoozed by the task').toEqual(['waiting', later])
    await byTask(null)
    expect(await both(), 'brought back by the task').toEqual(asks)
    await page.sees('snoozed by him', async () => { await aside(600_000) }, only, { aside: true })
    const his = (await both()).card[1]
    expect((await byTask(null)).snoozed_until).toBe(his)
    expect(await both(), 'his own stands').toEqual({ card: ['wait', his], row: ['waiting', his] })
    page.close()
  }, 120_000)

  it('a snooze whose time comes, and what another task or Walnut changes', async () => {
    const w = await node('Orchard'), page = await new Page(w).open()
    await page.sees('asked', () => report(w), only, waits)
    let due = 0
    const held = page.rows[0]!.id
    await page.sees('report card snoozed', () => patch(w, held, { snooze: new Date(due = Date.now() + 4_000).toISOString() }), only, { aside: true })
    await page.sees('report card: time up', async () => {}, only, waits, due)
    const own = (await call('POST', `/api/v1/tasks/${w.id}/threads/open`, { title: 'The well', text: 'The well came up this morning.', reply: 'A pump costs more, a bucket is slow.', from: 'task', state: 'answered' }, w.sid)).thread.id as string
    const at = (r: ReadonlyMap<string, Says>) => r.get(own)
    await page.sees('own card asks', () => patch(w, own, { state: 'needs', ask: 'Pump or bucket?', reply: 'A pump costs more, a bucket is slow and sure.', options: [{ label: 'Pump' }, { label: 'Bucket' }], ...KIND }, w.sid), at, { state: 'needs', picks: ['Pump', 'Bucket'] })
    await page.sees('own card snoozed', () => patch(w, own, { snooze: new Date(due = Date.now() + 4_000).toISOString() }), at, { aside: true })
    await page.sees('own card: time up', async () => {}, at, { state: 'needs', picks: ['Pump', 'Bucket'], aside: false }, due)
    const other = await node('Lead')
    await page.sees('another task changes it', () => patch(w, own, { state: 'needs', ask: 'Pump, bucket or rope?', reply: 'A rope is cheapest of all.', options: [{ label: 'Pump' }, { label: 'Rope' }], ...KIND }, other.sid), at, { state: 'needs', ask: 'Pump, bucket or rope?', picks: ['Pump', 'Rope'] })
    await page.sees('another task closes it', () => patch(w, own, { close: 'dropped', close_why: 'The rope was bought already.' }, other.sid), (r) => r.get(own) ?? { closed: true } as Says, { closed: true })
    await page.sees('the task withdraws its report question', () => call('PUT', `/api/v1/tasks/${w.id}/report`, { state: 'working', now: 'Planting.', close_why: 'The gate is gone.' }, w.sid), (r) => r.get(held) ?? { state: 'gone' } as Says, { state: expect.not.stringMatching(/^needs$/) })
    await page.sees('asked once more', () => report(w, { ask: 'Which hedge is best there?', ask_options: ['Yew', 'Box'] }), (r) => [...r.values()].find((x) => x.ask === 'Which hedge is best there?'), { state: 'needs', picks: ['Yew', 'Box'] })
    await page.sees('the task is complete', () => call('PATCH', `/api/tasks/${w.id}`, { phase: 'COMPLETE' }), (r) => ({ state: [...r.values()].some((x) => x.state === 'needs' && !x.closed) ? 'asks' : 'quiet' } as Says), { state: 'quiet' })
    page.close()
  }, 240_000)
})
