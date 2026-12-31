/**
 * What makes a message of his come back as one line after a compaction, on a real server through the real
 * routes (src/core/sessions/settled-asks.ts): every record here is made by the act itself, never written
 * by hand. A message still in force given as a line loses his words, so each act that is not his, or that
 * settles nothing, is here beside the ones that do.
 *
 *   a. he completes the task, then writes again and it reopens: what he wrote before comes whole, though it
 *      was closed with the task; while the task was complete it was a line;
 *   b. a session's own ack_answer on the result, let through by a later message of his elsewhere: whole;
 *   c. his own press of Acknowledge on that result: a line, whose call reads it whole;
 *   d. a decision the task then asks on that card: whole again;
 *   e. his own close of a thread: a line; a session's close that quotes him: whole;
 *   f. two compactions in a row: what the first gave whole and is answered is a line in the second, which is
 *      shorter; his unanswered message is whole in both; he writes on that thread again, and it is whole.
 *   g. the task sends his words on to another task: whole, then a line that names it while it works; a message the
 *      card only lists that task for stays whole; that task completes with no answer: whole again.
 * Only the Claude CLI is faked (no CLI runs: the messages wait in the queue). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { reportAskOptions } from '../helpers/choice-card.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-user-words-settled-e2e'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask, getTask } from '../../src/core/task-manager.js'
import { createSessionRecord, getSessionByClaudeId, updateSessionRecord } from '../../src/core/session-tracker.js'
import { applyOwedAnswer, readUserAsks } from '../../src/core/sessions/user-asks.js'
import { readThreads, setThreadAnswers, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { oneCardNow } from '../../src/core/org/one-card.js'
import { requestResponseNow } from '../../src/core/org/request-response-switch.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { threadsOnNow } from '../../src/core/org/keeps-threads.js'

let base = ''
let n = 0
const RESULT = 'Done: six of them stand along the wall, watered in, and the gate is free.'
const design = (what: string): string => `The plan for the ${what}: ${'keep the old hose, plant along the wall and leave the gate free. '.repeat(6)}Never cut the ${what} before June.`

async function call(p: string, method: string, body?: unknown, sid?: string): Promise<Record<string, any>> {
  const res = await fetch(`${base}${p}`, { method, headers: { 'content-type': 'application/json', ...(sid ? { 'x-walnut-caller-sid': sid } : {}) }, ...(body === undefined ? {} : { body: JSON.stringify(body) }) })
  const text = await res.text()
  expect(res.ok, `${method} ${p}: ${res.status} ${text}`).toBe(true)
  return JSON.parse(text || '{}') as Record<string, any>
}

/** A task that keeps Threads, with its session. */
async function newTask(title: string): Promise<{ id: string; sid: string }> {
  const { id } = (await addTask({ title, project: 'Garden' })).task
  const sid = `aaaaaaaa-2222-4333-8444-${String(++n).padStart(12, '0')}`
  await createSessionRecord(sid, id, 'Garden', WALNUT_HOME)
  await updateSessionRecord(sid, { process_status: 'stopped' })
  await call(`/api/tasks/${id}`, 'PATCH', { threads_on: true })
  return { id, sid }
}
type Node = Awaited<ReturnType<typeof newTask>>

/** He writes in the task's chat (the phone's send), and both records of it are filed. */
async function hisMessage(t: Node, text: string): Promise<OrgThread> {
  await call(`/api/v1/sessions/${t.sid}/messages`, 'POST', { text })
  return vi.waitFor(async () => {
    expect((await readUserAsks(t.id)).asks.some((a) => a.text === text)).toBe(true)
    const held = (await readThreads(t.id)).threads.find((x) => x.messages.some((m) => m.text === text))
    expect(held).toBeTruthy()
    return held!
  }, { timeout: 10_000, interval: 50 })
}
/** The session's own verdict on his open messages, as at a turn's end. */
async function judged(t: Node, owed: string): Promise<void> {
  await applyOwedAnswer(t.id, (await readUserAsks(t.id)).asks.filter((a) => a.state === 'open').map((a) => a.id), `FOR_USER_OWED: ${owed}`)
}
/** More newer messages than always come whole; the session's verdict of each turn keeps only `owed` open. */
async function newerMessages(t: Node, owed = 'none'): Promise<void> {
  for (let i = 0; i < 16; i++) {
    await hisMessage(t, `Note ${++n}: water row ${i} of the ${t.id.slice(0, 4)} bed at noon, please.`)
    if (i % 5 === 4) await judged(t, owed)
  }
  await judged(t, owed)
}
const threadOf = async (t: Node, id: string): Promise<OrgThread> => (await readThreads(t.id)).threads.find((x) => x.id === id)!
/** The session answers the thread's message and says its result is in. */
async function answered(t: Node, thread: OrgThread, state = 'answered'): Promise<{ id: string; at: string }> {
  const m = thread.messages[0]!
  await setThreadAnswers(t.id, new Map([[m.id, { text: RESULT, at: new Date().toISOString() }]]))
  await call(`/api/v1/tasks/${t.id}/threads/${thread.id}`, 'PATCH', { state }, t.sid)
  return { id: m.id, at: (await threadOf(t, thread.id)).messages[0]!.answer!.at }
}
/** What the words' hooks give after a compaction, with his words last read back after all he wrote so far. */
async function wordsAfterCompaction(t: Node): Promise<string> {
  const at = new Date(Date.now() + 30 * 60_000).toISOString()
  const id = `c-${++n}`
  // Every message so far was given whole, on a matter that stood elsewhere: a line is then for what is over alone.
  const ids = Object.fromEntries((await readUserAsks(t.id)).asks.map((a) => [a.id, 'earlier']))
  await updateSessionRecord(t.sid, { lastCompactUuid: id, lastCompactAt: at, hintState: { sends: 1, told: { 'user-words': { send: 1, hash: 'words', at, compact: id, readBack: { sid: t.sid, ids } } } } } as never)
  const parts = await Promise.all([1, 2, 3].map((i) => call(`/api/v1/me/open?hook=compact&words_part=${i}&words_of=3`, 'GET', undefined, t.sid)))
  return parts.map((p) => p.text as string).join('\n\n')
}
/**
 * One compaction as the CLI runs it: the hooks ask, their answers leave the server, and the boundary is read.
 * Then it lies half an hour past everything he wrote so far, as the next compaction will find it.
 */
async function compaction(t: Node): Promise<string> {
  const id = `c-${++n}`
  const parts = await Promise.all([1, 2, 3].map((i) => call(`/api/v1/me/open?hook=compact&words_part=${i}&words_of=3`, 'GET', undefined, t.sid)))
  const told = await vi.waitFor(async () => {
    const got = (await getSessionByClaudeId(t.sid))!.hintState?.told['user-words']
    expect(got?.byHookAt && Date.now() - Date.parse(got.byHookAt) < 10_000, 'told by these hooks').toBe(true)
    return got!
  }, { timeout: 10_000, interval: 50 })
  const at = new Date(Date.now() + 30 * 60_000).toISOString()
  const { byHookAt: _now, prior: _prior, ...kept } = told
  const cur = (await getSessionByClaudeId(t.sid))!
  await updateSessionRecord(t.sid, { lastCompactUuid: id, lastCompactAt: at, hintState: { ...cur.hintState!, told: { ...cur.hintState!.told, 'user-words': { ...kept, at, compact: id } } } } as never)
  return parts.map((p) => p.text as string).filter(Boolean).join('\n\n')
}
const readCall = (text: string, words: string): string | undefined => text.split('\n').find((l) => l.startsWith('- ') && l.includes(words.slice(0, 40)))?.match(/open_items (\{.*\})$/)?.[1]
const settle = async (id: string): Promise<void> => { await settleUserStatusSync(); await syncUserStatuses(new Set([id])); await settleUserStatusSync() }

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  await call('/api/config', 'PUT', { experimental: { threads_requests: true, ack_means_known: true, threads_one_card: true, threads_request_response: true } })
  await vi.waitFor(() => expect([threadsOnNow(), oneCardNow(), requestResponseNow()]).toEqual([true, true, true]), { timeout: 10_000, interval: 50 })
}, 60_000)

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('after a compaction, a message of his', () => {
  it('closed with the task is a line while the task is complete, and whole once he wrote again and it reopened', { timeout: 120_000 }, async () => {
    const t = await newTask('Plant the hedge')
    await hisMessage(t, design('hedge'))
    await newerMessages(t, (await readUserAsks(t.id)).asks[0].id)
    await call(`/api/tasks/${t.id}/complete`, 'POST', {})
    await vi.waitFor(async () => expect((await readUserAsks(t.id)).asks.find((a) => a.text === design('hedge'))?.closedBy).toBe('complete'), { timeout: 10_000, interval: 50 })
    const done = await wordsAfterCompaction(t)
    expect(done).not.toContain(design('hedge'))
    expect(readCall(done, design('hedge'))).toBeTruthy()

    await hisMessage(t, 'Not done, go on.')
    await vi.waitFor(async () => expect(['IN_PROGRESS', 'NEED_ACTION'], 'open again').toContain((await getTask(t.id)).phase), { timeout: 10_000, interval: 50 })
    await newerMessages(t)
    expect((await readUserAsks(t.id)).asks.find((a) => a.text === design('hedge'))?.closedBy).toBe('complete')
    expect(await wordsAfterCompaction(t)).toContain(design('hedge'))
  })

  it('stays whole after a session read its result, is a line after his own press, and whole again while a decision is asked there', { timeout: 120_000 }, async () => {
    const t = await newTask('Prune the roses')
    const bySession = await hisMessage(t, design('roses'))
    const byHim = await hisMessage(t, design('tulips'))
    const read = await answered(t, bySession, 'working')
    const pressed = await answered(t, byHim)
    await newerMessages(t)
    const patch = (id: string, body: unknown, sid?: string) => call(`/api/v1/tasks/${t.id}/threads/${id}`, 'PATCH', body, sid)

    // Its result is in, and read by no press of his: as a session read one before 2026-12-23, kept on the thread as it was.
    await patch(bySession.id, { state: 'answered' }, t.sid)
    await writeThreadsFor(t.id, (cur) => ({ file: { ...cur, threads: cur.threads.map((x) => (x.id !== bySession.id ? x : { ...x, messages: x.messages.map((m) => (m.id !== read.id ? m : { ...m,
      readAt: read.at, replies: m.replies?.map((r) => ({ ...r, acted: { at: new Date().toISOString(), how: 'ack' as const } })) })) })) }, out: null }))
    const actOf = async (id: string) => (await threadOf(t, id)).messages[0]!.replies?.find((r) => r.kind === 'answer')?.acted
    expect(await actOf(bySession.id)).toMatchObject({ how: 'ack' })
    expect((await actOf(bySession.id))!.by).toBeUndefined()
    let words = await wordsAfterCompaction(t)
    expect(words).toContain(design('roses'))
    expect(words).toContain(design('tulips'))

    await patch(byHim.id, { ack_answers: [pressed] })
    expect(await actOf(byHim.id)).toMatchObject({ how: 'ack', by: 'human' })
    expect((await threadOf(t, byHim.id)).closed).toBeUndefined()
    words = await wordsAfterCompaction(t)
    expect(words).toContain(design('roses'))
    expect(words).not.toContain(design('tulips'))
    const args = JSON.parse(readCall(words, design('tulips'))!) as { words: string }
    expect((await call(`/api/v1/me/open?words=${args.words}`, 'GET', undefined, t.sid)).text).toContain(design('tulips'))

    // Every other card away, so the task's question goes on the one he acknowledged.
    for (const x of (await readThreads(t.id)).threads) if (!x.closed && x.id !== byHim.id) await patch(x.id, { close: 'dropped' })
    await call(`/api/v1/tasks/${t.id}/report`, 'PUT', {
      state: 'needs', ask: 'Red or white tulips along the wall?', ask_more: 'Both are in stock; red flowers earlier. I recommend red.', ask_kind: 'single',
      ask_options: reportAskOptions('Red', 'White'), user_kind: 'user_own', user_kind_why: 'It is his own garden',
    }, t.sid)
    await settle(t.id)
    const card = await vi.waitFor(async () => {
      const got = ((await call(`/api/v1/tasks/${t.id}/threads`, 'GET')).threads as OrgThread[]).find((x) => x.id === byHim.id)!
      expect(got, JSON.stringify([got, (await getTask(t.id)).user_status])).toMatchObject({ state: 'needs' })
      return got
    }, { timeout: 10_000, interval: 200 })
    expect(card).toMatchObject({ heldAsk: { ask: 'Red or white tulips along the wall?' } })
    // The stored card does not say needs: only the card as he sees it does.
    expect((await threadOf(t, byHim.id)).state).toBe('pending')
    expect(await wordsAfterCompaction(t)).toContain(design('tulips'))
  })

  it('is a line after his own close of its thread, and whole after a session\'s close that quotes him', { timeout: 120_000 }, async () => {
    const t = await newTask('Mend the fence')
    const his = await hisMessage(t, design('fence'))
    const theirs = await hisMessage(t, design('lawn'))
    await answered(t, his)
    await answered(t, theirs)
    await hisMessage(t, 'The lawn looks good, that is all for it.')
    await newerMessages(t)
    await call(`/api/v1/tasks/${t.id}/threads/${his.id}`, 'PATCH', { close: 'dropped' })
    await call(`/api/v1/tasks/${t.id}/threads/${theirs.id}`, 'PATCH', { close: 'acked', user_words: 'The lawn looks good, that is all for it.' }, t.sid)
    expect((await threadOf(t, his.id)).closed).toMatchObject({ by: 'human' })
    expect((await threadOf(t, theirs.id)).closed).toMatchObject({ onHisWord: true })
    const words = await wordsAfterCompaction(t)
    expect(words).not.toContain(design('fence'))
    expect(readCall(words, design('fence'))).toBeTruthy()
    expect(words).toContain(design('lawn'))
  })

  it('given whole by one compaction is a line in the next once answered; an unanswered one is whole in both, and news on the thread makes it whole again', { timeout: 120_000 }, async () => {
    const t = await newTask('Build the greenhouse')
    const plan = ['greenhouse', 'shelves', 'path'].map(design).join('\n')
    const done = await hisMessage(t, plan)
    await hisMessage(t, design('well'))
    const waiting = (await readUserAsks(t.id)).asks.find((a) => a.text === design('well'))!
    await answered(t, done)
    await newerMessages(t, waiting.id)

    const first = await compaction(t)
    expect(first).toContain(plan)
    expect(first).toContain(design('well'))
    expect(first).not.toContain('Older messages with nothing new')

    const second = await compaction(t)
    expect(second.length).toBeLessThan(first.length)
    expect(second).not.toContain(design('greenhouse'))
    expect(second).not.toContain(design('path'))
    expect(second).toContain(design('well'))
    const line = second.split('\n').find((l) => l.startsWith('- '))!
    expect(line).toContain(`, answered, ${plan.length} characters: `)
    const args = JSON.parse(/open_items (\{.*\})$/.exec(line)![1]) as { words: string }
    expect((await call(`/api/v1/me/open?words=${args.words}`, 'GET', undefined, t.sid)).text).toContain(plan)

    // He writes on that thread again: news on the matter.
    await call(`/api/v1/sessions/${t.sid}/messages`, 'POST', { text: 'And a second door on the south side.', threadId: done.id, messageId: `qm-greenhouse-${++n}` })
    await vi.waitFor(async () => expect((await threadOf(t, done.id)).messages.length).toBeGreaterThan(1), { timeout: 10_000, interval: 50 })
    const third = await compaction(t)
    expect(third).toContain(plan)
    expect(third).toContain(design('well'))
  })

  it('sent on to a task is a line while that task works, one the card only lists it for is whole, and whole again once it completed with no answer', { timeout: 120_000 }, async () => {
    const t = await newTask('Run the nursery')
    const crew = await newTask('Nursery crew')
    // At work before the send: no CLI runs here, so what is sent waits in its queue and no turn of it ever settles.
    await updateSessionRecord(crew.sid, { process_status: 'running' })
    const sentOn = await hisMessage(t, design('seedlings'))
    const listed = await hisMessage(t, design('compost'))
    await call('/api/v1/messages', 'POST', { to: crew.id, title: 'Seedlings', text: `Please do this for him: ${design('seedlings')}`, expect_reply: true, thread: sentOn.id }, t.sid)
    await call(`/api/v1/tasks/${t.id}/threads/${listed.id}`, 'PATCH', { add_tasks: [crew.id] }, t.sid)
    await newerMessages(t)
    await call(`/api/tasks/${crew.id}`, 'PATCH', { phase: 'IN_PROGRESS' })
    await settle(crew.id)
    expect((await getTask(crew.id)).user_status?.state).toBe('working')

    const first = await compaction(t)
    expect(first).toContain(design('seedlings'))
    const second = await compaction(t)
    expect(second).not.toContain(design('seedlings'))
    expect(second).toContain(design('compost'))
    const line = second.split('\n').find((l) => l.startsWith('- '))!
    expect(line).toContain(`handed to ${crew.id} "Nursery crew", its result not in, ${design('seedlings').length} characters: `)
    expect(line).not.toContain('answered')

    await call(`/api/tasks/${crew.id}/complete`, 'POST', {})
    await settle(crew.id)
    expect(await compaction(t)).toContain(design('seedlings'))
  })
})
