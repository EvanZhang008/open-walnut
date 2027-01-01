/**
 * A decision whose card leaves needs without his answer is asked again (2026-12-15, review of the
 * change that lets a needs card of the task's own session take the task's question,
 * thread-report-ask.ts keepAskOnThread). Once the card took it, the task's report asks nothing; if
 * the card then stops asking while the session is idle (an agent sets it pending or working,
 * Walnut moves it with its work), nothing asked the decision any more: it was on no
 * card, in no box. The rule held here, through the real routes (only the Claude CLI faked): while a
 * decision the task asked has no answer of his, it is asked in exactly one place he sees; when the
 * card that took it stops asking without his answer, the task's report asks it again at the next
 * status derive (ask-taken.ts askAgainIfCardLeft), and its place goes back on his request
 * card. His own answer, his own close or snooze, the task's own close with a reason, and a merge or move that carries the decision never
 * bring it back; and a card still waiting keeps it alone, one an agent snoozed too (only his own Snooze puts it aside).
 *
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { choiceOptions, reportAskOptions } from '../helpers/choice-card.js'
import { createMockConstants } from '../helpers/mock-constants.js'
import { LIVE_THREADS_FLAGS } from '../helpers/live-threads-flags.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-ask-card-leaves-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { syncUserStatuses, settleUserStatusSync, _dropNodeThreadsForTesting } from '../../src/core/user-status-sync.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { requestResponseNow } from '../../src/core/org/request-response-switch.js'
import { snoozedNow } from '../../src/core/org/thread-view.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Task } from '../../src/core/types.js'
import { takenAsksOf } from '../../src/core/org/ask-taken-report.js'
import { threadsOnNow } from '../../src/core/org/keeps-threads.js'

let base = ''
let leadId = ''
const LEAD_SID = 'bbbbbbbb-1111-4222-8333-44444444ce01'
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
/** Derives until nothing moves: the writes a derive starts run in the background. */
async function deriveSettled(id: string): Promise<void> {
  for (let i = 0; i < 4; i++) { await derive(id); await new Promise((r) => setTimeout(r, 150)) }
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
const stored = async (id: string, cid: string): Promise<OrgThread | undefined> => (await readThreads(id)).threads.find((t) => t.id === cid)
/** The cards that wait on him in his sight: in needs, open, here, and not put aside. */
const waiting = async (id: string): Promise<string[]> => (await listed(id)).filter((t) => t.state === 'needs' && !t.closed && !t.movedTo && !(t.snoozed && Date.parse(t.snoozed.until) > Date.now())).map((t) => t.id)

/** His request card, then the task's question, which the place rule puts on it. */
async function questionOnHisRequest(k: string, id: string, sid: string, crop: string): Promise<{ request: string; askId: string; ask: string }> {
  const request = `th-7${k}7${k}7${k}7${k}`.slice(0, 11)
  const mine = {
    id: request, title: `Plant out the ${crop}`, titled: true, state: 'working', createdAt: ago(120), updatedAt: ago(119), by: 'human',
    messages: [{ id: `tm-7${k}7${k}7${k}7${k}`.slice(0, 11), at: ago(120), text: `Please plant out the ${crop} this week.`, via: 'chat', answer: { text: 'Working out which bed suits them.', at: ago(119) } }],
  } as OrgThread
  await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, mine] }, out: null }))
  const ask = `Which bed do the ${crop} of row ${k} go in: the south bed or the east bed?`
  const set = await call(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask, ask_more: 'The south bed gets the most sun.', ask_kind: 'single', ask_options: reportAskOptions(...BEDS), user_kind: 'user_own', user_kind_why: 'It is his own garden' }, sid)
  expect(set.status, message(set)).toBe(200)
  await derive(id)
  await vi.waitFor(async () => expect((await stored(id, request))?.reportAsk).toBeTruthy(), { timeout: 5000 })
  const askId = (await stored(id, request))!.reportAsk!.id
  // The place is written by the derive's own background step (user-status-sync.ts keepAskOnThread,
  // not awaited): the status names it only at the derive after. Wait for that fact, deriving again.
  await vi.waitFor(async () => {
    await derive(id)
    expect(askItem(await getTask(id))).toMatchObject({ id: askId, threadId: request })
  }, { timeout: 8000 })
  return { request, askId, ask }
}

/** The task's own needs card for its question (thread_create into needs): it takes the question. */
async function cardTakesIt(id: string, sid: string, k: string, crop: string, ask: string, askId: string): Promise<string> {
  const open = await call(`/tasks/${id}/threads/open`, 'POST', {
    title: `${crop} bed`, text: `The ${crop} of row ${k} are ready to go out.`, from: 'node', state: 'needs',
    reply: `${ask} I recommend the south bed.`, options: choiceOptions(...BEDS), user_kind: 'user_own', user_kind_why: 'It is his own garden',
  }, sid)
  expect(open.status, message(open)).toBe(201)
  const card = open.body.thread.id as string
  await deriveSettled(id)
  // The card took the question: the report asks nothing of its own, the card alone waits on him. The
  // take runs after the derive (not awaited) and writes the report first, then the card's decision
  // id and the place: every one of those facts is waited for.
  await vi.waitFor(async () => {
    const task = await getTask(id)
    expect(task.status_report?.ask, JSON.stringify(task.status_report)).toBeFalsy()
    expect(askItem(task)).toBeUndefined()
    expect(await waiting(id)).toEqual([card])
    expect((await stored(id, card))).toMatchObject({ state: 'needs', askId })
  }, { timeout: 8000 })
  return card
}

/** Asked again: the task's report asks the decision under its id, and it waits on him once, on his request card. */
async function expectAskedAgain(id: string, request: string, askId: string, ask: string, what: string): Promise<void> {
  await deriveSettled(id)
  await vi.waitFor(async () => {
    const task = await getTask(id)
    expect(task.status_report?.ask, `${what}: ${JSON.stringify(task.status_report)}`).toBe(ask)
    expect(task.status_report?.ask_id, what).toBe(askId)
    expect(task.status_report?.ask_more, what).toBe('The south bed gets the most sun.')
    expect(askItem(task), `${what}: ${JSON.stringify(task.user_status)}`).toMatchObject({ id: askId, threadId: request })
    expect(await waiting(id), what).toEqual([request])
  }, { timeout: 8000 })
}

/** An agent's press ended nothing: the card still asks the decision, the one place it waits on him, and the task's report asks nothing. */
async function expectStillAsks(id: string, card: string, askId: string, what: string): Promise<void> {
  await expectNotAskedAgain(id, what)
  expect(await waiting(id), what).toEqual([card])
  expect(await stored(id, card), what).toMatchObject({ state: 'needs', askId })
}

/** Still asked nowhere of the task's own: the report asks nothing, nothing of the task waits on him for it. */
async function expectNotAskedAgain(id: string, what: string): Promise<void> {
  await deriveSettled(id)
  const task = await getTask(id)
  expect(task.status_report?.ask, `${what}: ${JSON.stringify(task.status_report)}`).toBeFalsy()
  expect(askItem(task), what).toBeUndefined()
}

let markWas: string | undefined
let robotWas: string | undefined
beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  markWas = process.env.WALNUT_TEST_RUN_MARK
  process.env.WALNUT_TEST_RUN_MARK = '1'
  // The user's own install: a browser under automation is never he (read when the server starts).
  robotWas = process.env.WALNUT_AUTOMATED_CLIENT_AGENT
  process.env.WALNUT_AUTOMATED_CLIENT_AGENT = '1'
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  await updateTaskRaw(leadId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  await createSessionRecord(LEAD_SID, leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'idle' } as never)
  await setSwitches({ ask_threads: true, threads_pop_up: true, threads_reply_tag: true, threads_one_card: true, threads_one_matter: true, threads_requests: true })
  await vi.waitFor(() => expect(askThreadsNow() && threadsOnNow()).toBe(true), { timeout: 5000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  if (markWas === undefined) delete process.env.WALNUT_TEST_RUN_MARK; else process.env.WALNUT_TEST_RUN_MARK = markWas
  if (robotWas === undefined) delete process.env.WALNUT_AUTOMATED_CLIENT_AGENT; else process.env.WALNUT_AUTOMATED_CLIENT_AGENT = robotWas
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

/** Each exit of the card out of needs by an agent, the session idle: each must ask the decision again. */
const AGENT_EXITS: Record<string, (id: string, card: string, sid: string) => Promise<{ status: number; body: Record<string, any> }>> = {
  "an agent's thread_update to pending": (id, card, sid) => call(`/tasks/${id}/threads/${card}`, 'PATCH', { state: 'pending', reply: 'Waiting for the frost to pass first.' }, sid),
  "an agent's thread_update to working": (id, card, sid) => call(`/tasks/${id}/threads/${card}`, 'PATCH', { state: 'working', reply: 'Checking the soil in both beds again.' }, sid),
  "an agent's close as finished (acked)": (id, card, sid) => call(`/tasks/${id}/threads/${card}`, 'PATCH', { close: 'acked', close_why: 'The beds were sorted in another card.' }, sid),
}

describe('the card that took the question leaves needs without his answer', () => {
  for (const [n, [exit, run]] of Object.entries(AGENT_EXITS).entries()) {
    it(`${exit}: the decision is asked again, once`, async () => {
      const k = `${n + 1}`
      const sid = `askback-exit-${k}`
      const id = await taskWithSession(`Leek beds ${k}`, sid)
      const { request, askId, ask } = await questionOnHisRequest(k, id, sid, 'leeks')
      const card = await cardTakesIt(id, sid, k, 'leeks', ask, askId)
      const r = await run(id, card, sid)
      console.log(`${exit}: ${r.status} ${r.status >= 300 ? message(r) : ''}`)
      if (r.status >= 300) {
        // Refused: the card still waits on him, so the decision is still asked, there alone.
        expect(await waiting(id), exit).toEqual([card])
        return
      }
      await expectAskedAgain(id, request, askId, ask, exit)
      // A second derive writes nothing more: no loop between the card and the report.
      const before = (await getTask(id)).status_report
      await deriveSettled(id)
      expect((await getTask(id)).status_report, exit).toEqual(before)
    })
  }

  it("the task's own close as no longer valid, with a reason: that ends the question, and it is not asked again", async () => {
    const sid = 'askback-exit-4'
    const id = await taskWithSession('Leek beds 4', sid)
    const { ask, askId } = await questionOnHisRequest('4', id, sid, 'leeks')
    const card = await cardTakesIt(id, sid, '4', 'leeks', ask, askId)
    const r = await call(`/tasks/${id}/threads/${card}`, 'PATCH', { close: 'dropped', close_why: 'The seedlings need another week inside.' }, sid)
    expect(r.status, message(r)).toBe(200)
    await expectNotAskedAgain(id, 'closed with a reason')
    expect(await waiting(id)).toEqual([])
    expect((await stored(id, card))?.closed).toMatchObject({ how: 'dropped', why: 'The seedlings need another week inside.' })
  })

  it("Walnut moves the card with its work to the lead: asked there; when the lead's card leaves needs, asked again on the task", async () => {
    const sid = 'askback-move-6'
    const id = await taskWithSession('Leek beds 6', sid)
    const { request, askId, ask } = await questionOnHisRequest('6', id, sid, 'onions')
    const card = await cardTakesIt(id, sid, '6', 'onions', ask, askId)
    const moved = await call(`/tasks/${id}/threads/${card}/move`, 'POST', { to: leadId, why: 'The lead plans the beds now.' }, sid)
    console.log(`move: ${moved.status} ${moved.status >= 300 ? message(moved) : ''}`)
    if (moved.status >= 300) { expect(await waiting(id)).toEqual([card]); return }
    await deriveSettled(id)
    const there = (await readThreads(leadId)).threads.find((t) => t.id === card && !t.movedTo)
    console.log(`moved card on the lead: ${JSON.stringify(there && { state: there.state, askId: there.askId })}`)
    if (there?.state === 'needs') {
      // Carried with its work: asked on the lead's card, not again on the task.
      await expectNotAskedAgain(id, 'moved')
      const off = await call(`/tasks/${leadId}/threads/${card}`, 'PATCH', { state: 'working', reply: 'Looking at the bed plan.' }, LEAD_SID)
      expect(off.status, message(off)).toBe(200)
    }
    // The lead's file is not the task's: the task's Threads are read again at their next change or at
    // the sync's full re-read (user-status-sync.ts THREADS_REREAD_MS), which this stands in for.
    _dropNodeThreadsForTesting()
    await expectAskedAgain(id, request, askId, ask, 'moved, then off needs there')
  })

  it('a card that waits on nothing merged with it: the card that asks stays and carries it, asked once', async () => {
    const sid = 'askback-merge-7'
    const id = await taskWithSession('Leek beds 7', sid)
    const { askId, ask } = await questionOnHisRequest('7', id, sid, 'garlic')
    const card = await cardTakesIt(id, sid, '7', 'garlic', ask, askId)
    const other = 'th-77117711'
    const quiet = {
      id: other, title: 'Compost delivery', titled: true, state: 'working', createdAt: ago(90), updatedAt: ago(89), by: `task:${id}`,
      opener: { text: 'The compost comes on Friday.', at: ago(90), from: 'node', by: `task:${id}` }, messages: [],
    } as OrgThread
    await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, quiet] }, out: null }))
    // A merge has no direction: asked into the quiet card, it goes in one call, and the card waiting on him is the one that stays.
    const m = await call(`/tasks/${id}/threads/${card}`, 'PATCH', { merge_into: other, left_open: 'none', decision: 'same' }, sid)
    expect(m.status, message(m)).toBe(200)
    await expectNotAskedAgain(id, 'merged')
    expect(await waiting(id)).toEqual([card])
    // The question stands on it as it was asked, its choices with it, and the quiet card is no second place of it.
    const kept = await stored(id, card)
    expect(kept, JSON.stringify(kept)).toMatchObject({ state: 'needs', askId })
    expect(kept?.options?.map((o) => o.label), JSON.stringify(kept)).toEqual(BEDS)
    const asks = [kept?.opener, ...(kept?.messages ?? [])].flatMap((x) => (x as { replies?: Array<{ kind: string; askId?: string; options?: string[]; acted?: unknown }> } | undefined)?.replies ?? []).filter((r) => r.kind === 'ask')
    expect(asks.map((r) => [r.askId, r.options, !!r.acted]), JSON.stringify(kept)).toEqual([[askId, BEDS, false]])
    const gone = await stored(id, other)
    expect(gone?.state === 'needs' && !gone.closed && !gone.movedTo, JSON.stringify(gone)).toBe(false)
  })
})

describe("the task's card merged into the lead's card that waits on him", () => {
  // The lead asks on its own card; the task's card took the task's question and then stopped asking. One thread_update of the
  // lead brings that card up and merges it in, "the same" decision: the question that waits stays THE question of the kept card,
  // its words, choices, id and kind, and the task's question link only goes along with it.
  it.each([['pending', 'pending'], ['still asking', 'needs'], ['Walnut opened for the task\'s question', 'opened']] as const)('the task\'s card %s, decision "same", left_open "none": the lead\'s question still waits as it was asked', async (_how, state) => {
    const sid = `askback-merge-up-${state}`
    const id = await taskWithSession(`Leek beds ${state}`, sid)
    const k = state === 'needs' ? '8' : state === 'pending' ? '9' : '5'
    let card = ''
    if (state === 'opened') {
      // No card of his on the task: the question is put on a card Walnut opens for it (ask-threads.ts), which waits pending.
      const set = await call(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask: 'Which net goes over the chard of row 5?', ask_more: 'The fine net keeps the birds off.', ask_kind: 'single', ask_options: reportAskOptions('The fine net', 'The wide net', 'No net'), user_kind: 'user_own', user_kind_why: 'It is his own garden' }, sid)
      expect(set.status, message(set)).toBe(200)
      await vi.waitFor(async () => { await derive(id); expect((await readThreads(id)).threads.find((t) => t.askThread)).toBeTruthy() }, { timeout: 8000 })
      card = (await readThreads(id)).threads.find((t) => t.askThread)!.id
    } else {
      const { askId, ask } = await questionOnHisRequest(k, id, sid, 'chard')
      card = await cardTakesIt(id, sid, k, 'chard', ask, askId)
    }
    if (state === 'pending') {
      const off = await call(`/tasks/${id}/threads/${card}`, 'PATCH', { state: 'pending', reply: 'Waiting for the frost to pass first.' }, sid)
      expect(off.status, message(off)).toBe(200)
    }
    const lead = `th-8${k}8${k}8${k}8${k}`.slice(0, 11)
    await writeThreadsFor(leadId, (cur) => ({ file: { ...cur, threads: [...cur.threads, { id: lead, title: 'Where the fruit cage goes', titled: true, state: 'working', createdAt: ago(30), updatedAt: ago(30), by: 'human', messages: [{ id: `tm-8${k}8${k}8${k}8${k}`.slice(0, 11), at: ago(30), text: 'Where should the fruit cage go?', via: 'chat' }] } as unknown as OrgThread] }, out: null }))
    const asked = await call(`/tasks/${leadId}/threads/${lead}`, 'PATCH', { state: 'needs', reply: 'Where does the fruit cage go? The north corner is sheltered.', options: choiceOptions('The north corner', 'By the shed', 'Not this year'), user_kind: 'user_own', user_kind_why: 'It is his own garden' }, LEAD_SID)
    expect(asked.status, message(asked)).toBe(200)
    const before = await stored(leadId, lead)
    expect(before, JSON.stringify(before)).toMatchObject({ state: 'needs' })
    const m = await call(`/tasks/${leadId}/threads/${card}`, 'PATCH', { merge_into: lead, decision: 'same', left_open: 'none' }, LEAD_SID)
    expect(m.status, message(m)).toBe(200)
    const kept = (await readThreads(leadId)).threads.find((t) => [lead, card].includes(t.id) && !t.closed && !t.movedTo)!
    expect({ id: kept?.id, state: kept?.state, reply: kept?.reply, askId: kept?.askId, kind: kept?.userKind, options: kept?.options?.map((o) => o.label) }, JSON.stringify(kept))
      .toEqual({ id: lead, state: 'needs', reply: before!.reply, askId: before!.askId, kind: before!.userKind, options: before!.options!.map((o) => o.label) })
    expect(await waiting(leadId)).toContain(lead)
    // His pick there ends the lead's question; the task's own question is not lost with the merge: the task still asks it (once
    // more here: with asks-once on, decision-twins.ts leftToMerged leaves its report to the lead's card instead, see
    // tests/e2e/merge-same-decision-answer.test.ts).
    const p = await call(`/tasks/${leadId}/threads`, 'POST', { text: 'The north corner', thread: lead, ask_id: before!.askId })
    expect(p.status, message(p)).toBeLessThan(300)
    await deriveSettled(id)
    expect(await waiting(leadId)).not.toContain(lead)
    expect((await getTask(id)).status_report?.ask, 'the task\'s question').toBeTruthy()
  })
})

describe('a card the task replaced, and presses that are not his', () => {
  it('the task replaces the card with a new one of its own (supersedes): the new card asks, and the old question comes back only when nothing asks the new one any more', async () => {
    const sid = 'askback-replaced-13'
    const id = await taskWithSession('Leek beds 13', sid)
    const { askId, ask } = await questionOnHisRequest('13', id, sid, 'chard')
    const card = await cardTakesIt(id, sid, '13', 'chard', ask, askId)
    const open = await call(`/tasks/${id}/threads/open`, 'POST', {
      title: 'Chard in the cold frame', text: 'The chard of row 13 could wait in the cold frame.', from: 'node', state: 'needs',
      reply: 'Shall the chard of row 13 wait in the cold frame for a fortnight first?', options: [{ label: 'Keep them in the cold frame', recommended: true }, { label: 'Plant them out now' }],
      user_kind: 'user_own', user_kind_why: 'It is his own garden', supersedes: [card],
    }, sid)
    expect(open.status, message(open)).toBe(201)
    const next = open.body.thread.id as string
    const old = await stored(id, card)
    expect(old?.closed, JSON.stringify(old)).toMatchObject({ how: 'dropped', told: true })
    await expectNotAskedAgain(id, 'replaced')
    expect(await waiting(id)).toEqual([next])
    // Without threads_request_response a write that only says waiting takes the new question from him: the old one is asked again then, two words at worst, never none.
    const off = await call(`/tasks/${id}/threads/${next}`, 'PATCH', { state: 'pending', reply: 'Waiting for the frost to pass first.' }, sid)
    expect(off.status, message(off)).toBe(200)
    await deriveSettled(id)
    await vi.waitFor(async () => expect((await getTask(id)).status_report?.ask).toBe(ask), { timeout: 8000 })
  })

  it('a press from a browser under automation on the card: no answer of his, so the card goes on asking him', async () => {
    const sid = 'askback-robot-14'
    const id = await taskWithSession('Leek beds 14', sid)
    const { askId, ask } = await questionOnHisRequest('14', id, sid, 'fennel')
    const card = await cardTakesIt(id, sid, '14', 'fennel', ask, askId)
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-automated': 'webdriver' }, body: JSON.stringify({ text: 'South bed', thread: card, ask_id: askId }) })
    const body = await res.json() as { delivery?: { by?: string } }
    expect(res.status, JSON.stringify(body)).toBeLessThan(300)
    // Filed as an agent's (routes/changed-by.ts): an agent's words end nothing of his decision (threads-model.ts besideAgent).
    expect(body.delivery?.by).toBe('agent')
    await expectStillAsks(id, card, askId, 'automated press')
  })

  it('a press with the test-run header on the card is a test run\'s, never his (thread-caller.ts): no answer of his, so the card goes on asking him', async () => {
    const sid = 'askback-testrun-15'
    const id = await taskWithSession('Leek beds 15', sid)
    const { askId, ask } = await questionOnHisRequest('15', id, sid, 'parsnips')
    const card = await cardTakesIt(id, sid, '15', 'parsnips', ask, askId)
    const res = await fetch(`${base}/api/v1/tasks/${leadId}/threads`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-test-run': 'askback-probe' }, body: JSON.stringify({ text: 'South bed', thread: card, ask_id: askId }) })
    const body = await res.json() as { delivery?: { by?: string } }
    expect(res.status, JSON.stringify(body)).toBeLessThan(300)
    // A test run's words are an agent's at the writer doors (org/thread-caller.ts resolveThreadCaller, 2026-12-15).
    expect(body.delivery?.by).toBe('agent')
    await expectStillAsks(id, card, askId, 'test-run press')
  })
})

describe('the older door: a status answer whose ask a card already carries', () => {
  it("stored asking nothing while the lead's card asks it; asked again when the lead sets that card working", async () => {
    const sid = 'askback-status-door'
    const id = await taskWithSession('Leek beds 12', sid)
    const { request, askId, ask } = await questionOnHisRequest('12', id, sid, 'celery')
    // The lead's card for the same decision (another session's: it takes nothing at the derive).
    const open = await call(`/tasks/${id}/threads/open`, 'POST', {
      title: 'celery bed', text: 'The celery of row 12 is ready to go out.', from: 'node', state: 'needs',
      reply: `${ask} I recommend the south bed.`, options: choiceOptions(...BEDS), user_kind: 'user_own', user_kind_why: 'It is his own garden',
    }, LEAD_SID)
    expect(open.status, message(open)).toBe(201)
    const card = open.body.thread.id as string
    await deriveSettled(id)
    expect((await getTask(id)).status_report?.ask).toBe(ask)
    // The session's next status answer asks the same decision: the door stores it asking nothing (status-question.ts).
    const { askOnNeedsThread } = await import('../../src/core/org/thread-report-ask.js')
    const prev = (await getTask(id)).status_report!
    const answer = { ...prev, at: new Date().toISOString() }
    const kept = await askOnNeedsThread(id, answer)
    expect(kept.ask).toBeUndefined()
    expect((kept as { ask_taken?: { thread: string } }).ask_taken?.thread).toBe(card)
    await updateTaskRaw(id, { status_report: kept } as never, { source: 'test' })
    await deriveSettled(id)
    expect((await getTask(id)).status_report?.ask).toBeFalsy()
    expect(await waiting(id)).toEqual([card])
    const off = await call(`/tasks/${id}/threads/${card}`, 'PATCH', { state: 'working', reply: 'Checking the soil first.' }, LEAD_SID)
    expect(off.status, message(off)).toBe(200)
    await expectAskedAgain(id, request, askId, ask, 'status answer door')
  })
})

/**
 * A newer report of the task that leaves the question out (review 2026-12-15): after the card took it,
 * the session says what it works on and asks nothing. That report replaces the one holding the taken
 * ask, so it must carry it (ask-taken-report.ts withTakenCarried), or a card that then leaves needs
 * without his answer leaves the decision asked nowhere. A report that asks a question of its own keeps
 * it waiting, and a second card taking that question keeps both, each judged by his word on its own
 * card (2026-12-16 review); his own report carries it (it is no answer to the decision); his answer
 * before the newer report still holds it off.
 */
describe('a newer report of the task that leaves the question out', () => {
  /** The session's next turn-end status answer: what it works on, no ask, a turn after the one that asked. */
  async function statusAnswerAsksNothing(id: string, sid: string, now: string): Promise<void> {
    const { applyStatusAnswer } = await import('../../src/core/sessions/status-question.js')
    const ended = Date.now()
    const stored = await applyStatusAnswer(id, sid, { state: 'working', now, at: new Date(ended).toISOString() }, ended, { bound: { sid, since: new Date(ended - 1000).toISOString() } })
    expect(stored).toBe(true)
    await vi.waitFor(async () => expect((await getTask(id)).status_report?.now).toBe(now), { timeout: 5000 })
  }
  const pending = (id: string, card: string, sid: string) => call(`/tasks/${id}/threads/${card}`, 'PATCH', { state: 'pending', reply: 'Waiting for the frost to pass first.' }, sid)

  it("the session's next status answer asks nothing, then an agent sets the card pending: the decision is asked again", async () => {
    const sid = 'askback-newer-status-16'
    const id = await taskWithSession('Leek beds 16', sid)
    const { request, askId, ask } = await questionOnHisRequest('16', id, sid, 'leeks')
    const card = await cardTakesIt(id, sid, '16', 'leeks', ask, askId)
    await statusAnswerAsksNothing(id, sid, 'Watering the leeks in the cold frame.')
    // While the card still waits on him, it alone asks.
    await expectNotAskedAgain(id, 'newer status answer, card waiting')
    expect(await waiting(id)).toEqual([card])
    const off = await pending(id, card, sid)
    expect(off.status, message(off)).toBe(200)
    await expectAskedAgain(id, request, askId, ask, 'newer status answer, then pending')
  })

  it("the session's task_report_set says what it works on, then an agent sets the card pending: the decision is asked again", async () => {
    const sid = 'askback-newer-set-17'
    const id = await taskWithSession('Leek beds 17', sid)
    const { request, askId, ask } = await questionOnHisRequest('17', id, sid, 'onions')
    const card = await cardTakesIt(id, sid, '17', 'onions', ask, askId)
    const set = await call(`/tasks/${id}/report`, 'PUT', { state: 'working', now: 'Sorting the onion sets by size.' }, sid)
    expect(set.status, message(set)).toBe(200)
    await expectNotAskedAgain(id, 'task_report_set, card waiting')
    expect(await waiting(id)).toEqual([card])
    const off = await pending(id, card, sid)
    expect(off.status, message(off)).toBe(200)
    await expectAskedAgain(id, request, askId, ask, 'task_report_set, then pending')
  })

  it('his answer on the card, then the session\'s next status answer asks nothing: never asked again', async () => {
    const sid = 'askback-newer-after-his-18'
    const id = await taskWithSession('Leek beds 18', sid)
    const { askId, ask } = await questionOnHisRequest('18', id, sid, 'garlic')
    const card = await cardTakesIt(id, sid, '18', 'garlic', ask, askId)
    const r = await call(`/tasks/${leadId}/threads`, 'POST', { text: 'South bed', thread: card, ask_id: askId })
    expect(r.status, message(r)).toBeLessThan(300)
    await deriveSettled(id)
    await statusAnswerAsksNothing(id, sid, 'Planting the garlic in the south bed.')
    await expectNotAskedAgain(id, 'his answer, then a newer status answer')
  })

  const compostOf = (k: string) => `How much compost do I order for the chard beds of row ${k}: two bags now, or none until spring?`
  /** The session asks a second decision B in its report while A's card holds A. */
  async function asksSecond(id: string, sid: string, k: string): Promise<void> {
    const compost = compostOf(k)
    const set = await call(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask: compost, ask_more: 'The chard beds are half empty after the leeks went out, and two bags fill both. I recommend yes: the garden centre has them this week only.', ask_kind: 'single', ask_options: ['Order two bags now', 'Order none until spring'], user_kind: 'user_own', user_kind_why: 'It is his garden' }, sid)
    expect(set.status, message(set)).toBe(200)
    expect((await getTask(id)).status_report?.ask).toBe(compost)
  }
  /** Asked again: the report asks A under its id, and it waits on him in one place. */
  async function expectAskedAgainOnce(id: string, askId: string, ask: string, what: string): Promise<void> {
    await deriveSettled(id)
    await vi.waitFor(async () => {
      const task = await getTask(id)
      expect(task.status_report?.ask, `${what}: ${JSON.stringify(task.status_report)}`).toBe(ask)
      expect(task.status_report?.ask_id, what).toBe(askId)
      expect(askItem(task), `${what}: ${JSON.stringify(task.user_status)}`).toMatchObject({ id: askId })
      expect(await waiting(id), what).toHaveLength(1)
    }, { timeout: 8000 })
  }
  const takenThreads = (r: unknown): string[] => takenAsksOf(r as never).map((e) => e.thread)

  it('a newer report that asks a question of its own keeps the old one waiting: asked again once its card left needs and the new one is no longer asked (2026-12-16 review)', async () => {
    const sid = 'askback-newer-own-19'
    const id = await taskWithSession('Leek beds 19', sid)
    const { askId, ask } = await questionOnHisRequest('19', id, sid, 'chard')
    const card = await cardTakesIt(id, sid, '19', 'chard', ask, askId)
    await asksSecond(id, sid, '19')
    expect(takenThreads((await getTask(id)).status_report)).toEqual([card])
    const off = await pending(id, card, sid)
    expect(off.status, message(off)).toBe(200)
    // One ask at a time: the report asks the compost, the chard decision waits, kept.
    await deriveSettled(id)
    const task = await getTask(id)
    expect(task.status_report?.ask, JSON.stringify(task.status_report)).toBe(compostOf('19'))
    expect(takenThreads(task.status_report)).toEqual([card])
    // The compost is over, and the session says why: the chard decision is asked again, never lost.
    const set = await call(`/tasks/${id}/report`, 'PUT', { state: 'working', now: 'Raking the chard beds.', close_why: 'The neighbour gave two bags.' }, sid)
    expect(set.status, message(set)).toBe(200)
    await expectAskedAgainOnce(id, askId, ask, 'newer own ask, card pending, then the new ask ends')
  })

  /** A second card of the task's own takes B: the report asks nothing and holds both. */
  async function secondCardTakes(id: string, sid: string, k: string, firstCard: string): Promise<{ cardB: string; bId: string }> {
    await asksSecond(id, sid, k)
    const open = await call(`/tasks/${id}/threads/open`, 'POST', {
      title: 'Compost order', text: 'The chard beds need feeding.', from: 'node', state: 'needs',
      reply: `${compostOf(k)} I recommend two bags now.`, options: [{ label: 'Order two bags now' }, { label: 'Order none until spring' }], user_kind: 'user_own', user_kind_why: 'It is his garden',
      separate_reason: 'The compost order is another decision from the choice of bed.',
    }, sid)
    expect(open.status, message(open)).toBe(201)
    const cardB = open.body.thread.id as string
    await deriveSettled(id)
    await vi.waitFor(async () => {
      const task = await getTask(id)
      expect(task.status_report?.ask, JSON.stringify(task.status_report)).toBeFalsy()
      expect(takenThreads(task.status_report)).toEqual([firstCard, cardB])
      expect((await waiting(id)).sort()).toEqual([firstCard, cardB].sort())
    }, { timeout: 8000 })
    const bId = (await stored(id, cardB))!.askId!
    expect(bId).toBeTruthy()
    return { cardB, bId }
  }

  it("his answer on B's card never settles A: A's card leaving needs asks A again, B stays answered", async () => {
    const sid = 'askback-two-cards-21'
    const id = await taskWithSession('Leek beds 21', sid)
    const { askId, ask } = await questionOnHisRequest('21', id, sid, 'chard')
    const card = await cardTakesIt(id, sid, '21', 'chard', ask, askId)
    const { cardB, bId } = await secondCardTakes(id, sid, '21', card)
    const r = await call(`/tasks/${leadId}/threads`, 'POST', { text: 'Order two bags now', thread: cardB, ask_id: bId })
    expect(r.status, message(r)).toBeLessThan(300)
    await deriveSettled(id)
    const off = await pending(id, card, sid)
    expect(off.status, message(off)).toBe(200)
    await expectAskedAgainOnce(id, askId, ask, "his answer on B's card, then A's card pending")
    // B was answered on its card: it left the report and is never asked again.
    expect(takenThreads((await getTask(id)).status_report)).toEqual([])
  })

  it("his answer on A's card settles A; B stays on its card", async () => {
    const sid = 'askback-two-cards-22'
    const id = await taskWithSession('Leek beds 22', sid)
    const { askId, ask } = await questionOnHisRequest('22', id, sid, 'chard')
    const card = await cardTakesIt(id, sid, '22', 'chard', ask, askId)
    const { cardB } = await secondCardTakes(id, sid, '22', card)
    const r = await call(`/tasks/${leadId}/threads`, 'POST', { text: 'South bed', thread: card, ask_id: askId })
    expect(r.status, message(r)).toBeLessThan(300)
    await deriveSettled(id)
    const w = await call(`/tasks/${id}/threads/${card}`, 'PATCH', { state: 'working', reply: 'Planting the chard in the south bed.' }, sid)
    console.log(`after his answer on A's card, an agent's working: ${w.status} ${w.status >= 300 ? message(w) : ''}`)
    await expectNotAskedAgain(id, "his answer on A's card")
    expect(await waiting(id)).toEqual([cardB])
    expect(takenThreads((await getTask(id)).status_report)).toEqual([cardB])
  })

  it('his own report write that asks nothing carries it: an agent then sets the card pending, the decision is asked again', async () => {
    // His report is no answer to the decision (askStands reads his input and his card messages): dropping
    // it here left the decision asked nowhere once the card left needs (review 2026-12-15).
    const sid = 'askback-newer-his-20'
    const id = await taskWithSession('Leek beds 20', sid)
    const { request, askId, ask } = await questionOnHisRequest('20', id, sid, 'kale')
    const card = await cardTakesIt(id, sid, '20', 'kale', ask, askId)
    const set = await call(`/tasks/${id}/report`, 'PUT', { state: 'working', now: 'Weeding between the kale rows.' })
    expect(set.status, message(set)).toBe(200)
    await expectNotAskedAgain(id, 'his own report, card waiting')
    expect(await waiting(id)).toEqual([card])
    const off = await pending(id, card, sid)
    expect(off.status, message(off)).toBe(200)
    await expectAskedAgain(id, request, askId, ask, 'his own report, then pending')
  })
})

describe('his own word, and a card still waiting, never bring it back', () => {
  it('his close of the card', async () => {
    const sid = 'askback-his-close'
    const id = await taskWithSession('Leek beds 8', sid)
    const { askId, ask } = await questionOnHisRequest('8', id, sid, 'shallots')
    const card = await cardTakesIt(id, sid, '8', 'shallots', ask, askId)
    const r = await call(`/tasks/${id}/threads/${card}`, 'PATCH', { close: 'dropped' })
    expect(r.status, message(r)).toBe(200)
    expect((await stored(id, card))?.closed?.by).toBe('human')
    await expectNotAskedAgain(id, 'his close')
  })

  it.each(['human', 'agent'] as const)('a snooze of the card by %s: his puts it aside, an agent\'s leaves it asking him', async (who) => {
    const sid = `askback-snooze-${who}`, his = who === 'human', k = his ? '9' : 'e'
    const id = await taskWithSession(`Leek beds ${k}`, sid)
    const { askId, ask } = await questionOnHisRequest(k, id, sid, 'radishes')
    const card = await cardTakesIt(id, sid, k, 'radishes', ask, askId)
    const r = await call(`/tasks/${id}/threads/${card}`, 'PATCH', { snooze: '4h' }, ...(his ? [] : [sid]))
    expect(r.status, message(r)).toBe(200)
    expect((await stored(id, card))?.snoozed?.by).toBe(his ? 'human' : `task:${id}`)
    await expectNotAskedAgain(id, `a snooze by ${who}`)
    const now = (await stored(id, card))!
    expect([now.state, snoozedNow(now)]).toEqual(['needs', his])
  })

  it('his answer on the card, then an agent sets it working', async () => {
    const sid = 'askback-his-answer'
    const id = await taskWithSession('Leek beds 10', sid)
    const { askId, ask } = await questionOnHisRequest('10', id, sid, 'turnips')
    const card = await cardTakesIt(id, sid, '10', 'turnips', ask, askId)
    const r = await call(`/tasks/${leadId}/threads`, 'POST', { text: 'South bed', thread: card, ask_id: askId })
    expect(r.status, message(r)).toBeLessThan(300)
    await deriveSettled(id)
    const w = await call(`/tasks/${id}/threads/${card}`, 'PATCH', { state: 'working', reply: 'Planting them in the south bed.' }, sid)
    console.log(`after his answer, an agent's working: ${w.status} ${w.status >= 300 ? message(w) : ''}`)
    await expectNotAskedAgain(id, 'his answer')
  })

  it('a card still waiting keeps it alone, derive after derive', async () => {
    const sid = 'askback-still'
    const id = await taskWithSession('Leek beds 11', sid)
    const { askId, ask } = await questionOnHisRequest('11', id, sid, 'beets')
    const card = await cardTakesIt(id, sid, '11', 'beets', ask, askId)
    const before = (await getTask(id)).status_report
    await deriveSettled(id)
    await expectNotAskedAgain(id, 'still waiting')
    expect((await getTask(id)).status_report).toEqual(before)
    expect(await waiting(id)).toEqual([card])
  })
})

// With the switches of a Walnut in daily use: what a write leaves open of a question (undecided.ts) stands only with them.
describe('a card the task replaced with a new one of its own (supersedes)', () => {
  beforeAll(async () => {
    await setSwitches(LIVE_THREADS_FLAGS)
    await vi.waitFor(() => expect(requestResponseNow()).toBe(true), { timeout: 5000 })
  })
  const SAYS: Record<string, string> = { pending: 'Waiting for the frost to pass first.', working: 'Checking the glass of the frame.', answered: 'The glass of the frame is clean.' }
  for (const [n, [state, reply]] of Object.entries(SAYS).entries()) {
    it(`the new card asks, also once the task only says ${state} on it: no write like that takes a question from him, and the old one never comes back`, async () => {
      const k = `${n + 16}`
      const sid = `askback-replaced-${k}`
      const id = await taskWithSession(`Leek beds ${k}`, sid)
      const { askId, ask } = await questionOnHisRequest(k, id, sid, 'chard')
      const card = await cardTakesIt(id, sid, k, 'chard', ask, askId)
      const question = `Shall the chard of row ${k} wait in the cold frame for a fortnight first?`
      const open = await call(`/tasks/${id}/threads/open`, 'POST', {
        title: 'Chard in the cold frame', text: `The chard of row ${k} could wait in the cold frame.`, from: 'node', state: 'needs',
        reply: question, options: [{ label: 'Keep them in the cold frame', recommended: true }, { label: 'Plant them out now' }],
        user_kind: 'user_own', user_kind_why: 'It is his own garden', supersedes: [card],
      }, sid)
      expect(open.status, message(open)).toBe(201)
      const next = open.body.thread.id as string
      /** The cards that ask him to choose, as the page is served them, and what the task's row says. */
      const asks = async () => {
        await expectNotAskedAgain(id, state)
        const cards = (await listed(id)) as Array<Listed & { status5?: { thread: string } }>
        return { cards: cards.filter((t) => t.status5?.thread === 'decide').map((t) => t.id), row: (await getTask(id)).user_status?.ask }
      }
      const old = await stored(id, card)
      expect(old?.closed, JSON.stringify(old)).toMatchObject({ how: 'dropped', told: true })
      await vi.waitFor(async () => expect(await asks()).toEqual({ cards: [next], row: question }), { timeout: 8000 })
      const said = await call(`/tasks/${id}/threads/${next}`, 'PATCH', { state, reply }, sid)
      expect(said.status, message(said)).toBe(200)
      expect(await asks(), 'after the write').toEqual({ cards: [next], row: question })
      // His pick there, as his phone sends it, is taken: then nothing asks him.
      const pick = await call(`/sessions/${sid}/messages`, 'POST', { text: 'Plant them out now', messageId: `qm-u-0000000${n}-2222-4333-8444-555555555555`, threadId: next, threadAsk: open.body.thread.askId, threadPick: 'Plant them out now' })
      expect(pick.status, message(pick)).toBeLessThan(300)
      await vi.waitFor(async () => expect((await asks()).cards).toEqual([]), { timeout: 8000 })
    })
  }
})
