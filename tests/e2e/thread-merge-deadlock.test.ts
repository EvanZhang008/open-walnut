/**
 * Two threads on one node that each refused to merge into the other (2026-12-14): the thread Walnut
 * opened for the task's own question (ask_threads) and a card in needs with options, both about one
 * decision. Merging the first into the second was refused because it "carries the task's own
 * question", the second into the first because it "carries a needs", and each refusal named the
 * other way. Held here, on a real server with only the Claude CLI faked (src/core/org/thread-merge-way.ts):
 *
 *   1. the task's question and a needs card with its own decision id: a plain merge is refused both
 *      ways (each card holds a decision of his, and alike words are no proof), naming the merge that
 *      says they are one decision; that merge goes into the older card, carrying the task's own
 *      question (its link moves to the card that stays); the task's Needs you names that card, the
 *      only one in needs, under the task's decision id; his press on it answers that ask, the task
 *      withdrawing it releases the card, a reworded report keeps its id there; two cards of one
 *      decision id opened at one time merge one way;
 *   2. two different decisions: refused both ways, each refusal naming only calls that go through;
 *      supersedes between two needs cards goes through; two decisions with the same generic choices
 *      (review 2: the apple trees and the hedge, Monday or Tuesday) are never fused, both stay shown.
 *
 * The merge that says "one decision" is thread_update {merge_into, decision: "same"}, made here
 * through its real HTTP route (PATCH, src/web/routes/org-threads-v1.ts); decision "new" beside
 * merge_into is refused there (two decisions stay two cards), and decision "same" without a merge
 * keeps its own meaning (a card asking its decision again).
 *
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-merge-deadlock-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Task } from '../../src/core/types.js'

let base = ''
let leadId = ''
const LEAD_SID = 'bbbbbbbb-1111-4222-8333-444444444401'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

async function call(p: string, method: string, body: unknown, sid?: string): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`${base}/api/v1${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> }
}
const message = (r: { body: Record<string, any> }): string => r.body.error?.message ?? JSON.stringify(r.body)
async function derive(...ids: string[]): Promise<void> {
  await settleUserStatusSync()
  await syncUserStatuses(new Set(ids))
  await settleUserStatusSync()
}

async function taskWithSession(title: string, sid: string): Promise<string> {
  const id = (await addTask({ title, project: 'Garden', parent_task_id: leadId })).task.id
  await createSessionRecord(sid, id, 'Garden', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' })
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, threads_on: true } as never, { source: 'test' })
  const fake = { sessionId: sid, askSideQuestion: vi.fn(async () => ''), detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, fake)
  return id
}
const askItem = (t: Task) => t.user_status?.actions?.find((i) => i.kind === 'ask')

/** The merge saying the two cards ask him one decision (thread_update decision "same"), through the real route. */
async function statedMerge(id: string, sid: string, from: string, into: string): Promise<OrgThread> {
  const r = await call(`/tasks/${id}/threads/${from}`, 'PATCH', { merge_into: into, decision: 'same' }, sid)
  expect(r.status, message(r)).toBe(200)
  expect(r.body.merged).toBe(from)
  return r.body.thread as OrgThread
}
/** The call a refusal names for the merge that says the two are one decision. */
const statedCall = (from: string, into: string) => `thread_update {"id":"${from}","merge_into":"${into}","decision":"same"}`

/** The task's own question on the thread Walnut opens for it, then a card in needs (his request, put before him) added beside it. */
async function pairOf(id: string, sid: string, ask: { ask: string; options: string[] }, card: { id: string; ask: string; options: string[]; minAgo: number; opened?: boolean }): Promise<{ askThread: OrgThread; card: OrgThread }> {
  const set = await call(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask: ask.ask, ask_more: 'The south bed gets the most sun; the east bed is closer to the tap.', ask_kind: 'single', ask_options: ask.options, user_kind: 'user_own', user_kind_why: 'It is his own garden' }, sid)
  expect(set.status, message(set)).toBe(200)
  await derive(id)
  await vi.waitFor(async () => expect((await readThreads(id)).threads.some((t) => t.askThread && t.reportAsk)).toBe(true), { timeout: 5000 })
  const needs: OrgThread = {
    id: card.id, title: card.ask, titled: true, ask: card.ask, state: 'needs', askId: `ask-${card.id.slice(3)}`,
    options: card.options.map((label, i) => ({ id: `o${i + 1}`, label })), needsAt: ago(card.minAgo - 1),
    createdAt: ago(card.minAgo), updatedAt: ago(card.minAgo - 1), by: `task:${id}`,
    reply: `${card.ask} I recommend ${card.options[0]}.`, replyAt: ago(card.minAgo - 1), reply_by: `task:${id}`,
    messages: card.opened ? [] : [{ id: `tm-${card.id.slice(3)}`, at: ago(card.minAgo), text: 'Where do the tomatoes go this year?', via: 'chat', answer: { text: 'Asking you on this card.', at: ago(card.minAgo - 1) } }],
    // The node's own card (its first post), or his request it put before him.
    ...(card.opened ? { opener: { text: 'The seedlings are ready to go out.', at: ago(card.minAgo), from: 'node', by: `task:${id}` } } : {}),
  } as OrgThread
  await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, needs] }, out: null }))
  const threads = (await readThreads(id)).threads
  return { askThread: threads.find((t) => t.askThread)!, card: threads.find((t) => t.id === card.id)! }
}

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  await createSessionRecord(LEAD_SID, leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'idle' } as never)
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { ask_threads: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => expect(askThreadsNow()).toBe(true), { timeout: 5000 })
})

afterAll(async () => {
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('the task\'s own question and a needs card about one decision', () => {
  // The card his request opened (no first post of the node), and the node's own card (as reported).
  for (const [n, opened, crop] of [[1, false, 'tomatoes'], [2, true, 'peppers']] as const) {
    const SID = `merge-deadlock-same-${n}`
    it(`a plain merge is refused both ways naming the stated one, which goes and carries both (${opened ? 'the node\'s card' : 'his request'})`, async () => {
      const id = await taskWithSession(`Tomato beds ${n}`, SID)
      // The card in needs is older than the thread Walnut opened for the task's question.
      const { askThread, card } = await pairOf(id, SID,
        // One task of a team asking one decision is all one decision; each case asks its own crop.
        { ask: `Which bed do the ${crop} go in: the south bed or the east bed?`, options: ['South bed', 'East bed'] },
        { id: `th-70a70a7${n}`, ask: `Which bed do the ${crop} go in, the south bed or the east bed?`, options: ['South bed', 'East bed'], minAgo: 90, opened })
      expect(askThread.reportAsk).toBeTruthy()
      const askId = askThread.reportAsk!.id

      // Each holds a decision of his under its own id: a plain merge is refused both ways, naming the
      // merge that says they are one decision (into the older card) and that two stay two cards.
      for (const [from, into] of [[card.id, askThread.id], [askThread.id, card.id]] as const) {
        const plain = await call(`/tasks/${id}/threads/${from}`, 'PATCH', { merge_into: into }, SID)
        expect(plain.status, message(plain)).toBe(409)
        expect(message(plain)).toContain(statedCall(askThread.id, card.id))
        expect(message(plain)).toMatch(/stay two cards/)
        expect(message(plain)).not.toMatch(/task_report_set/)
      }
      expect((await readThreads(id)).threads.filter((t) => !t.closed && !t.movedTo).map((t) => t.id).sort()).toEqual([askThread.id, card.id].sort())

      await statedMerge(id, SID, askThread.id, card.id)
      const kept = (await readThreads(id)).threads.find((t) => t.id === card.id)!
      // One decision: the card holds it as the task's own question (read as needs while the task asks
      // it, under the task's decision id), never as a second needs with an id of its own.
      expect(kept.state).toBe('working')
      expect(kept.askId).toBeUndefined()
      expect(kept.options).toBeUndefined()
      // The task's own question moved with it: its link is on the card that stays, and nowhere else.
      expect(kept.reportAsk?.id).toBe(askId)
      expect(kept.askThread?.id).toBe(askThread.askThread!.id)
      expect(kept.was).toContain(askThread.id)
      // His words and their answers stay, with the moving card's first post on the card.
      if (!opened) expect(kept.messages.map((m) => m.answer?.text)).toEqual(['Asking you on this card.'])
      const open = (await readThreads(id)).threads.filter((t) => !t.closed && !t.movedTo)
      expect(open.map((t) => t.id)).toEqual([card.id])
      // His Needs you still shows the task's ask, on the card that stays: one card, one decision.
      await derive(id)
      const task = await getTask(id)
      expect(askItem(task), JSON.stringify(task.user_status)).toBeTruthy()
      expect((await readThreads(id)).threads.filter((t) => t.reportAsk && !t.closed && !t.movedTo).map((t) => t.id)).toEqual([card.id])
      expect((await readThreads(id)).threads.filter((t) => !t.closed && !t.movedTo)).toHaveLength(1)
      await shownOnce(id, card.id, askId)
    })
  }
})

type Listed = OrgThread & { heldAsk?: { id: string; ask: string } }
async function listed(id: string): Promise<Listed[]> {
  const res = await fetch(`${base}/api/v1/tasks/${id}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: Listed[] }).threads
}

/**
 * The decision shows once: the task's Needs you item points at the card that stays, that card is
 * the only one in needs, and it carries the task's decision id (the press on it answers that id).
 */
async function shownOnce(id: string, cardId: string, askId: string): Promise<Listed> {
  const item = askItem(await getTask(id))
  expect(item, 'the task still asks').toBeTruthy()
  expect(item).toMatchObject({ id: askId, threadId: cardId })
  const shown = await listed(id)
  expect(shown.filter((t) => t.state === 'needs' && !t.closed).map((t) => t.id), 'one card waits on him').toEqual([cardId])
  const card = shown.find((t) => t.id === cardId)!
  expect(card).toMatchObject({ askId, heldAsk: { id: askId } })
  return card
}

/** The task's question and an older card in needs about one decision, merged as the caller says it is one. */
async function mergedPair(title: string, sid: string, ask: { ask: string; options: string[] }, card: { id: string; ask: string; options: string[]; minAgo: number }): Promise<{ id: string; card: OrgThread; askId: string }> {
  const id = await taskWithSession(title, sid)
  const pair = await pairOf(id, sid, ask, card)
  const askId = pair.askThread.reportAsk!.id
  await statedMerge(id, sid, pair.askThread.id, pair.card.id)
  await derive(id)
  return { id, card: pair.card, askId }
}

const BEDS = ['South bed', 'East bed']

/** The web console's send: the WebSocket RPC `session:send` (web/src/api/session-send.ts). */
function rpc(method: string, payload: unknown): Promise<{ ok: boolean; error?: string }> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${base.replace(/^http/, 'ws')}/ws`)
    const reqId = `t-${Math.random().toString(36).slice(2)}`
    const timer = setTimeout(() => { ws.close(); reject(new Error(`rpc ${method} timed out`)) }, 20_000)
    ws.once('error', reject)
    ws.on('message', (raw: Buffer | string) => {
      const frame = JSON.parse(raw.toString()) as { type: string; id?: string; ok?: boolean; error?: string }
      if (frame.type !== 'res' || frame.id !== reqId) return
      clearTimeout(timer)
      ws.close()
      resolve({ ok: !!frame.ok, error: frame.error })
    })
    ws.once('open', () => ws.send(JSON.stringify({ type: 'req', id: reqId, method, payload })))
  })
}

describe('after the merge the decision is one, end to end', () => {
  // The web's click on the held card's option goes by the WebSocket RPC (session-chat.ts), the phone's
  // by the HTTP route (session-send-v1.ts): both file through prepareHintedSend (core/hints/hint-send.ts).
  for (const [n, way] of [[1, 'the web\'s session:send'], [2, 'POST /api/v1/sessions/:id/messages']] as const) {
    it(`his press on the card's option (${way}) answers the task's ask on that card, once`, async () => {
      const SID = `merge-deadlock-press-${n}`
      const { id, card, askId } = await mergedPair(`Leek beds ${n}`, SID,
        { ask: `Which bed do the leeks of row ${n} go in: the south bed or the east bed?`, options: BEDS },
        { id: `th-71a71a7${n}`, ask: `Which bed do the leeks of row ${n} go in, the south bed or the east bed?`, options: BEDS, minAgo: 90 })
      const held = await shownOnce(id, card.id, askId)
      expect(held.options?.map((o) => o.label)).toEqual(BEDS)
      // The held card answers through the task's ask item: his words to its session, filed under that card (threadId).
      const words = `Answer to "${held.heldAsk!.ask}": South bed`
      if (n === 1) {
        const r = await rpc('session:send', { sessionId: SID, message: words, threadId: card.id, userUuid: randomUUID() })
        expect(r.ok, r.error).toBe(true)
      } else {
        const res = await fetch(`${base}/api/v1/sessions/${SID}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: words, threadId: card.id }) })
        expect(res.status, await res.clone().text()).toBeLessThan(300)
      }
      // The task hears it once, and it is filed once, on that card.
      await vi.waitFor(async () => expect((await readThreads(id)).threads.find((t) => t.id === card.id)!.messages.filter((m) => m.text === words)).toHaveLength(1), { timeout: 5000 })
      expect((await getQueue(SID)).filter((m) => m.message.includes('South bed'))).toHaveLength(1)
      expect((await readThreads(id)).threads.filter((t) => t.messages.some((m) => m.text === words)).map((t) => t.id)).toEqual([card.id])
      await derive(id)
      // Nothing waits on him any more: not the card, not a second card for the task's ask, no old buttons, no old words as news.
      const after = await listed(id)
      expect(after.filter((t) => t.state === 'needs' && !t.closed)).toEqual([])
      const done = after.find((t) => t.id === card.id)!
      expect(done.heldAsk).toBeUndefined()
      expect(done.state).toBe('working')
      expect(done.options).toBeUndefined()
      expect(askItem(await getTask(id))?.threadId).toBeUndefined()
    })
  }

  it('the task withdrawing its ask releases that same card', async () => {
    const SID = 'merge-deadlock-withdraw-1'
    const { id, card, askId } = await mergedPair('Onion beds', SID,
      { ask: 'Which bed do the onions go in: the south bed or the east bed?', options: BEDS },
      { id: 'th-71b71b71', ask: 'Which bed do the onions go in, the south bed or the east bed?', options: BEDS, minAgo: 90 })
    await shownOnce(id, card.id, askId)
    const set = await call(`/tasks/${id}/report`, 'PUT', { state: 'working', now: 'Planting the onions in the south bed, as the plan says.' }, SID)
    expect(set.status, message(set)).toBe(200)
    await derive(id)
    expect(askItem(await getTask(id))).toBeUndefined()
    const after = await listed(id)
    expect(after.filter((t) => t.state === 'needs' && !t.closed)).toEqual([])
    // It reads as the node's own work: no stale needs, no buttons of a decision that is over, no old summary as a new result.
    const released = after.find((t) => t.id === card.id)!
    expect(released.heldAsk).toBeUndefined()
    expect(released.state).toBe('working')
    expect(released.options).toBeUndefined()
    expect(released.askId).toBeUndefined()
  })

  it('a reworded report keeps its decision id on the same card', async () => {
    const SID = 'merge-deadlock-reword-1'
    const { id, card, askId } = await mergedPair('Garlic beds', SID,
      { ask: 'Which bed does the garlic go in: the south bed or the east bed?', options: BEDS },
      { id: 'th-71c71c71', ask: 'Which bed does the garlic go in, the south bed or the east bed?', options: BEDS, minAgo: 90 })
    await shownOnce(id, card.id, askId)
    const again = 'Where should the garlic be planted, the south bed or the east bed?'
    const set = await call(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask: again, ask_id: askId, ask_more: 'The south bed drains best.', ask_kind: 'single', ask_options: BEDS, user_kind: 'user_own', user_kind_why: 'It is his own garden' }, SID)
    expect(set.status, message(set)).toBe(200)
    await derive(id)
    expect((await getTask(id)).status_report?.ask_id).toBe(askId)
    const held = await shownOnce(id, card.id, askId)
    expect(held.heldAsk?.ask).toBe(again)
  })
})

describe('one decision id, two cards opened at one time', () => {
  it('two needs cards of one decision opened at one time merge one way, and the refusal names it', async () => {
    const SID = 'merge-deadlock-tie-1'
    const id = await taskWithSession('Radish rows', SID)
    const born = ago(60)
    // The second card asks the decision again under its id (a reworded ask keeps its decision id).
    const card = (cid: string, ask: string): OrgThread => ({
      id: cid, title: ask, titled: true, ask, state: 'needs', askId: 'ask-72b72b72',
      options: [{ id: 'o1', label: 'This week' }, { id: 'o2', label: 'Next week' }], needsAt: born,
      createdAt: born, updatedAt: born, by: `task:${id}`, reply: `${ask} I recommend this week.`, replyAt: born, reply_by: `task:${id}`,
      opener: { text: 'The radish seed came.', at: born, from: 'node', by: `task:${id}` }, messages: [],
    } as OrgThread)
    const a = card('th-72b72b72', 'Sow the radishes this week or next week?')
    const b = card('th-72c72c72', 'Sow the radishes this week or next week?')
    await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, a, b] }, out: null }))
    // Of two opened at one time, the first by id stays: the other way is refused, naming this one.
    const ab = await call(`/tasks/${id}/threads/${a.id}`, 'PATCH', { merge_into: b.id }, SID)
    expect(ab.status, message(ab)).toBe(409)
    expect(message(ab)).toContain(`thread_update {"id":"${b.id}","merge_into":"${a.id}"}`)
    const ba = await call(`/tasks/${id}/threads/${b.id}`, 'PATCH', { merge_into: a.id }, SID)
    expect(ba.status, message(ba)).toBe(200)
    const open = (await readThreads(id)).threads.filter((t) => !t.closed && !t.movedTo)
    expect(open.map((t) => t.id)).toEqual([a.id])
    expect(open[0]).toMatchObject({ state: 'needs' })
  })
})

describe('two different decisions', () => {
  it('the task\'s own question and a needs card: refused both ways, naming only the merge saying they are one', async () => {
    const SID = 'merge-deadlock-two-1'
    const id = await taskWithSession('Bean rows', SID)
    const { askThread, card } = await pairOf(id, SID,
      { ask: 'Which bed do the beans go in: the south bed or the east bed?', options: ['South bed', 'East bed'] },
      { id: 'th-70b70b70', ask: 'Bamboo or metal canes for the bean trellis?', options: ['Bamboo', 'Metal'], minAgo: 90, opened: true })
    const into = await call(`/tasks/${id}/threads/${askThread.id}`, 'PATCH', { merge_into: card.id }, SID)
    const back = await call(`/tasks/${id}/threads/${card.id}`, 'PATCH', { merge_into: askThread.id }, SID)
    for (const r of [into, back]) {
      expect(r.status, message(r)).toBe(409)
      expect(message(r)).toMatch(/two different decisions/)
      expect(message(r)).toContain(statedCall(askThread.id, card.id))
      // supersedes cannot take the task's own question off (only its report does): it is not named.
      expect(message(r)).not.toMatch(/supersedes/)
      expect(message(r)).not.toMatch(/task_report_set/)
    }
    // Not named, and rightly: the real supersedes route cannot take the task's own question off.
    const sup = await call(`/tasks/${id}/threads/${card.id}`, 'PATCH', { supersedes: [askThread.id] }, SID)
    expect(sup.status, message(sup)).toBe(409)
    expect(message(sup)).toMatch(/task's own question/)
  })

  it('two needs cards of the node: refused both ways, and the supersedes it names goes through', async () => {
    const SID = 'merge-deadlock-two-2'
    const id = await taskWithSession('Squash patch', SID)
    const card = (cid: string, ask: string, options: string[], minAgo: number): OrgThread => ({
      id: cid, title: ask, titled: true, ask, state: 'needs', askId: `ask-${cid.slice(3)}`,
      options: options.map((label, i) => ({ id: `o${i + 1}`, label })), needsAt: ago(minAgo - 1),
      createdAt: ago(minAgo), updatedAt: ago(minAgo - 1), by: `task:${id}`, reply: `${ask} I recommend ${options[0]}.`, replyAt: ago(minAgo - 1), reply_by: `task:${id}`,
      opener: { text: 'The squash vines are spreading.', at: ago(minAgo), from: 'node', by: `task:${id}` }, messages: [],
    } as OrgThread)
    const a = card('th-70d70d70', 'Straw or wood chips under the squash?', ['Straw', 'Wood chips'], 60)
    const b = card('th-70e70e70', 'Pick the squash now or after the frost?', ['Now', 'After the frost'], 50)
    await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, a, b] }, out: null }))
    const into = await call(`/tasks/${id}/threads/${a.id}`, 'PATCH', { merge_into: b.id }, SID)
    const back = await call(`/tasks/${id}/threads/${b.id}`, 'PATCH', { merge_into: a.id }, SID)
    for (const r of [into, back]) {
      expect(r.status, message(r)).toBe(409)
      expect(message(r)).toMatch(/two different decisions/)
    }
    const named = /thread_update (\{"id":"th-[0-9a-f]+","supersedes":\["th-[0-9a-f]+"\]\})/.exec(message(into))
    expect(named, message(into)).toBeTruthy()
    const args = JSON.parse(named![1]!) as { id: string; supersedes: string[] }
    const done = await call(`/tasks/${id}/threads/${args.id}`, 'PATCH', { supersedes: args.supersedes }, SID)
    expect(done.status, message(done)).toBe(200)
    const gone = (await readThreads(id)).threads.find((t) => t.id === args.supersedes[0])!
    expect(gone.closed || gone.state !== 'needs').toBeTruthy()
  })
})

describe('decision beside merge_into on the route', () => {
  /** A card of the node waiting on him with its own choices (it asked him before). */
  const needsCard = (id: string, cid: string, ask: string, options: string[], minAgo: number): OrgThread => ({
    id: cid, title: ask, titled: true, ask, state: 'needs', askId: `ask-${cid.slice(3)}`,
    options: options.map((label, i) => ({ id: `o${i + 1}`, label })), needsAt: ago(minAgo - 1),
    createdAt: ago(minAgo), updatedAt: ago(minAgo - 1), by: `task:${id}`, reply: `${ask} I recommend ${options[0]}.`, replyAt: ago(minAgo - 1), reply_by: `task:${id}`,
    opener: { text: 'The compost heap is full.', at: ago(minAgo), from: 'node', by: `task:${id}` }, messages: [],
  } as OrgThread)

  it('decision "new" with merge_into is refused: two decisions stay two cards, nothing merged', async () => {
    const SID = 'merge-deadlock-new-1'
    const id = await taskWithSession('Compost bins', SID)
    const a = needsCard(id, 'th-74a74a74', 'Turn the compost this week or next week?', ['This week', 'Next week'], 60)
    const b = needsCard(id, 'th-74b74b74', 'Wooden or plastic compost bins?', ['Wooden', 'Plastic'], 50)
    await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, a, b] }, out: null }))
    const r = await call(`/tasks/${id}/threads/${b.id}`, 'PATCH', { merge_into: a.id, decision: 'new' }, SID)
    expect(r.status, message(r)).toBe(400)
    expect(message(r)).toMatch(/two decisions are not merged, they stay two cards/)
    expect(message(r)).not.toMatch(/goes alone/)
    const open = (await readThreads(id)).threads.filter((t) => !t.closed && !t.movedTo)
    expect(open.map((t) => t.id).sort()).toEqual([a.id, b.id].sort())
    expect(open.every((t) => t.state === 'needs')).toBe(true)
  })

  it('decision "same" without merge_into keeps its meaning: a card asking its decision again with new choices', async () => {
    const SID = 'merge-deadlock-same-alone-1'
    const id = await taskWithSession('Mulch beds', SID)
    const a = needsCard(id, 'th-74c74c74', 'Which mulch for the rose bed?', ['Straw', 'Wood chips'], 60)
    await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, a] }, out: null }))
    const next = ['Pine bark', 'Leaf mould']
    // Saying nothing of the decision, new choices on a card that asked before are refused.
    const bare = await call(`/tasks/${id}/threads/${a.id}`, 'PATCH', { options: next }, SID)
    expect(bare.status, message(bare)).toBeGreaterThanOrEqual(400)
    const r = await call(`/tasks/${id}/threads/${a.id}`, 'PATCH', { options: next, decision: 'same' }, SID)
    expect(r.status, message(r)).toBe(200)
    expect(r.body.merged).toBeUndefined()
    const kept = (await readThreads(id)).threads.find((t) => t.id === a.id)!
    expect(kept.state).toBe('needs')
    expect(kept.options?.map((o) => o.label)).toEqual(next)
  })
})

describe('two decisions with the same generic choices (review 2)', () => {
  it('the apple trees and the hedge, both Monday or Tuesday: refused both ways, both decisions still shown', async () => {
    const SID = 'merge-deadlock-generic-1'
    const id = await taskWithSession('Orchard jobs', SID)
    const DAYS = ['Monday', 'Tuesday']
    const { askThread, card } = await pairOf(id, SID,
      { ask: 'Which day should the apple trees be pruned?', options: DAYS },
      { id: 'th-73a73a73', ask: 'Which day should the hedge be trimmed?', options: DAYS, minAgo: 90, opened: true })
    const askId = askThread.reportAsk!.id
    for (const [from, into] of [[askThread.id, card.id], [card.id, askThread.id]] as const) {
      const r = await call(`/tasks/${id}/threads/${from}`, 'PATCH', { merge_into: into }, SID)
      expect(r.status, message(r)).toBe(409)
      expect(message(r)).toMatch(/stay two cards/)
    }
    await derive(id)
    // Both decisions are his to make, each on its own card with its own buttons.
    expect(askItem(await getTask(id))).toMatchObject({ id: askId, threadId: askThread.id })
    const shown = await listed(id)
    expect(shown.filter((t) => t.state === 'needs' && !t.closed).map((t) => t.id).sort()).toEqual([askThread.id, card.id].sort())
    expect(shown.find((t) => t.id === askThread.id)).toMatchObject({ askId, heldAsk: { id: askId } })
    expect(shown.find((t) => t.id === card.id)).toMatchObject({ askId: card.askId, ask: 'Which day should the hedge be trimmed?' })
    expect(shown.find((t) => t.id === card.id)!.options?.map((o) => o.label)).toEqual(DAYS)
  })
})
