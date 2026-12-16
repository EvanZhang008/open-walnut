/**
 * A card that asks the task's own decision takes it while the task's status reads that decision as a
 * standing ask (2026-12-16, a QA trial with a real session, 5 rounds of 27): the session set its ask,
 * its turn went on for a while, and the phase moved more than a few seconds after the report. The
 * status then reads the ask as standing (user-status.ts askStands): its item has the words' hash as
 * its id and no choices. The session's own needs card for the same decision then kept a decision id
 * of its own (`ak-`), the report kept asking, and his request card kept the place: one decision asked
 * in two places. The take compared the card with the status item (no choices), never with the
 * report's decision itself (its whole question and its choices), so even a card asking it word for
 * word was another decision.
 *
 * The one-decision rule (card-decision.ts needsThreadOf): a card is the report's decision only when
 * it holds the decision's id for certain or asks the same question with the same choices word for
 * word; a card whose words are only alike joins nothing, and the session is told once how to make the
 * two one (ask-alike.ts). Held here through the real routes (only the Claude CLI faked):
 *   a. the task's own card asks the report's question and choices word for word (thread_create and
 *      thread_update into needs): one place, the card;
 *   b. the same with a question longer than the status's summary: one place, the card;
 *   c. a card asking it in other words with the same choices: two places until the session says it
 *      is that decision; it is told once, naming the card line that joins them, which makes one;
 *   d. a card about another subject with the same buttons: never joined;
 *   and only the task's own session's card takes it; a restart between the write and the take
 *   leaves it to the next derive.
 *
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-task-ask-card-standing-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { syncUserStatuses, settleUserStatusSync, _dropNodeThreadsForTesting } from '../../src/core/user-status-sync.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { replyTagNow, setReplyTag } from '../../src/core/org/reply-card-switch.js'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { openThread, type OrgThread, type ThreadWriter } from '../../src/core/org/threads-model.js'
import { askNowOnThread, askOnNeedsThread, declareTaskDecision, keepAskOnThread } from '../../src/core/org/thread-report-ask.js'
import { pendingRiding } from '../../src/core/sessions/status-riding.js'
import type { Task } from '../../src/core/types.js'

let base = ''
let leadId = ''
const LEAD_SID = 'bbbbbbbb-1111-4222-8333-44444444cf01'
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
async function deriveSettled(id: string): Promise<void> {
  for (let i = 0; i < 4; i++) await derive(id)
}
/**
 * The derive's take (keepAskOnThread) run once more and awaited, on the task and its Threads as they
 * are now: the derive starts it without waiting, so a check that nothing was taken reads only after
 * one take has run to its end.
 */
async function takeRan(id: string): Promise<void> {
  await keepAskOnThread(await getTask(id))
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
async function listed(id: string): Promise<OrgThread[]> {
  const res = await fetch(`${base}/api/v1/tasks/${id}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: OrgThread[] }).threads
}
const stored = async (id: string, cid: string): Promise<OrgThread | undefined> => (await readThreads(id)).threads.find((t) => t.id === cid)
/** The cards that wait on him in his sight. */
const waiting = async (id: string): Promise<string[]> => (await listed(id)).filter((t) => t.state === 'needs' && !t.closed && !t.movedTo && !(t.snoozed && Date.parse(t.snoozed.until) > Date.now())).map((t) => t.id).sort()

/** The task's question, as its report asks it. */
const question = (k: string, crop: string) => `Which bed do the ${crop} of row ${k} go in: the south bed or the east bed?`
/** One longer than the status's summary (user-status.ts ASK_SUMMARY_MAX, 120). */
const longQuestion = (k: string, crop: string) => `Which bed do the ${crop} of row ${k} go in this week, now that the frost has passed and the seedlings have hardened off on the porch: the south bed or the east bed?`
/** The same decision in other words, with the same choices (alike: ask-decision.ts sameOwnDecision). */
const reworded = (k: string, crop: string) => `Pick a bed for the row ${k} ${crop}: south or east? I recommend the south bed.`
/** Another subject, the same buttons. */
const otherSubject = (k: string) => `Where should the new compost bin of row ${k} stand: by the south bed or by the east bed?`

/**
 * His request card, the task's question on it, then the turn going on past the report: the phase
 * moves a minute after the report was written, so the status reads the question as a standing ask
 * (its item's id is the words' hash, no choices) while the request card still holds its place.
 */
async function standingQuestion(k: string, id: string, sid: string, crop: string, ask = question(k, crop)): Promise<{ request: string; askId: string }> {
  const request = `th-5${k}5${k}5${k}5${k}`.slice(0, 11)
  const mine = {
    id: request, title: `Plant out the ${crop}`, titled: true, state: 'working', createdAt: ago(120), updatedAt: ago(119), by: 'human',
    messages: [{ id: `tm-5${k}5${k}5${k}5${k}`.slice(0, 11), at: ago(120), text: `Please plant out the ${crop} this week.`, via: 'chat', answer: { text: 'Working out which bed suits them.', at: ago(119) } }],
  } as OrgThread
  await writeThreadsFor(id, (cur) => ({ file: { ...cur, threads: [...cur.threads, mine] }, out: null }))
  const set = await call(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask, ask_more: 'The south bed gets the most sun.', ask_kind: 'single', ask_options: BEDS, user_kind: 'user_own', user_kind_why: 'It is his own garden' }, sid)
  expect(set.status, message(set)).toBe(200)
  await derive(id)
  await vi.waitFor(async () => expect((await stored(id, request))?.reportAsk).toBeTruthy(), { timeout: 5000 })
  const askId = (await stored(id, request))!.reportAsk!.id
  // The turn ends a minute after the session set its ask: the report is no longer the latest turn's.
  const report = (await getTask(id)).status_report!
  await updateTaskRaw(id, { phase: 'NEED_ACTION', phase_changed_at: new Date(Date.parse(report.at) + 60_000).toISOString() } as never, { source: 'test' })
  await vi.waitFor(async () => {
    await derive(id)
    const item = askItem(await getTask(id))
    // The standing ask of QA's bad rounds: the item's id is the words' hash, not the decision id.
    expect(item?.id, JSON.stringify(item)).toMatch(/^ask:/)
    expect(item?.options, JSON.stringify(item)).toBeUndefined()
  }, { timeout: 8000 })
  await deriveSettled(id)
  await vi.waitFor(async () => expect(await waiting(id)).toEqual([request]), { timeout: 5000 })
  return { request, askId }
}

/** The card alone asks the decision, under the report's id; the report asks nothing; no Needs you row on his request card. */
async function expectCardAlone(id: string, request: string, card: string, askId: string, what: string): Promise<void> {
  await deriveSettled(id)
  await vi.waitFor(async () => {
    const task = await getTask(id)
    expect(task.status_report?.ask, `${what}: ${JSON.stringify(task.status_report)}`).toBeFalsy()
    expect(askItem(task)?.threadId, `${what}: ${JSON.stringify(task.user_status)}`).not.toBe(request)
    expect(await waiting(id), what).toEqual([card])
    expect(await stored(id, card), what).toMatchObject({ state: 'needs', askId })
    expect((await stored(id, request))?.reportAsk, what).toBeUndefined()
  }, { timeout: 8000 })
}

/** The report keeps asking its decision, and the card keeps a decision of its own. */
async function expectNotJoined(id: string, card: string, askId: string, ask: string, what: string): Promise<void> {
  await deriveSettled(id)
  await takeRan(id)
  const r = (await getTask(id)).status_report
  expect(r?.ask, `${what}: ${JSON.stringify(r)}`).toBe(ask)
  expect(r?.ask_id, what).toBe(askId)
  expect(r?.ask_taken, what).toBeUndefined()
  const c = await stored(id, card)
  expect(c?.state, what).toBe('needs')
  expect(c?.askId, what).not.toBe(askId)
}

/** A needs card asking `reply` with the bed choices, written by `by` through the model and the store's one write (no route). */
async function cardBy(id: string, by: ThreadWriter, k: string, crop: string, reply: string): Promise<string> {
  return writeThreadsFor(id, (cur) => {
    const r = openThread(cur, { title: `${crop} bed`, text: `The ${crop} of row ${k} are ready to go out.`, from: 'node', state: 'needs', reply, options: BEDS.map((label) => ({ label })), user_kind: 'user_own', user_kind_why: 'It is his own garden' }, by, new Date().toISOString())
    return { file: r.file, out: r.thread.id, changed: { kind: 'opened' as const, threadId: r.thread.id } }
  })
}

/** Each way the task's own session writes a card that asks `reply` with the bed choices. */
const WAYS: Record<string, (id: string, sid: string, k: string, crop: string, reply: string) => Promise<string>> = {
  'thread_create into needs': async (id, sid, k, crop, reply) => {
    const open = await call(`/tasks/${id}/threads/open`, 'POST', {
      title: `${crop} bed`, text: `The ${crop} of row ${k} are ready to go out.`, from: 'node', state: 'needs',
      reply, options: BEDS.map((label) => ({ label })), user_kind: 'user_own', user_kind_why: 'It is his own garden',
    }, sid)
    expect(open.status, message(open)).toBe(201)
    return open.body.thread.id as string
  },
  'thread_update into needs': async (id, sid, k, crop, reply) => {
    const open = await call(`/tasks/${id}/threads/open`, 'POST', {
      title: `${crop} bed`, text: `The ${crop} of row ${k} are hardening off.`, from: 'node', state: 'answered', reply: 'They harden off on the porch this week.',
    }, sid)
    expect(open.status, message(open)).toBe(201)
    const card = open.body.thread.id as string
    const up = await call(`/tasks/${id}/threads/${card}`, 'PATCH', {
      state: 'needs', reply, options: BEDS.map((label) => ({ label })), user_kind: 'user_own', user_kind_why: 'It is his own garden',
    }, sid)
    expect(up.status, message(up)).toBe(200)
    return card
  },
}

let markWas: string | undefined
let robotWas: string | undefined
beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  markWas = process.env.WALNUT_TEST_RUN_MARK
  process.env.WALNUT_TEST_RUN_MARK = '1'
  robotWas = process.env.WALNUT_AUTOMATED_CLIENT_AGENT
  process.env.WALNUT_AUTOMATED_CLIENT_AGENT = '1'
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  await updateTaskRaw(leadId, { threads_on: true, phase: 'IN_PROGRESS' } as never, { source: 'test' })
  await createSessionRecord(LEAD_SID, leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'idle' } as never)
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { ask_threads: true, threads_pop_up: true, threads_reply_tag: true, threads_one_card: true, threads_one_matter: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => expect(askThreadsNow() && replyTagNow()).toBe(true), { timeout: 5000 })
}, 120_000)

afterAll(async () => {
  await stopServer()
  if (markWas === undefined) delete process.env.WALNUT_TEST_RUN_MARK; else process.env.WALNUT_TEST_RUN_MARK = markWas
  if (robotWas === undefined) delete process.env.WALNUT_AUTOMATED_CLIENT_AGENT; else process.env.WALNUT_AUTOMATED_CLIENT_AGENT = robotWas
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe("a card that asks the task's own decision while the status reads it as a standing ask", () => {
  for (const [n, [way, write]] of Object.entries(WAYS).entries()) {
    it(`a. ${way}, the report's question and choices word for word: the card takes the decision, asked once`, async () => {
      const k = `${n + 1}`
      const sid = `standing-take-${k}`
      const id = await taskWithSession(`Squash beds ${k}`, sid)
      const { request, askId } = await standingQuestion(k, id, sid, 'squash')
      const card = await write(id, sid, k, 'squash', question(k, 'squash'))
      await expectCardAlone(id, request, card, askId, way)
    })
  }

  it("b. a question longer than the status's summary, word for word: the card takes the decision, asked once", async () => {
    const sid = 'standing-take-3'
    const id = await taskWithSession('Squash beds 3', sid)
    const { request, askId } = await standingQuestion('3', id, sid, 'squash', longQuestion('3', 'squash'))
    const card = await WAYS['thread_create into needs'](id, sid, '3', 'squash', longQuestion('3', 'squash'))
    await expectCardAlone(id, request, card, askId, 'long question')
  })

  it('c. in other words with the same choices: alike, joins nothing, the session is told once how to make it one, and that call makes it one', async () => {
    const sid = 'standing-take-4'
    const id = await taskWithSession('Squash beds 4', sid)
    const { request, askId } = await standingQuestion('4', id, sid, 'squash')
    const card = await WAYS['thread_create into needs'](id, sid, '4', 'squash', reworded('4', 'squash'))
    await expectNotJoined(id, card, askId, question('4', 'squash'), 'reworded')
    // Two places he sees until the session says it is that decision: the card and his request card.
    expect(await waiting(id)).toEqual([card, request].sort())
    // Told once, on the session's next message, naming the card line that joins them.
    await vi.waitFor(() => expect(pendingRiding(sid)?.text ?? '').toContain(`decision="${askId}"`), { timeout: 5000 })
    const told = pendingRiding(sid)?.text ?? ''
    expect(told, told).toContain(card)
    expect(told, told).toContain(`decision="${askId}"`)
    expect(told.split(`decision="${askId}"`).length - 1, 'told once').toBe(1)
    await deriveSettled(id)
    await takeRan(id)
    expect((pendingRiding(sid)?.text ?? '').split(`decision="${askId}"`).length - 1, 'still told once after more derives').toBe(1)
    // The call it names: the card line again with decision="<the task's id>" (declareTaskDecision).
    expect(await declareTaskDecision(id, { thread: card, ask: reworded('4', 'squash'), options: BEDS, decisionId: askId })).toBe(true)
    await expectCardAlone(id, request, card, askId, 'after the declared line')
  })

  it('d. a card about another subject with the same buttons: never joined', async () => {
    const sid = 'standing-take-5'
    const id = await taskWithSession('Squash beds 5', sid)
    const { request, askId } = await standingQuestion('5', id, sid, 'squash')
    const card = await WAYS['thread_create into needs'](id, sid, '5', 'squash', otherSubject('5'))
    await expectNotJoined(id, card, askId, question('5', 'squash'), 'other subject')
    expect(await waiting(id)).toEqual([card, request].sort())
    // The words look alike (ask-decision.ts sameOwnDecision: the same choices, a shared subject), so
    // the session is told once; the line only asks ("if another, nothing"), so the two stay two.
    await vi.waitFor(() => expect(pendingRiding(sid)?.text ?? '').toContain(`decision="${askId}"`), { timeout: 5000 })
    const told = pendingRiding(sid)?.text ?? ''
    expect(told, told).toContain(card)
    expect(told, told).toContain('if another, nothing')
    await expectNotJoined(id, card, askId, question('5', 'squash'), 'other subject, after more derives')
  })

  // Only the task's own session's card takes it (review 2026-12-15 and 2026-12-16): a lead's card or his
  // own leaves the report asking, at every derive.
  it("a card a lead or he put in needs for the same decision word for word takes nothing: the report keeps asking", async () => {
    const sid = 'standing-take-8'
    const id = await taskWithSession('Squash beds 8', sid)
    const { askId } = await standingQuestion('8', id, sid, 'squash')
    const before = (await getTask(id)).status_report!
    for (const by of [`task:${leadId}`, 'human'] as const) {
      const cid = await cardBy(id, by as ThreadWriter, '8', 'squash', question('8', 'squash'))
      expect((await stored(id, cid))?.state, by).toBe('needs')
      await deriveSettled(id)
      await takeRan(id)
      const r = (await getTask(id)).status_report
      expect(r?.ask, `${by}: ${JSON.stringify(r)}`).toBe(before.ask)
      expect(r?.ask_id, by).toBe(askId)
      expect(r?.ask_taken, by).toBeUndefined()
    }
  })

  // A restart between the write and the take (review 2026-12-16): the next derive's take
  // (keepAskOnThread, on a Threads file read fresh, as every node's is after a start) covers it.
  it('a card whose write no take followed: the next derive takes the decision, asked once', async () => {
    const sid = 'standing-take-9'
    const id = await taskWithSession('Squash beds 9', sid)
    const { request, askId } = await standingQuestion('9', id, sid, 'squash')
    // Written while the switch is off: nothing takes it at the write, as when the process ends right after it.
    setReplyTag(false)
    let card = ''
    try { card = await cardBy(id, `task:${id}` as ThreadWriter, '9', 'squash', question('9', 'squash')) } finally { setReplyTag(true) }
    expect((await stored(id, card))?.state).toBe('needs')
    expect((await getTask(id)).status_report?.ask, 'nothing took it at the write').toBeTruthy()
    // The process that starts again reads every node's Threads afresh.
    _dropNodeThreadsForTesting()
    await expectCardAlone(id, request, card, askId, 'derive after a restart')
  })

  // The take runs before the check of the status's shape (review 2026-12-16): a derive that read the
  // task while its status still showed the decision asked before (the status follows its report in
  // that same pass) takes the report's new decision onto the task's own card all the same.
  it('the status still shows an older decision when the own card goes up: the card takes the report\'s decision', async () => {
    const sid = 'standing-take-10'
    const id = await taskWithSession('Squash beds 10', sid)
    // An older decision, of another subject with other choices (so it keeps an id of its own).
    const barrel = 'Should the rain barrel of row 10 be emptied before the frost?'
    const older = await call(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask: barrel, ask_more: 'A full barrel can crack in a hard frost.', ask_kind: 'single', ask_options: ['Empty it', 'Keep it full'], user_kind: 'user_own', user_kind_why: 'It is his own garden' }, sid)
    expect(older.status, message(older)).toBe(200)
    await vi.waitFor(async () => { await derive(id); expect(askItem(await getTask(id))?.summary).toBe(barrel) }, { timeout: 8000 })
    const behind = (await getTask(id)).user_status
    const behindId = askItem(await getTask(id))!.id
    // The report moves on to the bed question, and the session's own card asks it word for word;
    // nothing takes it at the write (the switch off, as when the process ends right after it).
    setReplyTag(false)
    let card = ''
    try {
      // A new decision, said so (ask_id "new"): the report's id moves on, the status's item stays.
      const next = await call(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask_id: 'new', ask: question('10', 'squash'), ask_more: 'The south bed gets the most sun.', ask_kind: 'single', ask_options: BEDS, user_kind: 'user_own', user_kind_why: 'It is his own garden' }, sid)
      expect(next.status, message(next)).toBe(200)
      card = await cardBy(id, `task:${id}` as ThreadWriter, '10', 'squash', question('10', 'squash'))
      // Every derive these writes started has run its take to the end with the switch still off (the
      // derive starts it without waiting: one still on its way when the switch comes back would take it).
      for (let i = 0; i < 3; i++) { await settleUserStatusSync(); await takeRan(id) }
    } finally { setReplyTag(true) }
    const now = await getTask(id)
    expect(now.status_report?.ask, 'nothing took it at the write').toBe(question('10', 'squash'))
    const askId = now.status_report!.ask_id!
    expect(askId).not.toBe(behindId)
    // The derive's take, on the task as that pass read it: its status a step behind its report.
    expect(await keepAskOnThread({ ...now, user_status: behind })).toBe(true)
    const r = (await getTask(id)).status_report
    expect(r?.ask, JSON.stringify(r)).toBeFalsy()
    expect(r?.ask_taken?.thread).toBe(card)
    expect(r?.ask_taken?.ask.ask_id).toBe(askId)
    expect(await stored(id, card)).toMatchObject({ state: 'needs', askId })
  })

  // A decision a lead answered in his place (user_status.answeredFor) is not his to answer any more:
  // the task's own card that asks it takes nothing, so the answer keeps holding the report's ask (a
  // take would end it, and his Needs you would read the card for a decision already answered).
  it('a decision a lead answered for him: the own card that asks it takes nothing, the answer still holds it', async () => {
    const sid = 'standing-take-11'
    const id = await taskWithSession('Squash beds 11', sid)
    await standingQuestion('11', id, sid, 'squash')
    const answered = await call('/messages', 'POST', { to: id, text: 'The south bed: it gets the most sun.', answers_ask: true }, LEAD_SID)
    expect(answered.status, message(answered)).toBe(202)
    await vi.waitFor(async () => { await derive(id); expect((await getTask(id)).user_status?.answeredFor?.by).toBe(leadId) }, { timeout: 8000 })
    const before = (await getTask(id)).status_report!
    setReplyTag(false)
    let card = ''
    try { card = await cardBy(id, `task:${id}` as ThreadWriter, '11', 'squash', question('11', 'squash')) } finally { setReplyTag(true) }
    _dropNodeThreadsForTesting()
    await deriveSettled(id)
    await takeRan(id)
    const after = await getTask(id)
    expect(after.status_report?.ask, JSON.stringify(after.status_report)).toBe(before.ask)
    expect(after.status_report?.ask_taken).toBeUndefined()
    expect(after.user_status?.answeredFor?.by, JSON.stringify(after.user_status)).toBe(leadId)
    expect(after.user_status?.state).toBe('waiting')
    expect((await stored(id, card))?.state).toBe('needs')
    // Every other door that takes (review 2026-12-16: the derive alone was guarded), the switch on: a
    // card line or a stored status answer (askNowOnThread), a status answer on its way to the store
    // (askOnNeedsThread), and the card line naming the task's decision (declareTaskDecision).
    expect(await askNowOnThread(id), 'askNowOnThread takes nothing').toBe(false)
    expect(await askOnNeedsThread(id, after.status_report!), 'a status answer asking it again is stored asking').toBe(after.status_report)
    await declareTaskDecision(id, { thread: card, ask: question('11', 'squash'), options: BEDS, decisionId: after.status_report!.ask_id! })
    const still = await getTask(id)
    expect(still.status_report?.ask, JSON.stringify(still.status_report)).toBe(before.ask)
    expect(still.status_report?.ask_taken).toBeUndefined()
  })
})
