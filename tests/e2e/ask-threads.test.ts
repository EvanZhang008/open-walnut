/**
 * A task's question is a thread (experiment ask_threads, src/core/org/ask-threads.ts: every
 * question a task has for the user is filed on one of its own threads), on a real server
 * with only the Claude CLI faked (its turns never run; its status answers are scripted):
 *
 *   1. a task with Threads off reports an ask: one thread is opened for it, GET lists only that one
 *      (never its older hidden thread), the task's status stays `source: 'session'` with its `ask`
 *      item naming the thread and its options intact; every other thread route still refuses;
 *   2. an older phone's answer (`Answer to "<ask>": <words>`, no threadId) reaches the session, is
 *      filed on that thread, the ask stops standing and the thread no longer reads needs; a newer
 *      report that asks nothing closes the thread;
 *   3. answers_ask from its lead settles the ask, and the thread reads as stored;
 *   4. a task that keeps Threads with two open threads and an ask neither takes: one new thread,
 *      which its status question lists;
 *   5. a task with Threads off opens a thread itself only for a decision (thread_create, state
 *      needs): stored as its report ask, its thread opened; any other state 409;
 *   6. a COMPLETE task: the report doors refuse, nothing opens;
 *   7. conversion: asks stored with the experiment off are placed within one pass when it is turned
 *      on (words and options unchanged); turned off again, the tasks read as before it was ever on,
 *      and the routes refuse again.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { choiceOptions, reportAskOptions } from '../helpers/choice-card.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-ask-threads-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { askStatus, settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { syncUserStatuses, settleUserStatusSync } from '../../src/core/user-status-sync.js'
import { setAnswerBeforeAsk } from '../../src/core/org/answer-before-ask-switch.js'
import { askThreadsNow } from '../../src/core/org/keeps-threads.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { getQueue } from '../../src/core/session-message-queue.js'
import { threadQuestionFor } from '../../src/core/sessions/status-thread-question.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Task } from '../../src/core/types.js'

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
async function get(p: string): Promise<{ status: number; body: Record<string, any> }> {
  const res = await fetch(`${base}/api/v1${p}`)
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
  for (const sid of ['ask-thread-off-1', 'ask-thread-keep-1']) await settleStatusQuestion(sid, 10_000).catch(() => {})
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a task with Threads off asks him something', () => {
  const SID = 'ask-thread-off-1'
  let id = ''
  let threadId = ''
  const OLD = 'th-01d01d01'

  it('one thread opens for it; GET lists only that one; the status keeps its own ask with the thread named', async () => {
    id = await taskWithSession('Tomato bed', SID, { threads_on: false })
    // A thread from when its Threads were on: kept, and hidden.
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fs.mkdir(dir, { recursive: true })
    await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ version: 1, taskId: id, threads: [{ id: OLD, title: 'Compost bins', state: 'answered', createdAt: ago(90), updatedAt: ago(80), messages: [{ id: 'tm-01d01d01', at: ago(90), text: 'Where do the compost bins go?', via: 'chat' }] }] }))
    scripted(SID, ASK_LINES)
    expect(await askStatus(id, SID, Date.now())).toBe(true)
    const report = (await getTask(id)).status_report!
    expect(report).toMatchObject({ state: 'needs', ask: ASK })
    const stored = (await readThreads(id)).threads
    expect(stored).toHaveLength(2)
    const opened = stored.find((t) => t.id !== OLD)!
    threadId = opened.id
    expect(opened).toMatchObject({ title: ASK, state: 'pending', askThread: { id: report.ask_id }, reportAsk: { id: report.ask_id }, opener: { text: MORE } })
    expect(stored.filter((t) => t.state === 'needs')).toEqual([])

    await derive(id)
    await derive(id)
    const task = await getTask(id)
    expect(task.user_status).toMatchObject({ state: 'needs', source: 'session' })
    expect(askItem(task)).toMatchObject({ id: report.ask_id, summary: ASK, threadId })
    expect(askItem(task)?.options?.map((o) => o.label)).toEqual(['This week', 'Next week'])
    // Its threads count nowhere: no Needs you of its own threads.
    expect(task.user_status?.threads).toBeUndefined()

    const list = await get(`/tasks/${id}/threads`)
    expect(list.status).toBe(200)
    expect(list.body.threads.map((t: OrgThread) => t.id)).toEqual([threadId])
    expect(list.body.threads[0]).toMatchObject({ state: 'needs', heldAsk: { id: report.ask_id, ask: ASK } })
    expect((await get(`/tasks/${id}/threads/${threadId}`)).status).toBe(200)
  })

  it('every other thread route still refuses it', async () => {
    expect((await get(`/tasks/${id}/threads/${OLD}`)).status).toBe(409)
    expect((await post(`/tasks/${id}/threads`, 'POST', { text: 'A plain note' })).status).toBe(409)
    expect((await post(`/tasks/${id}/threads`, 'POST', { text: 'On the old one', thread: OLD })).status).toBe(409)
    expect((await post(`/tasks/${id}/threads/${threadId}`, 'PATCH', { snooze: ago(-60) })).status).toBe(409)
    expect((await post(`/tasks/${id}/threads/${threadId}/move`, 'POST', { to: leadId })).status).toBe(409)
  })

  it('an older phone\'s answer: the session gets it, it is filed on the thread, the ask stops and the card folds', async () => {
    // He answers ten minutes after the ask (the report's clock, as a real turn end's).
    const was = (await getTask(id)).status_report!
    await updateTaskRaw(id, { status_report: { ...was, at: ago(10), turn_ended_at: ago(10) } } as never, { source: 'test' })
    const words = `Answer to "${ASK}": This week`
    const sent = await post(`/sessions/${SID}/messages`, 'POST', { text: words })
    expect(sent.status, JSON.stringify(sent.body)).toBe(202)
    expect((await getQueue(SID)).some((m) => m.message.includes('This week'))).toBe(true)
    await vi.waitFor(async () => expect((await readThreads(id)).threads.find((t) => t.id === threadId)?.messages.map((m) => m.text)).toEqual([words]), { timeout: 5000 })
    // The thread no longer reads needs, and the item no longer names it: until his turn starts the
    // row shows the task's own ask as before, never both and never nothing.
    await derive(id)
    const read = (await get(`/tasks/${id}/threads`)).body.threads.find((t: OrgThread) => t.id === threadId)
    expect(read.state).not.toBe('needs')
    expect(read.heldAsk).toBeUndefined()
    expect(askItem(await getTask(id))?.threadId).toBeUndefined()
    // His send starts the session's turn (the runner is faked here): the ask stops standing.
    await updateTask(id, { phase: 'IN_PROGRESS' })
    await derive(id)
    expect((await getTask(id)).user_status?.state).not.toBe('needs')
    // His plain chat words stay unfiled.
    expect((await post(`/sessions/${SID}/messages`, 'POST', { text: 'Thanks, and water them too' })).status).toBe(202)
    await new Promise((r) => setTimeout(r, 300))
    expect((await readThreads(id)).threads.find((t) => t.id === threadId)?.messages).toHaveLength(1)
  })

  it('a newer report that asks nothing closes the thread', async () => {
    scripted(SID, ['FOR_USER_STATE: working', 'FOR_USER_NOW: Planting the tomatoes this week.', 'FOR_USER_NEXT: I water them after.'])
    expect(await askStatus(id, SID, Date.now() + 1000)).toBe(true)
    const t = (await readThreads(id)).threads.find((x) => x.id === threadId)!
    expect(t.closed).toMatchObject({ how: 'dropped' })
    expect(t.reportAsk).toBeUndefined()
    // The old hidden thread is untouched.
    expect((await readThreads(id)).threads.find((x) => x.id === OLD)?.closed).toBeUndefined()
  })
})

describe('answers_ask from its lead', () => {
  it('settles the ask, and the thread reads as stored', async () => {
    const sid = 'ask-thread-off-2'
    const id = await taskWithSession('Bean trellis', sid, { threads_on: false })
    const set = await post(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask: 'Bamboo or metal for the bean trellis?', ask_more: 'Bamboo is cheaper and lasts two seasons; metal lasts ten years. I recommend bamboo for this year.', ask_kind: 'single', ask_options: reportAskOptions('Bamboo', 'Metal'), user_kind: 'user_own', user_kind_why: 'It is his own garden' }, sid)
    expect(set.status, JSON.stringify(set.body)).toBe(200)
    await derive(id)
    await vi.waitFor(async () => expect((await readThreads(id)).threads.filter((t) => t.askThread)).toHaveLength(1), { timeout: 5000 })
    await derive(id)
    const thread = (await readThreads(id)).threads.find((t) => t.askThread)!
    await vi.waitFor(async () => { await derive(id); expect(askItem(await getTask(id))?.threadId).toBe(thread.id) }, { timeout: 8000 })
    const r = await fetch(`${base}/api/v1/messages`, { method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': LEAD_SID }, body: JSON.stringify({ to: id, title: 'Decided for the user', text: 'Bamboo.', answers_ask: true, expect_reply: false }) })
    expect(r.status, await r.clone().text()).toBe(202)
    await derive(id)
    expect((await getTask(id)).user_status?.state).not.toBe('needs')
    const read = (await get(`/tasks/${id}/threads`)).body.threads.find((t: OrgThread) => t.id === thread.id)
    expect(read).toMatchObject({ state: 'pending' })
    expect(read.heldAsk).toBeUndefined()
  })
})

describe('threads_answer_before_ask: his words on the card of a task with Threads off', () => {
  /** The note names the decision his words ended, by its words and its id, and says that no option was chosen (thread-capture.ts endedWords). */
  const RULE = (ask: string) => new RegExp(`His words ended the question you had waiting on him, no option chosen: "${ask.replace(/[?.]/g, '\\$&')}" \\(ask-[\\w-]+\\)\\. Answer each thing he says first`)
  it('a question back tells the session it is answered first; a pick says nothing more', async () => {
    setAnswerBeforeAsk(true)
    try {
      for (const [i, words, told, pick] of [[1, 'How long do they flower?', true], [2, 'Front bed', false], [3, 'Back bed\n\nplant them this week', false, 'Back bed'], [4, 'Back bed\n\nis too wet for them', true]] as const) {
        const sid = `ask-thread-ended-${i}`
        const ask = ['Which bed gets the tulips?', 'Where does the lavender hedge go?', 'Where do we stack the firewood?', 'Where do the tomatoes go?'][i - 1]!
        const id = await taskWithSession(`Tulip beds ${i}`, sid)
        const set = await post(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask, ask_kind: 'single', ask_options: reportAskOptions('Front bed', 'Back bed'), user_kind: 'user_own', user_kind_why: 'it is his own garden plan' }, sid)
        expect(set.status, JSON.stringify(set.body)).toBe(200)
        await derive(id)
        const card = await vi.waitFor(async () => { const t = (await readThreads(id)).threads.find((t) => t.askThread); expect(t?.reportAsk).toBeTruthy(); return t! }, { timeout: 5000 })
        // A press names its option, so the line under it is what he added; the same shape typed is a sentence of his, and chooses nothing.
        const press = pick ? { threadId: card.id, threadAsk: card.reportAsk!.id, threadPick: pick } : {}
        expect((await post(`/sessions/${sid}/messages`, 'POST', { text: `Answer to "${ask}": ${words}`, ...press })).status).toBe(202)
        const sent = (await getQueue(sid)).map((m) => m.message).join('\n')
        expect(sent).toContain(words.split('\n')[0])
        expect([RULE(ask).test(sent), sent.includes('His words ended')]).toEqual([told, told])
      }
    } finally { setAnswerBeforeAsk(false) }
  })
})

describe('a task that keeps Threads, with two open threads neither taking the ask', () => {
  it('gets one new thread, and its status question lists it', async () => {
    const sid = 'ask-thread-keep-1'
    const id = await taskWithSession('Herb garden', sid, { threads_on: true })
    const opener = (text: string, min: number) => ({ text, at: ago(min), from: 'node', by: `task:${id}` })
    const dir = path.join(WALNUT_HOME, 'org', 'threads')
    await fs.writeFile(path.join(dir, `${id}.json`), JSON.stringify({ version: 1, taskId: id, threads: [
      { id: 'th-4e4b0001', title: 'Basil', titled: true, state: 'answered', reply: 'Sown.', createdAt: ago(60), updatedAt: ago(50), messages: [], opener: opener('Basil sowing', 60) },
      { id: 'th-4e4b0002', title: 'Mint', titled: true, state: 'answered', reply: 'Potted.', createdAt: ago(55), updatedAt: ago(45), messages: [], opener: opener('Mint pots', 55) },
    ] }))
    const set = await post(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask: 'Which shelf for the herb trays?', ask_more: 'The top shelf gets more sun.', ask_kind: 'single', ask_options: reportAskOptions('Top shelf', 'Lower shelf'), user_kind: 'user_own', user_kind_why: 'It is his own greenhouse' }, sid)
    expect(set.status, JSON.stringify(set.body)).toBe(200)
    await derive(id)
    await vi.waitFor(async () => expect((await readThreads(id)).threads).toHaveLength(3), { timeout: 5000 })
    const opened = (await readThreads(id)).threads.find((t) => t.askThread)!
    expect(opened).toMatchObject({ title: 'Which shelf for the herb trays?', state: 'pending', opener: { text: 'The top shelf gets more sun.' } })
    const { block } = await threadQuestionFor(await getTask(id))
    expect(block).toContain('Which shelf for the herb trays?')
    // A second derive opens no second thread.
    await derive(id)
    expect((await readThreads(id)).threads.filter((t) => t.askThread)).toHaveLength(1)
  })
})

describe('a task with Threads off opens a thread itself', () => {
  it('state needs: stored as its own report ask, and its thread opened; any other state 409', async () => {
    const sid = 'ask-thread-off-3'
    const id = await taskWithSession('Pumpkin patch', sid, { threads_on: false })
    const other = await post(`/tasks/${id}/threads/open`, 'POST', { title: 'Pumpkins are in', text: 'All planted.', reply: 'All planted.', from: 'node', state: 'answered' }, sid)
    expect(other.status).toBe(409)
    expect(other.body.error?.message ?? JSON.stringify(other.body)).toMatch(/only for a decision the user must make/)
    // No state at all is no question of his either: only an explicit needs becomes its report ask.
    const unstated = await post(`/tasks/${id}/threads/open`, 'POST', {
      title: 'Which pumpkin variety?', text: 'Two seed packets are left.', from: 'node', user_kind: 'user_own', user_kind_why: 'It is his own patch', options: [{ label: 'Go ahead' }, { label: 'Hold it' }]
    }, sid)
    expect(unstated.status).toBe(409)
    expect(unstated.body.error?.message ?? JSON.stringify(unstated.body)).toMatch(/only for a decision the user must make/)
    expect((await getTask(id)).status_report?.state).not.toBe('needs')
    const opened = await post(`/tasks/${id}/threads/open`, 'POST', {
      title: 'Which pumpkin variety?', text: 'Two seed packets are left.', reply: 'I recommend the smaller one: it ripens sooner.', from: 'node', state: 'needs',
      options: choiceOptions('Small sugar', 'Giant'), user_kind: 'user_own', user_kind_why: 'It is his own patch',
    }, sid)
    expect(opened.status, JSON.stringify(opened.body)).toBe(201)
    const task = await getTask(id)
    expect(task.status_report).toMatchObject({ state: 'needs', ask: 'Which pumpkin variety?', ask_more: 'I recommend the smaller one: it ripens sooner.', ask_by_self: true })
    expect(task.status_report?.ask_options?.map((o) => o.label)).toEqual(['Small sugar', 'Giant'])
    expect(opened.body.thread).toMatchObject({ title: 'Which pumpkin variety?', askThread: { id: task.status_report?.ask_id } })
    // Its user_kind rule still applies.
    const bare = await post(`/tasks/${id}/threads/open`, 'POST', { title: 'Water now?', text: 'Dry soil.', from: 'node', state: 'needs' }, sid)
    expect(bare.status).toBe(409)
  })
})

describe('a COMPLETE task', () => {
  it('the report doors refuse, nothing opens', async () => {
    const sid = 'ask-thread-done-1'
    const id = await taskWithSession('Harvested squash', sid, { threads_on: false })
    await updateTaskRaw(id, { phase: 'COMPLETE' } as never, { source: 'test' })
    expect((await post(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask: 'Store the squash in the shed?', user_kind: 'user_own', user_kind_why: 'His shed' }, sid)).status).toBe(409)
    scripted(sid, ASK_LINES)
    expect(await askStatus(id, sid, Date.now())).toBe(false)
    expect((await post(`/tasks/${id}/threads/open`, 'POST', { title: 'Store it?', text: 'In the shed.', from: 'node', user_kind: 'user_own', user_kind_why: 'His shed', options: [{ label: 'Go ahead' }, { label: 'Hold it' }] }, sid)).status).toBe(409)
    expect((await readThreads(id)).threads).toEqual([])
  })
})

describe('conversion when the experiment is turned on, and back off', () => {
  it('waiting asks are placed in one pass, words and options unchanged; off again reads as before', async () => {
    await setFlag(false)
    const ids: string[] = []
    for (const [n, title] of [[1, 'Onion rows'], [2, 'Carrot rows']] as const) {
      const sid = `ask-thread-conv-${n}`
      const id = await taskWithSession(title, sid, n === 1 ? { threads_on: false } : {})
      const set = await post(`/tasks/${id}/report`, 'PUT', { state: 'needs', ask: `${title}: one or two?`, ask_more: 'One row leaves room for the path; two rows double the crop. I recommend two rows.', ask_kind: 'single', ask_options: reportAskOptions('Two', 'One'), user_kind: 'user_own', user_kind_why: 'His own beds' }, sid)
      expect(set.status, JSON.stringify(set.body)).toBe(200)
      ids.push(id)
    }
    await derive(...ids)
    const before = await Promise.all(ids.map((id) => getTask(id)))
    for (const t of before) expect(askItem(t)).toBeTruthy()
    for (const id of ids) expect((await readThreads(id)).threads).toEqual([])
    expect((await get(`/tasks/${ids[0]}/threads`)).status).toBe(409)

    await setFlag(true)
    await derive(...ids)
    await vi.waitFor(async () => { for (const id of ids) expect((await readThreads(id)).threads.filter((t) => t.reportAsk)).toHaveLength(1) }, { timeout: 5000 })
    // Each ask names its thread once a pass over the task has read the thread just placed.
    await vi.waitFor(async () => { await derive(...ids); for (const id of ids) expect(askItem(await getTask(id))?.threadId).toBeTruthy() }, { timeout: 8000 })
    for (const [i, id] of ids.entries()) {
      const t = await getTask(id)
      const item = askItem(t)!
      const thread = (await readThreads(id)).threads[0]
      expect(item.threadId).toBe(thread.id)
      const { threadId: _t, ...rest } = item
      expect(rest).toEqual(askItem(before[i]))
      expect(thread.title).toBe(askItem(before[i])!.summary)
    }
    expect((await get(`/tasks/${ids[0]}/threads`)).status).toBe(200)
    const opened = (await readThreads(ids[0])).threads[0].id

    await setFlag(false)
    await derive(...ids)
    for (const [i, id] of ids.entries()) {
      const { checkedAt: _a, ...now } = (await getTask(id)).user_status!
      const { checkedAt: _b, ...was } = before[i].user_status!
      expect(now).toEqual(was)
    }
    expect((await get(`/tasks/${ids[0]}/threads`)).status).toBe(409)
    expect((await get(`/tasks/${ids[0]}/threads/${opened}`)).status).toBe(409)
  })
})
