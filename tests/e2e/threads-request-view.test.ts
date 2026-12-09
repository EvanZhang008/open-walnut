/**
 * The new Threads screen reads and writes through the real server (experiment threads_request_view,
 * web/src/components/org/OrgRequestView.tsx and request-view-model.ts):
 *
 *   1. "Every experiment on" leaves the screen's switch off (it keeps its own switch), its own choice turns it on;
 *   2. the node's threads route hands the screen the stored requests and replies (threads_requests),
 *      and the screen's model groups them: one thread in two status groups;
 *   3. the Acknowledge the screen sends on one card names its reply (ack_replies,
 *      core/org/thread-requests-write.ts actOnNamed): that reply alone is read, though the old read
 *      marks call it read already (his later message); the request reads Done once both are, and
 *      the decision beside it still waits on him.
 *
 * What's real: server, config, threads store, the requests write layer, the routes. Mocked: constants.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { Server } from 'node:http'
import { createMockConstants } from '../helpers/mock-constants.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-threads-request-view'))

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { answerMark } from '../../src/core/org/thread-requests.js'
import { ackPatchOf, ackSeenOf, entriesOf, namesOf, requestCards, requestGroups } from '../../web/src/components/org/request-view-model'
import { cardView, sharedAnswers } from '../../src/core/org/thread-view.js'
import type { OrgThread as WebThread } from '../../web/src/api/org-threads'

let server: Server
let port: number
let node = ''
const at = (minAgo: number) => new Date(Date.now() - minAgo * 60_000).toISOString()

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown): Promise<{ status: number; json: T }> {
  const res = await fetch(`http://127.0.0.1:${port}${p}`, {
    method,
    headers: { 'content-type': 'application/json' },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

async function threads(): Promise<WebThread[]> {
  const r = await api<{ threads: WebThread[] }>('GET', `/api/v1/tasks/${node}/threads`)
  expect(r.status).toBe(200)
  return r.json.threads
}

beforeAll(async () => {
  await fs.mkdir(`${WALNUT_HOME}/org/threads`, { recursive: true })
  server = await startServer({ port: 0, dev: true })
  port = (server.address() as { port: number }).port
  node = (await addTask({ title: 'Plan the rose bed', project: 'Garden' })).task.id
  await updateTaskRaw(node, { threads_on: true } as never, { emitEvent: true })
  const answerA2 = { text: 'Morden Blush, William Baffin, Therese Bugnet.', at: at(30) }
  // Two requests of his on one thread, numbered as the requests layer stores them: #57 with an
  // update (from the node's summary) and its answer, #58 with a decision waiting on him.
  const rose = {
    id: 'th-a0b0c0d0e012', title: 'Rose bed makeover', titled: true, state: 'needs', tno: 12, createdAt: at(60), updatedAt: at(5),
    reply: 'Checked two nurseries: eleven roses take minus 25.', replyAt: at(50), replyIs: 'reply',
    ask: 'Order 180 litres of compost or 240?', options: [{ id: 'o-180', label: '180 litres', recommended: true }, { id: 'o-240', label: '240 litres' }], needsAt: at(5),
    messages: [
      { id: 'tm-a0b0c001', at: at(60), text: 'Which roses survive clay soil and minus 20?', via: 'chat', req: 57, round: 'A', answer: answerA2, answerFiled: answerMark(answerA2),
        replies: [
          { name: 'A1', at: at(50), filedAt: at(50), kind: 'update', text: 'Checked two nurseries: eleven roses take minus 25.', from: 'summary' },
          { name: 'A2', at: at(30), filedAt: at(30), kind: 'answer', text: 'Morden Blush, William Baffin, Therese Bugnet.', from: 'answer' },
        ] },
      { id: 'tm-a0b0c002', at: at(20), text: 'How much compost for the whole bed?', via: 'chat', readsNothing: true, req: 58, round: 'B',
        replies: [{ name: 'B1', at: at(5), filedAt: at(5), kind: 'ask', text: 'Order 180 litres of compost or 240?', from: 'ask', ask: 'Order 180 litres of compost or 240?', options: ['180 litres', '240 litres'] }] },
    ],
  }
  await fs.writeFile(`${WALNUT_HOME}/org/threads/${node}.json`, JSON.stringify({ version: 1, taskId: node, threads: [rose] }))
}, 60_000)

afterAll(async () => {
  await stopServer()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
}, 60_000)

describe('the new Threads screen on a real server (threads_request_view)', () => {
  it('keeps its own switch: "every experiment on" leaves it off, its own choice turns it on', async () => {
    expect((await api('PUT', '/api/config', { experimental: { every_experiment: true } })).status).toBe(200)
    let cfg = await api<{ experimentalEffective: Record<string, boolean> }>('GET', '/api/config')
    expect(cfg.json.experimentalEffective.threads_request_view).toBe(false)
    expect(cfg.json.experimentalEffective.threads_requests).toBe(true)
    expect((await api('PUT', '/api/config', { experimental: { threads_request_view: true, threads_reply_is_card: true } })).status).toBe(200)
    cfg = await api<{ experimentalEffective: Record<string, boolean> }>('GET', '/api/config')
    expect(cfg.json.experimentalEffective.threads_request_view).toBe(true)
    await vi.waitFor(() => { expect(threadsRequestsNow()).toBe(true) }, { timeout: 5000 })
  })

  it('reads the stored requests from the route and groups them: one thread in two status groups', async () => {
    const g = requestGroups(await threads(), Date.now())
    expect(g.needs.map((x) => [x.t.id, x.requests.map((e) => e.r.no), x.elsewhere])).toEqual([['th-a0b0c0d0e012', [58], 1]])
    expect(g.fyi.map((x) => [x.t.id, x.requests.map((e) => e.r.no), x.elsewhere])).toEqual([['th-a0b0c0d0e012', [57], 1]])
    const fyi = g.fyi[0]!.requests[0]!
    expect(requestCards(fyi.r, Date.now()).cards.map((c) => c.name)).toEqual(['A1', 'A2'])
  })

  it('each card\'s Acknowledge reads that reply alone by its name, though the old read marks call it read; the request is Done once both are', async () => {
    const list = await threads()
    let e = entriesOf(list[0]!).find((x) => x.r.no === 57)!
    let cards = requestCards(e.r, Date.now()).cards
    expect(cards.map((c) => c.name)).toEqual(['A1', 'A2'])
    // His later message (#58) reads #57's answer by the old rule: the old card holds no entry to name.
    expect(ackSeenOf(e, cards[0]!, cardView(e.t, sharedAnswers(list), { reply: true }).entries ?? [])).toBeNull()
    const bad = await api('PATCH', `/api/v1/tasks/${node}/threads/${e.t.id}`, { ack_replies: [{ req: 57, name: 'first' }] })
    expect(bad.status).toBe(400)
    const one = ackPatchOf(e, namesOf(cards[0]!), null)
    expect(one).toEqual({ ack_replies: [{ req: 57, name: 'A1' }] })
    const r1 = await api('PATCH', `/api/v1/tasks/${node}/threads/${e.t.id}`, one)
    expect(r1.status, JSON.stringify(r1.json)).toBe(200)
    e = entriesOf((await threads())[0]!).find((x) => x.r.no === 57)!
    expect(e.r.replies.map((x) => [x.name, x.acted?.how ?? null])).toEqual([['A1', 'ack'], ['A2', null]])
    expect(e.r.status).toBe('fyi')
    cards = requestCards(e.r, Date.now()).cards
    expect(cards.map((c) => c.name)).toEqual(['A2'])
    const r2 = await api('PATCH', `/api/v1/tasks/${node}/threads/${e.t.id}`, ackPatchOf(e, namesOf(cards[0]!), null))
    expect(r2.status, JSON.stringify(r2.json)).toBe(200)
    const after = entriesOf((await threads())[0]!)
    expect(after.find((x) => x.r.no === 57)!.r.status).toBe('done')
    // The decision of #58 is untouched by an Acknowledge, even one naming it: it still waits on him.
    expect((await api('PATCH', `/api/v1/tasks/${node}/threads/${e.t.id}`, { ack_replies: [{ req: 58, name: 'B1' }] })).status).toBe(200)
    expect(entriesOf((await threads())[0]!).find((x) => x.r.no === 58)!.r.status).toBe('needs')
  })
})
