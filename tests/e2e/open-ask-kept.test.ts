/**
 * An open question to the user outlives a report that asks nothing (src/core/open-ask-kept.ts), on a real server with only
 * the CLI faked. The case of 2026-12-24: a task's report asked him to decide, a newer one four minutes later asked nothing,
 * and the card of the question closed with no reason. Now the question stays, on the report and on its card, and the writer
 * is told how to end it: with close_why, or by a new question. Every end says why on the card: the task's own words, his
 * message in the chat, a new question, the task complete. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { choiceOptions, reportAskOptions } from '../helpers/choice-card.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-open-ask-kept-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askStatus, settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { ENGINE_SWITCHED_PREFIX } from '../../src/core/sessions/engine-switch-marker.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { oneCardNow } from '../../src/core/org/one-card.js'
import { keepAskOnThread, withHeldAsk } from '../../src/core/org/thread-report-ask.js'
import { waitsOnLead } from '../../src/core/org/team-note.js'
import { askScopeOf } from '../../src/core/org/ask-threads.js'
import { fileThreadMessage, patchThread, placeTaskAsk, readThreads, writeOwnThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { asAsked } from '../../web/src/components/org/kept-question.js'
import type { Task } from '../../src/core/types.js'

const SIDS = ['kept-shut-3', 'kept-shut-4', 'kept-shut-5', 'kept-shut-6', 'kept-story-1', 'kept-chat-1', 'kept-new-1', 'kept-done-1', 'kept-card-1', 'kept-aside-1', 'kept-aside-2', 'kept-close-1', 'kept-shut-1', 'kept-shut-2', 'kept-anew-1', 'kept-old-1', 'kept-old-2', 'kept-lead-1', 'kept-lead-2', 'kept-lead-3', 'kept-long-1', 'kept-long-2']
const BROWSER = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15'
let base = ''
let leadId = ''
const LEAD_SID = 'aaaaaaaa-1111-4222-8333-444444444401'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()
const ASK = 'Plant the tomatoes this week or next?'
const MORE = 'The soil is warm enough now. I recommend this week.'

async function post(p: string, method: string, body: unknown, sid?: string): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`${base}/api/v1${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, body: JSON.stringify(body) })
  return { status: res.status, body: await res.json().catch(() => ({})) as Record<string, any> }
}
async function setFlag(on: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { ask_threads: on } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => expect(askThreadsNow()).toBe(on), { timeout: 5000 })
}
async function derive(...ids: string[]): Promise<void> {
  await settleUserStatusSync()
  await syncUserStatuses(new Set(ids))
  await settleUserStatusSync()
}

/** A task under the lead with a session of its own whose status answers are scripted. */
async function taskWithSession(title: string, sid: string, over: Partial<Task> = {}): Promise<string> {
  const id = (await addTask({ title, project: 'Garden', parent_task_id: leadId })).task.id
  await createSessionRecord(sid, id, 'Garden', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' })
  await updateTaskRaw(id, { phase: 'IN_PROGRESS', session_id: sid, ...over } as never, { source: 'test' })
  return id
}
function scripted(sid: string, lines: string[]) {
  const fake = { sessionId: sid, askSideQuestion: vi.fn(async () => lines.join('\n')), detach: () => {}, kill: () => {}, get active() { return false } }
  ;(sessionRunner as unknown as { sessions: Map<string, unknown> }).sessions.set(sid, fake)
  return fake
}
const ASK_LINES = ['FOR_USER_STATE: needs-you', `FOR_USER_ASK: ${ASK}`, 'FOR_USER_ASK_OWN: user_own: it is his own garden plan', 'FOR_USER_ASK_KIND: single', 'FOR_USER_ASK_OPTIONS: This week (recommended) | Next week', `FOR_USER_ASK_MORE: ${MORE}`]
const askItem = (t: Task) => t.user_status?.actions?.find((i) => i.kind === 'ask')

beforeAll(async () => {
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  await createSessionRecord(LEAD_SID, leadId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(LEAD_SID, { process_status: 'idle' } as never)
  await setFlag(true)
})

afterAll(async () => {
  for (const sid of SIDS) await settleStatusQuestion(sid, 10_000).catch(() => {})
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

const report = (id: string, sid: string, body: unknown) => post(`/tasks/${id}/report`, 'PUT', body, sid)
const cardOf = async (id: string) => (await readThreads(id)).threads.find((t) => t.askThread)! as OrgThread
/** The task asks him at its turn's end, ten minutes ago; its card opens. */
async function asked(title: string, sid: string, over: Partial<Task> = {}): Promise<string> {
  const id = await taskWithSession(title, sid, { threads_on: false, ...over })
  scripted(sid, ASK_LINES)
  expect(await askStatus(id, sid, Date.now() - 600_000)).toBe(true)
  const was = (await getTask(id)).status_report!
  await updateTaskRaw(id, { status_report: { ...was, at: ago(10), turn_ended_at: ago(10), needs_since: ago(10), ask_since: ago(10) } } as never, { source: 'test' })
  await derive(id)
  return id
}

it('a report that asks nothing leaves the question with him, on the task and on its card, until the task says why it is over', async () => {
  const sid = 'kept-story-1', id = await asked('Tomato bed', sid), was = (await getTask(id)).status_report!, card = await cardOf(id)
  expect(card.reportAsk?.id).toBe(was.ask_id)

  const plain = await report(id, sid, { state: 'working', next: 'I water the seedlings.' })
  expect(plain.status, JSON.stringify(plain.body)).toBe(200)
  expect(plain.body.ask_kept).toMatch(/still waits on the user.*close_why/s)
  await derive(id)
  let task = await getTask(id)
  expect(task.status_report).toMatchObject({ state: 'needs', ask: ASK, ask_id: was.ask_id, ask_since: was.ask_since, next: 'I water the seedlings.' })
  expect(task.user_status).toMatchObject({ state: 'needs', source: 'session', ask: ASK })
  expect(await cardOf(id)).toMatchObject({ id: card.id, reportAsk: { id: was.ask_id } })
  expect((await cardOf(id)).closed).toBeUndefined()

  // Its next turn's end says only what runs: the same.
  scripted(sid, ['FOR_USER_STATE: working', 'FOR_USER_ASK: none', 'FOR_USER_NOW: The seedlings are watered.'])
  expect(await askStatus(id, sid, Date.now() + 5_000)).toBe(true)
  await derive(id)
  task = await getTask(id)
  expect(task.status_report).toMatchObject({ state: 'needs', ask: ASK, ask_id: was.ask_id, now: 'The seedlings are watered.' })
  expect((await cardOf(id)).closed).toBeUndefined()

  // A turn of it runs: it reads working while it does, and asks him again after it (user-status.ts, unchanged).
  await updateSessionRecord(sid, { process_status: 'running' } as never)
  await derive(id)
  expect((await getTask(id)).user_status?.state).toBe('working')
  await updateSessionRecord(sid, { process_status: 'stopped' } as never)
  await derive(id)
  expect((await getTask(id)).user_status).toMatchObject({ state: 'needs', ask: ASK })

  expect((await report(id, sid, { state: 'working', close_why: '  ' })).status).toBe(400)
  const over = await report(id, sid, { state: 'working', next: 'I plant.', close_why: 'The frost took the plants, nothing to choose.' })
  expect([over.status, over.body.ask_kept]).toEqual([200, undefined])
  await derive(id)
  task = await getTask(id)
  expect(task.status_report?.ask).toBeUndefined()
  expect(JSON.stringify(task.status_report)).not.toContain('"close_why"')
  expect(task.user_status?.state).not.toBe('needs')
  expect((await cardOf(id)).closed).toMatchObject({ how: 'dropped', by: `task:${id}`, why: 'The frost took the plants, nothing to choose.' })
}, 60_000)

it('at a turn\'s end the task says why it is over in the status answer', async () => {
  const sid = 'kept-new-1', id = await asked('Bean row', sid)
  scripted(sid, ['FOR_USER_STATE: working', 'FOR_USER_ASK: none', 'FOR_USER_ASK_CLOSE_WHY: The seeds came late, so it is next week.', 'FOR_USER_NOW: Waiting for warm days.'])
  expect(await askStatus(id, sid, Date.now() + 5_000)).toBe(true)
  await derive(id)
  expect((await getTask(id)).status_report?.ask).toBeUndefined()
  expect((await cardOf(id)).closed).toMatchObject({ by: `task:${id}`, why: 'The seeds came late, so it is next week.' })
}, 60_000)

it('his message in the chat since it was asked answers it: the card closes saying so', async () => {
  const sid = 'kept-chat-1', id = await asked('Pepper bed', sid)
  // What he types on another card reaches the session too, and is no answer.
  await updateSessionRecord(sid, { humanInputAt: new Date().toISOString() } as never)
  expect((await report(id, sid, { state: 'working' })).body.ask_kept).toBeTruthy()
  await updateSessionRecord(sid, { chatInputAt: new Date().toISOString() } as never)
  expect((await report(id, sid, { state: 'working' })).body.ask_kept).toBeUndefined()
  await derive(id)
  expect((await cardOf(id)).closed).toMatchObject({ how: 'dropped', by: 'agent', why: 'You wrote in the chat after it was asked.' })
}, 60_000)

it('an answer in the chat of an earlier session of the task counts too', async () => {
  const id = await asked('Leek bed', 'kept-old-1')
  // As an engine switch leaves it: the earlier session is history.
  await updateSessionRecord('kept-old-1', { archived: true, archive_reason: `${ENGINE_SWITCHED_PREFIX}kept-old-2` } as never)
  await createSessionRecord('kept-old-2', id, 'Garden', WALNUT_HOME)
  await updateSessionRecord('kept-old-2', { process_status: 'stopped' })
  await updateTaskRaw(id, { session_id: 'kept-old-2', session_ids: ['kept-old-1', 'kept-old-2'] } as never, { source: 'test' })
  expect((await report(id, 'kept-old-2', { state: 'working' })).body.ask_kept).toBeTruthy()
  await updateSessionRecord('kept-old-1', { chatInputAt: new Date().toISOString() } as never)
  expect((await report(id, 'kept-old-2', { state: 'working' })).body.ask_kept).toBeUndefined()
  expect((await getTask(id)).status_report?.last_ask?.over?.why).toBe('You wrote in the chat after it was asked.')
}, 60_000)

it.each([['task_report_set', 'kept-aside-1'], ['its turn\'s end', 'kept-aside-2']])('a question he put aside stays put aside after a plain report by %s', async (door, sid) => {
  const id = await asked('Onion bed', sid), item = askItem(await getTask(id))!.id
  const until = new Date(Date.now() + 3_600_000).toISOString()
  expect((await post(`/tasks/${id}/actions/${encodeURIComponent(item)}/snooze`, 'PUT', { until })).status).toBe(200)
  await derive(id)
  const before = await getTask(id), at = (t: Task) => [t.user_status?.state, t.user_status?.actions?.map((a) => [a.kind, a.snoozedUntil])]
  expect(before.user_status?.state).not.toBe('needs')
  if (door === 'task_report_set') expect((await report(id, sid, { state: 'working', next: 'I water.' })).body.ask_kept).toBeTruthy()
  else { scripted(sid, ['FOR_USER_STATE: working', 'FOR_USER_ASK: none', 'FOR_USER_NOW: Watered.']); expect(await askStatus(id, sid, Date.now() + 5_000)).toBe(true) }
  await derive(id)
  expect(at(await getTask(id))).toEqual(at(before))
  // He brings it back by the item he sees now.
  const now = askItem(await getTask(id))!.id
  expect((await post(`/tasks/${id}/actions/${encodeURIComponent(now)}/snooze`, 'PUT', { until: null })).status).toBe(200)
  await derive(id)
  expect((await getTask(id)).user_status).toMatchObject({ state: 'needs', ask: ASK })
  // Asked open still, the next task's same question would be folded into it.
  await updateTask(id, { phase: 'COMPLETE' }, { source: 'api' })
}, 60_000)

it('his own close of its card ends it', async () => {
  const sid = 'kept-close-1', id = await asked('Carrot bed', sid, { threads_on: true }), card = await cardOf(id)
  await patchThread(id, card.id, { close: 'dropped' }, 'human')
  expect((await report(id, sid, { state: 'working' })).body.ask_kept).toBeUndefined()
  await derive(id)
  const task = await getTask(id)
  expect([task.status_report?.ask, task.status_report?.last_ask?.over?.why, task.user_status?.state === 'needs']).toEqual([undefined, 'You closed its card.', false])
}, 60_000)

/** The task's row as he reads it: whether it asks him, and what its report says of the question. */
const rowOf = async (id: string) => {
  const t = await getTask(id)
  return { asks: t.user_status?.state === 'needs', report: t.status_report?.ask, over: t.status_report?.last_ask?.over?.why }
}

it('he closes the only card of the question: the row stops asking at once, with no report of the task, and asks again once he opens it', async () => {
  const sid = 'kept-shut-1'
  const id = await asked('Beet bed', sid, { threads_on: true }), card = await cardOf(id)
  expect(await rowOf(id)).toMatchObject({ asks: true, report: ASK })
  expect((await post(`/tasks/${id}/threads/${card.id}`, 'PATCH', { close: 'dropped' })).status).toBe(200)
  await vi.waitFor(async () => expect(await rowOf(id)).toMatchObject({ asks: false, report: undefined }), { timeout: 5_000 })
  const shut = await getTask(id)
  expect([shut.status_report?.last_ask?.over?.why, (await readThreads(id)).threads.filter((t) => !t.closed).length]).toEqual(['You closed its card.', 0])
  // He opens it again: the question as it was, choices and all, on the row and on that card.
  expect((await post(`/tasks/${id}/threads/${card.id}`, 'PATCH', { reopen: true })).status).toBe(200)
  await vi.waitFor(async () => expect(await rowOf(id)).toMatchObject({ asks: true, report: ASK, over: undefined }), { timeout: 5_000 })
  await derive(id)
  expect((await getTask(id)).status_report).toMatchObject({ ask_id: shut.status_report!.last_ask!.id, ask_options: [{ label: 'This week' }, { label: 'Next week' }], ask_more: MORE })
  expect((await readThreads(id)).threads.filter((t) => !t.closed).map((t) => [t.id, t.reportAsk?.id])).toEqual([[card.id, shut.status_report!.last_ask!.id]])
}, 60_000)

it.each([
  ['closes its card, and opens it again', 'kept-long-1', { close: 'dropped' }, { reopen: true }],
  ['marks its card done, and opens it again', 'kept-long-2', { close: 'acked' }, { reopen: true }],
])('a question that waited on him for three weeks: he %s, with reports in between, and he is asked again', async (_what, sid, ends, back) => {
  const id = await asked(`Leek bed ${sid}`, sid, { threads_on: true }), card = await cardOf(id), weeks = ago(21 * 24 * 60)
  const was = (await getTask(id)).status_report!
  await updateTaskRaw(id, { status_report: { ...was, at: weeks, turn_ended_at: weeks, needs_since: weeks, ask_since: weeks } } as never, { source: 'test' })
  await derive(id)
  // It still waits, whatever its age.
  expect(await rowOf(id)).toMatchObject({ asks: true, report: ASK })
  expect((await post(`/tasks/${id}/threads/${card.id}`, 'PATCH', ends)).status).toBe(200)
  await vi.waitFor(async () => expect(await rowOf(id)).toMatchObject({ asks: false, report: undefined }), { timeout: 5_000 })
  for (let n = 0; n < 2; n++) expect((await report(id, sid, { state: 'working' })).status).toBe(200)
  expect((await post(`/tasks/${id}/threads/${card.id}`, 'PATCH', back)).status).toBe(200)
  await vi.waitFor(async () => expect(await rowOf(id)).toMatchObject({ asks: true, report: ASK }), { timeout: 5_000 })
}, 60_000)

it.each([
  ['in the chat', 'kept-shut-3', false, false], ['on another card', 'kept-shut-4', true, false], ['on another card, and it reports since', 'kept-shut-5', true, true],
])('its session closes the card quoting what he wrote %s, and he opens it again: he is asked again', async (_where, sid, onCard, reports) => {
  const id = await asked(`Sorrel bed ${sid}`, sid, { threads_on: true }), card = await cardOf(id), words = 'Close the bed card for now, please.'
  const other = onCard ? (await post(`/tasks/${id}/threads/open`, 'POST', { title: 'Seed order sent', text: 'The seed came up.', reply: 'It comes on Friday.', from: 'node', state: 'answered' }, sid)).body.thread?.id : undefined
  if (onCard) expect(other).toMatch(/^th-/)
  // Sent as his page sends it, so the task's session has it as his newest word: it is no answer to the question.
  const sent = await fetch(`${base}/api/v1/${other ? `tasks/${id}/threads` : `sessions/${sid}/messages`}`, { method: 'POST', headers: { 'content-type': 'application/json', 'user-agent': BROWSER }, body: JSON.stringify({ text: words, ...(other ? { thread: other } : {}) }) })
  expect(sent.status, await sent.text()).toBeLessThan(300)
  // As the send to a live session stamps it.
  if (onCard) await updateSessionRecord(sid, { humanInputAt: new Date().toISOString() } as never)
  await vi.waitFor(async () => expect(Date.parse((await getSessionByClaudeId(sid))!.humanInputAt ?? '')).toBeGreaterThan(Date.now() - 60_000), { timeout: 5_000 })
  const closed = await post(`/tasks/${id}/threads/${card.id}`, 'PATCH', { close: 'dropped', why: 'You asked to close it.', user_words: words }, sid)
  expect(closed.status, JSON.stringify(closed.body)).toBe(200)
  await vi.waitFor(async () => expect(await rowOf(id)).toMatchObject({ asks: false, report: undefined }), { timeout: 5_000 })
  if (reports) expect((await report(id, sid, { state: 'working' })).status).toBe(200)
  expect((await post(`/tasks/${id}/threads/${card.id}`, 'PATCH', { reopen: true })).status).toBe(200)
  await vi.waitFor(async () => expect(await rowOf(id)).toMatchObject({ asks: true, report: ASK }), { timeout: 5_000 })
  await derive(id)
  expect(await rowOf(id)).toMatchObject({ asks: true })
  expect(asAsked(withHeldAsk(await getTask(id) as never, (await readThreads(id)).threads).find((t) => t.id === card.id) as never)).toMatchObject({ state: 'needs', ask: ASK })
  // What he writes from then on is read as before.
  expect((await report(id, sid, { state: 'working' })).body.ask_kept).toBeTruthy()
}, 60_000)

it.each([
  ['no card shows questions', 'kept-shut-4', { one: false, runs: false, stays: true }],
  ['a turn runs that is no answer of his, so the card shows the question still', 'kept-shut-5', { one: true, runs: true, stays: false }],
  ['the card shows the question', 'kept-shut-6', { one: true, runs: false, stays: false }],
])('he closes a card of something else that keeps the place of the question while %s: only what that card showed him is over', async (_when, sid, { one, runs, stays }) => {
  await setFlag(false)
  const oneCard = async (on: boolean) => { await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_one_card: on } }) }); await vi.waitFor(() => expect(oneCardNow()).toBe(on), { timeout: 5000 }) }
  await oneCard(one)
  try {
    const id = await taskWithSession(`Chard bed ${sid}`, sid, { threads_on: true })
    const opened = await post(`/tasks/${id}/threads/open`, 'POST', { title: 'The gate latch', text: 'The latch came loose.', reply: 'It is tight again.', from: 'task', state: 'answered' }, sid)
    expect(opened.status, JSON.stringify(opened.body)).toBe(201)
    const card = opened.body.thread.id as string
    scripted(sid, ASK_LINES)
    expect(await askStatus(id, sid, Date.now() - 1_000)).toBe(true)
    await derive(id)
    expect((await readThreads(id)).threads.find((t) => t.id === card)?.reportAsk, 'the place is kept on it').toBeDefined()
    if (runs) {
      await updateSessionRecord(sid, { process_status: 'running', provider: 'sdk' } as never)
      await derive(id)
      expect((await getTask(id)).user_status?.state).toBe('working')
    }
    expect((await post(`/tasks/${id}/threads/${card}`, 'PATCH', { close: 'acked' })).status).toBe(200)
    await updateSessionRecord(sid, { process_status: 'stopped' })
    if (!stays) await vi.waitFor(async () => expect((await getTask(id)).status_report?.ask).toBeUndefined(), { timeout: 5_000 })
    await derive(id)
    expect((await getTask(id)).status_report?.ask).toBe(stays ? ASK : undefined)
    expect((await report(id, sid, { state: 'working', next: 'I water.' })).status).toBe(200)
    await derive(id)
    expect(await rowOf(id)).toMatchObject({ asks: stays, report: stays ? ASK : undefined })
  } finally { await oneCard(false); await setFlag(true) }
}, 60_000)

it('the task\'s own session closes the card with no word of his: the question stays with him', async () => {
  const sid = 'kept-shut-2', id = await asked('Leek bed', sid, { threads_on: true }), card = await cardOf(id)
  await patchThread(id, card.id, { close: 'dropped', why: 'Tidied.' }, `task:${id}`)
  await derive(id)
  expect(await rowOf(id)).toMatchObject({ asks: true, report: ASK })
}, 60_000)

it('the row says since when it is asked: later once it is asked anew in the same words, and the same while it only waits', async () => {
  const sid = 'kept-anew-1', id = await asked('Kale bed', sid, { threads_on: true }), since = async () => askItem(await getTask(id))?.since
  const first = (await getTask(id)).status_report!, began = await since()
  expect(began).toBeTruthy()
  await report(id, sid, { state: 'working', next: 'I water.' })
  await derive(id)
  expect(await since()).toBe(began)
  await patchThread(id, (await cardOf(id)).id, { close: 'dropped' }, 'human')
  await vi.waitFor(async () => expect((await rowOf(id)).asks).toBe(false), { timeout: 5_000 })
  const again = await report(id, sid, { state: 'needs', ask: ASK, ask_id: first.ask_id, ask_kind: 'single', ask_options: ['This week', 'Next week'], ask_more: MORE, user_kind: 'user_own', user_kind_why: 'It is his own garden plan' })
  expect(again.status, JSON.stringify(again.body)).toBe(200)
  await derive(id)
  expect(askItem(await getTask(id))).toMatchObject({ summary: ASK })
  expect((await since())! > began!).toBe(true)
}, 60_000)

// 2026-12-26, live for hours: the kept question made the task's status Needs you, and its lead was told of neither.
it.each([
  ['waiting on its lead, by task_report_set', 'kept-lead-1', { state: 'waiting', waiting_kind: 'lead', waiting_on: 'the lead, to merge the fence change' }],
  ['waiting on its lead, at the turn\'s end', 'kept-lead-2', ['FOR_USER_STATE: waiting', 'FOR_USER_ASK: none', 'FOR_USER_WAITING_ON: lead: to merge the fence change']],
  ['done, at the turn\'s end', 'kept-lead-3', ['FOR_USER_STATE: done', 'FOR_USER_ASK: none']],
])('a task with a question open that is %s reaches its lead', async (_what, sid, says) => {
  const id = await asked('Fence', sid)
  if (Array.isArray(says)) { scripted(sid, says); expect(await askStatus(id, sid, Date.now() + 5_000)).toBe(true) } else expect((await report(id, sid, says)).status).toBe(200)
  await derive(id)
  const task = await getTask(id)
  expect(waitsOnLead(task, leadId), JSON.stringify([task.phase, task.status_report, task.user_status])).toBe(true)
  // His Needs you still shows the question.
  expect(task.user_status).toMatchObject({ state: 'needs', ask: ASK, work: { state: 'waiting', kind: 'lead' } })
  // Asked open still, the next task's same question would be folded into it.
  await updateTask(id, { phase: 'COMPLETE' }, { source: 'api' })
}, 60_000)

it('a new question waits beside it, each on its card; a completed task has nothing to ask, and its card says so', async () => {
  const sid = 'kept-done-1', id = await asked('Herb bed', sid), first = await cardOf(id)
  // One that keeps no Threads asks the older one over the chat (question-by-its-id.test.ts).
  await updateTaskRaw(id, { threads_on: true } as never, { source: 'test' })
  const next = await report(id, sid, { state: 'needs', ask: 'Which of the two fences do you want painted green?', ask_id: 'new', user_kind: 'user_own', user_kind_why: 'it is his own garden' })
  expect(next.status, JSON.stringify(next.body)).toBe(200)
  await derive(id)
  let all: OrgThread[] = []
  // The new question's card is opened after the status pass, which does not wait for it.
  await vi.waitFor(async () => { all = (await readThreads(id)).threads; expect(all).toHaveLength(2) }, { timeout: 10_000 })
  expect(all.find((t) => t.id === first.id)).toMatchObject({ state: 'needs', ask: ASK })
  expect(all.find((t) => t.id === first.id)!.closed).toBeUndefined()
  const second = all.find((t) => t.id !== first.id)!
  expect([second.closed, !!second.reportAsk]).toEqual([undefined, true])
  const before = await getTask(id)
  await updateTask(id, { phase: 'COMPLETE' }, { source: 'api' })
  const ended = async () => {
    all = (await readThreads(id)).threads
    expect(all.find((t) => t.id === second.id)!.closed).toMatchObject({ by: 'agent', why: 'Its task was completed.' })
  }
  await vi.waitFor(ended, { timeout: 40_000 })
  // A writer that read the task before it was completed places the question late: it stays ended, whichever writer it is.
  const placed = second.reportAsk!, scope = askScopeOf(before, before.status_report), ask = { id: placed.id, ask: placed.ask! }
  for (const late of [
    () => keepAskOnThread(before),
    () => placeTaskAsk(id, ask, scope),
    () => writeOwnThreads(id, () => ({ writes: [], opens: [] }), `task:${id}`, { ask, scope }),
    // Its report asks nothing any more by then.
    async () => { await updateTaskRaw(id, { status_report: { ...before.status_report!, ask: undefined, ask_id: undefined } } as never, { source: 'test' }); await placeTaskAsk(id, ask, scope) },
  ]) {
    await late()
    await ended()
  }
}, 60_000)

it('on a card of the task\'s own that only showed the question, the card stays and says why it is asked no more', async () => {
  const sid = 'kept-card-1'
  const id = await taskWithSession('Rose bed', sid, { threads_on: true })
  const { thread } = await fileThreadMessage(id, { text: 'How do the roses do?', via: 'chat', at: ago(20) })
  scripted(sid, [...ASK_LINES, `FOR_USER_ASK_THREAD: ${thread.id}`])
  expect(await askStatus(id, sid, Date.now() - 5_000)).toBe(true)
  await derive(id)
  const holds = (await readThreads(id)).threads.find((t) => t.reportAsk)!
  expect([holds.id, !!holds.askThread]).toEqual([thread.id, false])
  expect((await report(id, sid, { state: 'working', close_why: 'The roses were planted by the neighbour.' })).status).toBe(200)
  await derive(id)
  const after = (await readThreads(id)).threads.find((t) => t.id === thread.id)!
  expect([after.closed, after.reportAsk]).toEqual([undefined, undefined])
  const said = after.messages.flatMap((m) => ((m as { replies?: Array<{ text: string; acted?: { how: string } }> }).replies ?? [])).find((r) => r.text.includes('The roses were planted by the neighbour.'))
  expect(said).toMatchObject({ text: `${ASK}\n\nNo longer asked: The roses were planted by the neighbour.`, acted: { how: 'done' } })
}, 60_000)
