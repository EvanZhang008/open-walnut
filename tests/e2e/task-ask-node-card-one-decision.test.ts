/**
 * A task's question to him and a needs card its node opens for the same decision (2026-12-15, a
 * replay on the deployed build, six of six): the node's card got a decision id of its own (`ak-`)
 * beside the question's (`ask-`); the question left his request card and stood in the decision box
 * at the top of the chat, the same decision in two places; every merge of the two cards, plain or
 * stated, was refused naming no call; and his answer in the box ended the task's question while the
 * node's card kept asking. Held here through the real routes (only the Claude CLI faked):
 *
 *   1. The replay's shape (threads_reply_tag on, the node's thread_create into needs): the decision
 *      shows once, on the node's card (thread-report-ask.ts keepAskOnThread runs askNowOnThread for a
 *      card whatever door put it in needs): the report asks nothing of its own, the card carries the
 *      question's decision id (for certain: its question and choices are the report's word for word), his request card
 *      holds no place; his answer on the card leaves nothing asking. Only a card the task's own session
 *      put up takes the question: one another session (the lead's) put up leaves the report asking.
 *   2. The merges: a plain merge of his request card and the node's card names the stated merge
 *      (`decision: "same"`) both ways; the stated merge of his request card under the node's card
 *      goes, the other way names it (threads-model.ts mergeThreads, thread-merge-way.ts wayRefusal).
 *   3. The first direction, wherever a needs card certainly asks the task's question (its decision id,
 *      certain) beside the question itself (threads_reply_tag off, so nothing moves the question onto
 *      the card): his own answer, by every way he answers it, settles that card in the same write
 *      (one-decision-answered.ts answersStanding); a card whose id was given by likeness of words stays.
 *      His remark on another matter settles it as well (as the task's status reads any message of his)
 *      and the question keeps its place for the next ask; a session's send, a test run's, or his stale
 *      press settles nothing.
 *      The ways are listed from the source in tests/core/org/task-ask-answer-ways-guard.test.ts.
 *
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import { randomUUID } from 'node:crypto'
import type { AddressInfo } from 'node:net'
import { WebSocket } from 'ws'
import { choiceOptions, reportAskOptions } from '../helpers/choice-card.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-ask-node-card-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Task } from '../../src/core/types.js'

let base = ''
let leadId = ''
const LEAD_SID = 'bbbbbbbb-1111-4222-8333-44444444cd01'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const BEDS = ['South bed', 'East bed']

async function call(p: string, method: string, body: unknown, sid?: string): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`${base}/api/v1${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> }
}
const message = (r: { body: Record<string, any> }): string => r.body.error?.message ?? JSON.stringify(r.body)
async function derive(id: string): Promise<void> {
  await settleUserStatusSync()
  await syncUserStatuses(new Set([id]))
  await settleUserStatusSync()
}
async function setSwitches(experimental: Record<string, boolean>): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental }) })
  expect(put.status).toBe(200)
}

/** A task below the lead keeping Threads, with a session of its own (stopped: no turn runs). */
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
type Listed = OrgThread & { heldAsk?: { id: string } }
async function listed(id: string): Promise<Listed[]> {
  const res = await fetch(`${base}/api/v1/tasks/${id}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: Listed[] }).threads
}
const stored = async (id: string, cid: string): Promise<OrgThread> => (await readThreads(id)).threads.find((t) => t.id === cid)!
const waiting = async (id: string): Promise<string[]> => (await listed(id)).filter((t) => t.state === 'needs' && !t.closed && !t.movedTo).map((t) => t.id)

/** His request card, written first with his words, then the task's question, which the place rule puts on it. */
async function questionOnHisRequest(k: string, id: string, sid: string, crop: string): Promise<{ request: string; askId: string; ask: string }> {
  const request = `th-9${k}9${k}9${k}9${k}`
  const mine = {
    id: request, title: `Plant out the ${crop}`, titled: true, state: 'working', createdAt: ago(120), updatedAt: ago(119), by: 'human',
    messages: [{ id: `tm-9${k}9${k}9${k}9${k}`, at: ago(120), text: `Please plant out the ${crop} this week.`, via: 'chat', answer: { text: 'Working out which bed suits them.', at: ago(119) } }],
  } as OrgThread
  await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, mine] }, out: null }))
  const ask = `Which bed do the ${crop} of row ${k} go in: the south bed or the east bed?`
  const set = await call(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask, ask_more: 'The south bed gets the most sun.', ask_kind: 'single', ask_options: reportAskOptions(...BEDS), user_kind: 'user_own', user_kind_why: 'It is his own garden' }, sid)
  expect(set.status, message(set)).toBe(200)
  await derive(id)
  await vi.waitFor(async () => expect((await stored(id, request)).reportAsk).toBeTruthy(), { timeout: 5000 })
  const askId = (await stored(id, request)).reportAsk!.id
  // Before the node's card: the question shows once, on his request card, and the task's ask names it.
  // The place is written by the derive's own background step (user-status-sync.ts keepAskOnThread, not
  // awaited): the status names it only at the derive after. Wait for that fact, deriving again.
  await vi.waitFor(async () => {
    await derive(id)
    expect(askItem(await getTask(id))).toMatchObject({ id: askId, threadId: request })
    expect(await waiting(id)).toEqual([request])
  }, { timeout: 8000 })
  return { request, askId, ask }
}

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

let markWas: string | undefined
beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  // A test run is marked as on the user's own install (a throwaway server ignores the header); read at boot.
  markWas = process.env.WALNUT_TEST_RUN_MARK
  process.env.WALNUT_TEST_RUN_MARK = '1'
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  await updateTaskRaw(leadId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  await createSessionRecord(LEAD_SID, leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'idle' } as never)
  await setSwitches({ ask_threads: true, threads_pop_up: true, threads_reply_tag: true, threads_one_card: true, threads_one_matter: true })
  await vi.waitFor(() => expect(askThreadsNow() && replyTagNow()).toBe(true), { timeout: 5000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  if (markWas === undefined) delete process.env.WALNUT_TEST_RUN_MARK; else process.env.WALNUT_TEST_RUN_MARK = markWas
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** The node's own needs card for the task's question, through thread_create's route (POST threads/open). */
async function nodeCard(id: string, sid: string, k: string, crop: string, ask: string): Promise<string> {
  const open = await call(`/tasks/${id}/threads/open`, 'POST', {
    title: `${crop} bed`, text: `The ${crop} of row ${k} are ready to go out.`, from: 'node', state: 'needs',
    reply: `${ask} I recommend the south bed.`, options: choiceOptions(...BEDS), user_kind: 'user_own', user_kind_why: 'It is his own garden',
  }, sid)
  expect(open.status, message(open)).toBe(201)
  await derive(id)
  // The derive the thread's write started may still be on its way: once it is, nothing more moves.
  await settleUserStatusSync()
  await derive(id)
  return open.body.thread.id as string
}

/**
 * The node's card took the question: the take runs after the derive that read the card (fire and
 * forget, user-status-sync.ts keepAskOnThread), and writes the report first, then the card's decision
 * id, then the place on his request card. Every one of those facts is waited for.
 */
async function cardTook(id: string, card: string, request: string, askId: string): Promise<void> {
  await vi.waitFor(async () => {
    const task = await getTask(id)
    expect(task.status_report?.ask, JSON.stringify(task.status_report)).toBeFalsy()
    expect(await stored(id, card)).toMatchObject({ state: 'needs', askId })
    expect((await stored(id, request)).reportAsk).toBeUndefined()
  }, { timeout: 8000 })
}

describe('the replay\'s shape: the node opens a needs card for the task\'s question', () => {
  it('the decision shows once, on the node\'s card, under the question\'s decision id', async () => {
    const sid = 'askanswer-once-1'
    const id = await taskWithSession('Squash beds 1', sid)
    const { request, askId, ask } = await questionOnHisRequest('1', id, sid, 'squash')
    const card = await nodeCard(id, sid, '1', 'squash', ask)
    await cardTook(id, card, request, askId)
    await vi.waitFor(async () => {
      // The report asks nothing of its own any more: no ask in the box at the top of the chat.
      const task = await getTask(id)
      expect(askItem(task), JSON.stringify(task.user_status)).toBeUndefined()
      expect(task.status_report?.ask).toBeFalsy()
      expect(task.user_status?.state).toBe('needs')
    }, { timeout: 5000 })
    // One card waits on him: the node's, carrying the question's id for certain (its question and
    // choices are the report's word for word: card-decision.ts needsThreadOf, ask-alike.ts sameDecisionExactly).
    expect(await waiting(id)).toEqual([card])
    expect(await stored(id, card)).toMatchObject({ state: 'needs', askId })
    expect((await stored(id, card)).askIdByWords).toBeUndefined()
    expect((await stored(id, request)).reportAsk).toBeUndefined()
  })

  it("his answer on the node's card leaves nothing asking", async () => {
    const sid = 'askanswer-once-2'
    const id = await taskWithSession('Squash beds 2', sid)
    const { request, askId, ask } = await questionOnHisRequest('2', id, sid, 'marrows')
    const card = await nodeCard(id, sid, '2', 'marrows', ask)
    await cardTook(id, card, request, askId)
    // His press on the card, through the reply route of the lead's Threads (the card shows there: threads_pop_up).
    const r = await call(`/tasks/${leadId}/threads`, 'POST', { text: 'South bed', thread: card, ask_id: (await stored(id, card)).askId })
    expect(r.status, message(r)).toBeLessThan(300)
    await derive(id)
    expect(await waiting(id)).toEqual([])
    expect((await stored(id, card)).state).toBe('working')
    expect((await stored(id, request)).reportAsk).toBeUndefined()
    expect(askItem(await getTask(id))).toBeUndefined()
  })

  it('a merge of his request card and the node\'s card names the stated merge both ways, which goes', async () => {
    const sid = 'askanswer-merge-3'
    const id = await taskWithSession('Squash beds 3', sid)
    const { request, askId, ask } = await questionOnHisRequest('3', id, sid, 'pumpkins')
    const card = await nodeCard(id, sid, '3', 'pumpkins', ask)
    // The take runs after the derive that read the card (fire and forget): wait for it, as the first case does,
    // or his request card still holds the question and the two read as two decisions (2026-12-15, a run under load).
    await cardTook(id, card, request, askId)
    const stated = `thread_update {"id":"${request}","merge_into":"${card}","decision":"same","left_open":"..."}`
    for (const [from, into] of [[card, request], [request, card]]) {
      const plain = await call(`/tasks/${id}/threads/${from}`, 'PATCH', { merge_into: into, left_open: 'none' }, sid)
      expect(plain.status, message(plain)).toBe(409)
      expect(message(plain)).toContain(stated)
    }
    // Said the other way round: the node's card stays, and the refusal names the way that goes.
    const wrong = await call(`/tasks/${id}/threads/${card}`, 'PATCH', { merge_into: request, left_open: 'none', decision: 'same' }, sid)
    expect(wrong.status, message(wrong)).toBe(409)
    expect(message(wrong)).toContain(stated)
    const ok = await call(`/tasks/${id}/threads/${request}`, 'PATCH', { merge_into: card, left_open: 'none', decision: 'same' }, sid)
    expect(ok.status, message(ok)).toBe(200)
    expect(ok.body.merged).toBe(request)
    // One card: the node's, still waiting on him with its buttons, his words under it.
    const kept = await stored(id, card)
    expect(kept.state).toBe('needs')
    expect(kept.options?.map((o) => o.label)).toEqual(BEDS)
    expect(kept.messages.some((m) => m.text === 'Please plant out the pumpkins this week.')).toBe(true)
    expect(await waiting(id)).toEqual([card])
  })

  it('with threads_join_later on (as production runs), the plain merge under the node\'s card is kept, and Walnut makes it once he decides', async () => {
    // The replay's switch set (2026-12-15): the refusal says Walnut makes the join itself, when, and that nothing is lost.
    // Held true here: the join is made by a write after his answer (thread-join-due.ts joinsDue).
    await setSwitches({ threads_join_later: true })
    try {
      const sid = 'askanswer-joinlater-14'
      const id = await taskWithSession('Squash beds 14', sid)
      const { request, askId, ask } = await questionOnHisRequest('14', id, sid, 'courgettes')
      const card = await nodeCard(id, sid, '14', 'courgettes', ask)
      await cardTook(id, card, request, askId)
      const plain = await call(`/tasks/${id}/threads/${request}`, 'PATCH', { merge_into: card, left_open: 'none' }, sid)
      expect(plain.status, message(plain)).toBe(409)
      expect(message(plain)).toContain(`Walnut has kept this join and makes it by itself, with nothing more from you: after he answers on ${card}`)
      expect(message(plain)).toContain('Do not ask the join again')
      expect((await stored(id, request)).joinAfter?.into).toBe(card)
      // The other way is no join of his words: it names the stated merge, as with the switch off.
      const other = await call(`/tasks/${id}/threads/${card}`, 'PATCH', { merge_into: request, left_open: 'none' }, sid)
      expect(other.status, message(other)).toBe(409)
      expect(message(other)).toContain(`thread_update {"id":"${request}","merge_into":"${card}","decision":"same","left_open":"..."}`)
      // His answer on the node's card: the decision is made. The join waits until the card shows him
      // again (thread-join-due.ts joinsDue: never into a card his view would not show), so the node's
      // answer on it is the write that makes it.
      const r = await call(`/tasks/${leadId}/threads`, 'POST', { text: 'South bed', thread: card, ask_id: (await stored(id, card)).askId })
      expect(r.status, message(r)).toBeLessThan(300)
      console.log(`join later, after his answer: ${JSON.stringify({ card: (await stored(id, card)).state, mark: (await stored(id, request)).joinAfter?.into ?? null, merged: (await stored(id, request)).mergedInto?.id ?? null })}`)
      // The node reads his reply (thread_get), then answers on the card.
      const read = await fetch(`${base}/api/v1/tasks/${id}/threads/${card}`, { headers: { 'x-walnut-caller-sid': sid } })
      expect(read.status).toBe(200)
      const answered = await call(`/tasks/${id}/threads/${card}`, 'PATCH', { state: 'answered', reply: 'The courgettes go in the south bed this week.' }, sid)
      expect(answered.status, message(answered)).toBe(200)
      await vi.waitFor(async () => {
        const req = await stored(id, request)
        expect(req?.mergedInto?.id, JSON.stringify(req)).toBe(card)
      }, { timeout: 5000 })
      expect((await stored(id, card)).messages.some((m) => m.text === 'Please plant out the courgettes this week.')).toBe(true)
    } finally {
      await setSwitches({ threads_join_later: false })
    }
  })

  it("a needs card another session put up for the question leaves the report asking it", async () => {
    // Review 2026-12-15: the report asks nothing once a card takes the question, so a card the lead's
    // session then took out of needs without his answer would leave the decision nowhere: the task's
    // own session, the only one whose next status answer asks it again, never saw it go.
    const sid = 'askanswer-lead-card'
    const id = await taskWithSession('Squash beds 14', sid)
    const { askId, ask } = await questionOnHisRequest('14', id, sid, 'courgettes')
    const card = await nodeCard(id, LEAD_SID, '14', 'courgettes', ask)
    expect((await stored(id, card)).reply_by).toBe(`task:${leadId}`)
    const task = await getTask(id)
    expect(task.status_report?.ask).toBe(ask)
    expect(askItem(task)).toMatchObject({ id: askId })
  })
})

/**
 * A needs card of the node asking under the task's own decision id (`byWords`: given by likeness of
 * words), opened as thread_create opens one: no `ask` of its own, its summary in the node's words.
 */
const needsCard = (id: string, cid: string, askId: string, byWords = false): OrgThread => ({
  id: cid, title: 'Bean bed', titled: true, state: 'needs', askId, ...(byWords ? { askIdByWords: askId } : {}),
  options: BEDS.map((label, i) => ({ id: `o${i + 1}`, label })), needsAt: ago(59), createdAt: ago(60), updatedAt: ago(59), by: `task:${id}`,
  // In the node's own words, as the replay's card was: his box answer quoting the task's question is not filed onto it (card-answer-thread.ts).
  reply: 'Both beds are dug; the south one gets more sun, so I recommend it.', replyAt: ago(59), reply_by: `task:${id}`,
  opener: { text: 'The beds are dug.', at: ago(60), from: 'node', by: `task:${id}` }, messages: [],
} as OrgThread)

/** Every way he answers the task's question, each through its real route. */
const WAYS = {
  'the box at the top of the chat (session:send, no thread)': async (sid: string, _request: string, ask: string) => {
    const r = await rpc('session:send', { sessionId: sid, message: `Answer to "${ask}": South bed`, userUuid: randomUUID() })
    expect(r.ok, r.error).toBe(true)
  },
  'his chat words (session:send)': async (sid: string) => {
    const r = await rpc('session:send', { sessionId: sid, message: 'Put them in the south bed, please.', userUuid: randomUUID() })
    expect(r.ok, r.error).toBe(true)
  },
  "the phone's route (POST /api/v1/sessions/:id/messages)": async (sid: string) => {
    const res = await fetch(`${base}/api/v1/sessions/${sid}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: 'South bed' }) })
    expect(res.status, await res.clone().text()).toBeLessThan(300)
  },
  'the held option on his request card (session:send with its thread)': async (sid: string, request: string, ask: string) => {
    const r = await rpc('session:send', { sessionId: sid, message: `Answer to "${ask}": South bed`, threadId: request, userUuid: randomUUID() })
    expect(r.ok, r.error).toBe(true)
  },
  'his reply on his request card (the reply route)': async (_sid: string, request: string, _ask: string, _id: string, askId: string) => {
    const r = await call(`/tasks/${leadId}/threads`, 'POST', { text: 'South bed', thread: request, ask_id: askId })
    expect(r.status, message(r)).toBeLessThan(300)
  },
} as const

describe('a needs card that certainly asks the task\'s question, beside the question', () => {
  beforeAll(async () => {
    // Off, nothing moves the task's question onto the card: the two stand side by side.
    await setSwitches({ threads_reply_tag: false })
    await vi.waitFor(() => expect(replyTagNow()).toBe(false), { timeout: 5000 })
  })

  for (const [n, [way, answer]] of Object.entries(WAYS).entries()) {
    it(`his answer by ${way} settles the card in the same write`, async () => {
      const k = `${n + 4}`
      const sid = `askanswer-way-${k}`
      const id = await taskWithSession(`Bean beds ${k}`, sid)
      const { request, askId, ask } = await questionOnHisRequest(k, id, sid, 'beans')
      const card = `th-8${k}8${k}8${k}8${k}`
      await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, needsCard(id, card, askId)] }, out: null }))
      expect((await waiting(id)).sort()).toEqual([request, card].sort())
      await answer(sid, request, ask, id, askId)
      await vi.waitFor(async () => {
        const settled = await stored(id, card)
        expect(settled.state).toBe('working')
        expect(settled.options).toBeUndefined()
      }, { timeout: 5000 })
      // Settled by his answer to the question, filed elsewhere: nothing of his was filed on the card itself.
      const filed = (await readThreads(id)).threads.filter((t) => t.messages.some((m) => m.at > ago(5))).map((t) => t.id)
      console.log(`way ${k}: his answer filed on ${JSON.stringify(filed)}; the card ${card}, his request ${request}`)
      expect((await stored(id, card)).messages).toEqual([])
    })
  }

  it('a card whose decision id was given by likeness of words stays asking', async () => {
    const sid = 'askanswer-words-9'
    const id = await taskWithSession('Bean beds 9', sid)
    const { request, askId, ask } = await questionOnHisRequest('9', id, sid, 'peas')
    const card = 'th-89898989'
    await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, needsCard(id, card, askId, true)] }, out: null }))
    await WAYS['his chat words (session:send)'](sid, request, ask)
    await vi.waitFor(async () => expect((await readThreads(id)).threads.some((t) => t.messages.some((m) => m.text.startsWith('Put them')))).toBe(true), { timeout: 5000 })
    console.log(`words: filed on ${JSON.stringify((await readThreads(id)).threads.filter((t) => t.messages.some((m) => m.text.startsWith('Put them'))).map((t) => t.id))}`)
    expect((await stored(id, card)).messages).toEqual([])
    expect(await stored(id, card)).toMatchObject({ state: 'needs', askId })
    expect((await stored(id, card)).options?.map((o) => o.label)).toEqual(BEDS)
  })

  it('his remark on another matter settles the card too, and the question keeps its place for the next ask', async () => {
    // As the task's status reads it (user-status.ts askStands): any message of his after the ask is
    // his turn, and the session's next status answer asks again what still waits. That ask comes back
    // where its place is, his request card, so the decision shows once.
    const sid = 'askanswer-remark-10'
    const id = await taskWithSession('Bean beds 10', sid)
    const { request, askId } = await questionOnHisRequest('10', id, sid, 'chard')
    const card = 'th-8a8a8a8a'
    await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, needsCard(id, card, askId)] }, out: null }))
    const r = await rpc('session:send', { sessionId: sid, message: 'Also order two more bags of compost, please.', userUuid: randomUUID() })
    expect(r.ok, r.error).toBe(true)
    await vi.waitFor(async () => expect((await stored(id, card)).state).toBe('working'), { timeout: 5000 })
    expect((await stored(id, request)).reportAsk?.id).toBe(askId)
  })

  it('a send that is no person\'s, or a test run\'s, settles nothing', async () => {
    const sends = {
      "a session's send": { 'x-walnut-caller-sid': LEAD_SID },
      'a test run': { 'x-walnut-test-run': 'askanswer-probe' },
    }
    for (const [n, [what, headers]] of Object.entries(sends).entries()) {
      const sid = `askanswer-notperson-${n}`
      const id = await taskWithSession(`Bean beds 1${n + 1}`, sid)
      const { askId } = await questionOnHisRequest(`1${n + 1}`, id, sid, 'kale')
      const card = `th-8b${n}8b${n}8b`
      await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, needsCard(id, card, askId)] }, out: null }))
      const res = await fetch(`${base}/api/v1/sessions/${sid}/messages`, { method: 'POST', headers: { 'content-type': 'application/json', ...headers }, body: JSON.stringify({ text: 'South bed' }) })
      expect(res.status, `${what}: ${await res.clone().text()}`).toBeLessThan(300)
      await new Promise((r) => setTimeout(r, 300))
      expect(await stored(id, card), what).toMatchObject({ state: 'needs', askId })
      expect((await stored(id, card)).options?.map((o) => o.label), what).toEqual(BEDS)
    }
  })

  it('his press with the id of an older question on his request card stays stale and settles nothing', async () => {
    const sid = 'askanswer-stale-13'
    const id = await taskWithSession('Bean beds 13', sid)
    const { request, askId } = await questionOnHisRequest('13', id, sid, 'leeks')
    const card = 'th-8c8c8c8c'
    await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, needsCard(id, card, askId)] }, out: null }))
    const r = await call(`/tasks/${leadId}/threads`, 'POST', { text: 'South bed', thread: request, ask_id: 'ask-older13' })
    expect(r.status, message(r)).toBeLessThan(300)
    expect((await stored(id, request)).messages.at(-1)?.answers).toEqual({ ask_id: 'ask-older13', stale: true })
    expect(await stored(id, card)).toMatchObject({ state: 'needs', askId })
  })
})
