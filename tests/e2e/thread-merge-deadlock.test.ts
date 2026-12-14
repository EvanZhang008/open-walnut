/**
 * Two threads on one node that each refused to merge into the other (2026-12-14): the thread Walnut
 * opened for the task's own question (ask_threads) and a card in needs with options, both about one
 * decision. Merging the first into the second was refused because it "carries the task's own
 * question", the second into the first because it "carries a needs", and each refusal named the
 * other way. Held here, on a real server with only the Claude CLI faked (src/core/org/thread-merge-way.ts):
 *
 *   1. one decision on both: the merge into the older card goes through, carrying the task's own
 *      question (its link moves to the card that stays), which the card's needs was in other words;
 *      the task's Needs you names that card, the only one in needs, under the task's decision id;
 *      his press on it answers that ask, the task withdrawing it releases the card, a reworded report
 *      keeps its id there; the other direction is refused naming that merge, which goes through;
 *      a reworded ask with the same choices and two cards opened at one time merge one way too;
 *   2. two different decisions: refused both ways, each refusal saying they are two decisions and
 *      naming only calls that go through; supersedes between two needs cards goes through.
 *
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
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
    it(`one direction goes through and carries both; the refused one names it (${opened ? 'the node\'s card' : 'his request'})`, async () => {
      const id = await taskWithSession(`Tomato beds ${n}`, SID)
      // The card in needs is older than the thread Walnut opened for the task's question.
      const { askThread, card } = await pairOf(id, SID,
        // One task of a team asking one decision is all one decision; each case asks its own crop.
        { ask: `Which bed do the ${crop} go in: the south bed or the east bed?`, options: ['South bed', 'East bed'] },
        { id: `th-70a70a7${n}`, ask: `Which bed do the ${crop} go in, the south bed or the east bed?`, options: ['South bed', 'East bed'], minAgo: 90, opened })
      expect(askThread.reportAsk).toBeTruthy()
      const askId = askThread.reportAsk!.id

      // The older card into the newer: refused, naming the merge that goes through.
      const wrong = await call(`/tasks/${id}/threads/${card.id}`, 'PATCH', { merge_into: askThread.id }, SID)
      expect(wrong.status, message(wrong)).toBe(409)
      expect(message(wrong)).toContain(`thread_update {"id":"${askThread.id}","merge_into":"${card.id}"}`)

      const merged = await call(`/tasks/${id}/threads/${askThread.id}`, 'PATCH', { merge_into: card.id }, SID)
      expect(merged.status, message(merged)).toBe(200)
      const kept = (await readThreads(id)).threads.find((t) => t.id === card.id)!
      // One decision: the card holds it as the task's own question (read as needs while the task asks
      // it, under the task's decision id), never as a second needs with an id of its own.
      expect(kept.state).not.toBe('needs')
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

/** The task's question and an older card in needs about one decision, merged the one way that goes. */
async function mergedPair(title: string, sid: string, ask: { ask: string; options: string[] }, card: { id: string; ask: string; options: string[]; minAgo: number }): Promise<{ id: string; card: OrgThread; askId: string }> {
  const id = await taskWithSession(title, sid)
  const pair = await pairOf(id, sid, ask, card)
  const askId = pair.askThread.reportAsk!.id
  const merged = await call(`/tasks/${id}/threads/${pair.askThread.id}`, 'PATCH', { merge_into: pair.card.id }, sid)
  expect(merged.status, message(merged)).toBe(200)
  await derive(id)
  return { id, card: pair.card, askId }
}

const BEDS = ['South bed', 'East bed']

describe('after the merge the decision is one, end to end', () => {
  it('his press on the card\'s option, through the real route, answers the task\'s ask on that card, once', async () => {
    const SID = 'merge-deadlock-press-1'
    const { id, card, askId } = await mergedPair('Leek beds', SID,
      { ask: 'Which bed do the leeks go in: the south bed or the east bed?', options: BEDS },
      { id: 'th-71a71a71', ask: 'Which bed do the leeks go in, the south bed or the east bed?', options: BEDS, minAgo: 90 })
    const held = await shownOnce(id, card.id, askId)
    expect(held.options?.map((o) => o.label)).toEqual(BEDS)
    // The held card answers through the task's ask item: his words to its session, filed under that card
    // (web ThreadAskCard -> thread-follow-up-send.ts, POST /api/v1/sessions/:id/messages with threadId).
    const words = `Answer to "${held.heldAsk!.ask}": South bed`
    const res = await fetch(`${base}/api/v1/sessions/${SID}/messages`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ text: words, threadId: card.id }) })
    expect(res.status, await res.clone().text()).toBeLessThan(300)
    // The task hears it once, and it is filed once, on that card.
    await vi.waitFor(async () => expect((await readThreads(id)).threads.find((t) => t.id === card.id)!.messages.filter((m) => m.text === words)).toHaveLength(1), { timeout: 5000 })
    expect((await getQueue(SID)).filter((m) => m.message.includes('South bed'))).toHaveLength(1)
    expect((await readThreads(id)).threads.filter((t) => t.messages.some((m) => m.text === words)).map((t) => t.id)).toEqual([card.id])
    await derive(id)
    // Nothing waits on him any more: not the card, not a second card for the task's ask.
    const after = await listed(id)
    expect(after.filter((t) => t.state === 'needs' && !t.closed)).toEqual([])
    expect(after.find((t) => t.id === card.id)?.heldAsk).toBeUndefined()
    expect(askItem(await getTask(id))?.threadId).toBeUndefined()
  })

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
    expect(after.find((t) => t.id === card.id)?.heldAsk).toBeUndefined()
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

describe('the same decision, other words or one time', () => {
  it('a reworded ask with the same choices merges', async () => {
    const SID = 'merge-deadlock-reworded-1'
    const id = await taskWithSession('Pea beds', SID)
    const { askThread, card } = await pairOf(id, SID,
      { ask: 'Which bed do the peas go in: the south bed or the east bed?', options: BEDS },
      { id: 'th-72a72a72', ask: 'Where should the peas be planted, south or east?', options: BEDS, minAgo: 90 })
    const askId = askThread.reportAsk!.id
    const merged = await call(`/tasks/${id}/threads/${askThread.id}`, 'PATCH', { merge_into: card.id }, SID)
    expect(merged.status, message(merged)).toBe(200)
    await derive(id)
    await shownOnce(id, card.id, askId)
  })

  it('two needs cards of one decision opened at one time merge one way, and the refusal names it', async () => {
    const SID = 'merge-deadlock-tie-1'
    const id = await taskWithSession('Radish rows', SID)
    const born = ago(60)
    const card = (cid: string, ask: string): OrgThread => ({
      id: cid, title: ask, titled: true, ask, state: 'needs', askId: `ask-${cid.slice(3)}`,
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
  it('the task\'s own question and a needs card: refused both ways as two decisions, naming no merge', async () => {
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
      expect(message(r)).not.toMatch(/merge_into/)
      // supersedes cannot take the task's own question off (only its report does): it is not named.
      expect(message(r)).not.toMatch(/supersedes/)
      expect(message(r)).toMatch(/task_report_set/)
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
