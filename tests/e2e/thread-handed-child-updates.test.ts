/**
 * A lead hands its card to a task of its team, and the task updates THAT card (2026-12-22, the user:
 * the thread is like a task anyone can look up; create it, hand it over, the task updates it, no move,
 * no new owner), on a real server with only the CLI faked.
 *
 *   Garden lead (holds "Apple tree pruning")
 *   └─ Prune the apple trees (Threads on)
 *
 * The lead sends with `thread`: the card stays on the lead and lists the task; the task's message
 * names the card and what goes there: the result or a decision, progress as its tldr only; the task's held list shows the card, marked with the lead;
 * the task's card line for it lands on the lead's card and opens no card of the task's own; the
 * lead's own list shows the update; and a thread_create of the task lists the handed card beside the
 * new one, so the task can merge it itself (nothing refuses the second card).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import path from 'node:path'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-handed-child-updates'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())
// This file plays the sessions' CLI itself, so the server's runner takes no row here (tests/core/hand-played-cli-guard.test.ts).
vi.mock('../../src/core/session-message-queue.js', async (importOriginal) => {
  const real = await importOriginal<typeof import('../../src/core/session-message-queue.js')>()
  return { ...real, markProcessing: (async () => []) as typeof real.markProcessing }
})

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { addTask, getTask, updateTaskRaw } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { settleStatusQuestion } from '../../src/core/sessions/status-question.js'
import { threadsKeptNow } from '../../src/core/org/threads-kept.js'
import { replyTagNow } from '../../src/core/org/reply-card-switch.js'
import { defaultInstructions } from '../../src/core/sessions/session-context.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { applyReplyCards, resetHeldCards } from '../../src/core/org/reply-card.js'
import { resetCardNudges } from '../../src/core/org/reply-card-stop.js'
import { resetCarded } from '../../src/core/sessions/status-thread-carded.js'
import { createdAnswerFor, resetThreadsHeldCacheForTests, threadsHeldFor, threadsHeldText } from '../../src/core/org/threads-held.js'
import { bus, EventNames } from '../../src/core/event-bus.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import type { Task } from '../../src/core/types.js'

const LEAD_SID = '55555555-5555-6666-7777-0000000ad001'
const CHILD_SID = '55555555-5555-6666-7777-0000000ad002'
const CARD = 'th-ad0e0001'
const SUMMARY = 'Pruned all six apple trees back to their outward buds; the cut wood is stacked by the shed.'
let base = ''
let leadId = ''
let childId = ''
const queued = new Map<string, string[]>()
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

/** The lead's card: his ask, answered by the lead that it hands it on. */
const leadThreads = (): OrgThread[] => [
  { id: CARD, title: 'Apple tree pruning', titled: true, state: 'working', reply: 'Handing it to the pruning task.', replyAt: ago(20), createdAt: ago(30), updatedAt: ago(20), by: 'task:lead',
    messages: [{ id: 'tm-ad0e0001', at: ago(30), text: 'Can the apple trees be pruned before the buds open?', via: 'chat', answer: { text: 'Yes: handing it on.', at: ago(20) } }] },
] as OrgThread[]

async function api<T = Record<string, unknown>>(method: string, p: string, body?: unknown, callerSid?: string): Promise<{ status: number; json: T }> {
  const res = await fetch(`${base}/api/v1${p}`, {
    method,
    headers: { 'content-type': 'application/json', ...(callerSid ? { 'x-walnut-caller-sid': callerSid } : {}) },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  })
  return { status: res.status, json: await res.json().catch(() => ({})) as T }
}

beforeAll(async () => {
  process.env.WALNUT_THREAD_FOLLOW = '0'
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  leadId = (await addTask({ title: 'Garden lead', project: 'Garden' })).task.id
  await updateTaskRaw(leadId, { phase: 'IN_PROGRESS', session_id: LEAD_SID, org_role: 'lead' }, { source: 'test' })
  await createSessionRecord(LEAD_SID, leadId, 'Garden', '/repo/garden', { title: 'Garden lead' })
  await updateSessionRecord(LEAD_SID, { process_status: 'idle' })
  childId = (await addTask({ title: 'Prune the apple trees', project: 'Garden', parent_task_id: leadId })).task.id
  await updateTaskRaw(childId, { phase: 'IN_PROGRESS', session_id: CHILD_SID, threads_on: true } as never, { source: 'test' })
  await createSessionRecord(CHILD_SID, childId, 'Garden', '/repo/garden', { title: 'Prune the apple trees' })
  await updateSessionRecord(CHILD_SID, { process_status: 'idle' })
  const dir = path.join(WALNUT_HOME, 'org', 'threads')
  await fs.mkdir(dir, { recursive: true })
  await fs.writeFile(path.join(dir, `${leadId}.json`), JSON.stringify({ version: 1, taskId: leadId, threads: leadThreads() }))
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_kept_by_walnut: true, threads_reply_tag: true } }) })
  expect(put.status).toBe(200)
  await vi.waitFor(() => { expect(threadsKeptNow()).toBe(true); expect(replyTagNow()).toBe(true) }, { timeout: 5000 })
  bus.subscribe('test-thread-handed-child-updates', (event) => {
    const d = event.data as { sessionId: string; message?: string }
    queued.set(d.sessionId, [...(queued.get(d.sessionId) ?? []), d.message ?? ''])
  }, { global: true, interest: [EventNames.SESSION_MESSAGE_QUEUED] })
}, 30_000)

afterAll(async () => {
  bus.unsubscribe('test-thread-handed-child-updates')
  delete process.env.WALNUT_THREAD_FOLLOW
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await settleStatusQuestion(CHILD_SID, 10_000)
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

describe('a lead hands its card to a task of its team', () => {
  it('the card stays on the lead, and the task is told which card is its and where its updates go', async () => {
    const sent = await api<{ thread_handoff?: { moved: unknown[]; linked: Array<{ id: string }> } }>('POST', '/messages',
      { to: childId, title: 'Prune the apple trees', text: 'He asked for the apple trees to be pruned before the buds open; please do it.', expect_reply: false, thread: CARD }, LEAD_SID)
    expect(sent.status).toBe(202)
    expect(sent.json.thread_handoff).toEqual({ moved: [], linked: [{ id: CARD, title: 'Apple tree pruning' }] })
    const card = (await readThreads(leadId)).threads.find((t) => t.id === CARD)!
    expect(card.tasks).toEqual([childId])
    expect(card.closed).toBeUndefined()
    const handed = (queued.get(CHILD_SID) ?? []).find((m) => m.includes('apple trees to be pruned')) ?? ''
    expect(handed).toContain(`This work is thread ${CARD}`)
    expect(handed).toContain('on my Threads, never on a new one')
    // Its result or a decision is a reply there; progress is the one line only, so the card holds one reply to read.
    expect(handed).toContain('only its result, once and whole')
    expect(handed).toContain('Progress: only its tldr')
  })

  it('the task\'s own held list shows the card, marked with the lead', async () => {
    resetThreadsHeldCacheForTests()
    const held = await threadsHeldFor(await getTask(childId) as Task)
    expect(held?.own).toEqual([])
    expect(held?.below.map((r) => [r.id, r.task?.id])).toEqual([[CARD, leadId]])
    const text = threadsHeldText(held!) ?? ''
    expect(text).toContain(`- ${CARD} "Apple tree pruning"`)
    // The lead as the Org names it (org-tree.ts orgDisplayTitle).
    expect(text).toContain(`(task "Garden VP" ${leadId})`)
  })

  it('the task\'s card line lands on the lead\'s card, no second card is opened, and the lead\'s own list shows the update', async () => {
    resetCardNudges(); resetHeldCards(); resetCarded()
    const child = await getTask(childId) as Task
    const done = await applyReplyCards({ task: child, sessionId: CHILD_SID, reply: `${SUMMARY}\n\n<walnut-card thread="${CARD}" state="answered"/>` })
    expect(done.refused).toEqual([])
    expect((await readThreads(childId)).threads.filter((t) => !t.closed)).toEqual([])
    const lead = (await readThreads(leadId)).threads
    expect(lead.filter((t) => t.id === CARD)).toHaveLength(1)
    expect(lead.find((t) => t.id === CARD)).toMatchObject({ state: 'answered', reply: SUMMARY })
    const listed = await api<{ threads: Array<{ id: string; state: string; reply?: string }> }>('GET', `/tasks/${leadId}/threads?open=1`)
    expect(listed.status).toBe(200)
    expect(listed.json.threads.find((t) => t.id === CARD)).toMatchObject({ state: 'answered', reply: SUMMARY })
  })

  it('a thread the task opens itself lists the handed card in its receipt, and nothing refuses it', async () => {
    const answer = await createdAnswerFor(childId, { id: 'th-ad0e00ff' })
    expect(answer?.open_threads.some((l) => l.startsWith(`${CARD} `) && l.endsWith(`on task ${leadId}`))).toBe(true)
  })

  it('a task whose Threads he turned off reads and answers the card it was handed; a thread of its own is still refused', async () => {
    const offId = (await addTask({ title: 'Stake the apple trees', project: 'Garden', parent_task_id: leadId })).task.id
    const sid = '55555555-5555-6666-7777-0000000ad003'
    await updateTaskRaw(offId, { phase: 'IN_PROGRESS', session_id: sid, threads_on: false } as never, { source: 'test' })
    await createSessionRecord(sid, offId, 'Garden', '/repo/garden', { title: 'Stake the apple trees' })
    await updateSessionRecord(sid, { process_status: 'idle' })
    // What it is told, and what then happens, are the same.
    expect(defaultInstructions(await getTask(offId) as Task)).toContain('call no thread tools but thread_update on a thread another task hands you')
    const sent = await api<{ thread_handoff?: { linked: unknown[] } }>('POST', '/messages', { to: offId, title: 'Stake the apple trees', text: 'Please stake them after the pruning.', expect_reply: false, thread: CARD }, LEAD_SID)
    expect(sent.json.thread_handoff?.linked).toEqual([{ id: CARD, title: 'Apple tree pruning', byTool: true }])
    // The way that works for it, and not the line nobody would read.
    const handed = (queued.get(sid) ?? []).find((m) => m.includes('stake them after')) ?? ''
    expect(handed).toContain(`walnut tools call thread_update '{"id":"${CARD}","reply":"..."}'`)
    expect(handed).not.toContain('your line with')
    const read = await api<{ thread: { id: string } }>('GET', `/tasks/${offId}/threads/${CARD}`, undefined, sid)
    expect([read.status, read.json.thread?.id]).toEqual([200, CARD])
    const words = 'All six trees are staked; two needed a second tie.'
    const wrote = await api('PATCH', `/tasks/${offId}/threads/${CARD}`, { reply: words, state: 'answered' }, sid)
    expect(wrote.status, JSON.stringify(wrote.json)).toBe(200)
    expect((await readThreads(leadId)).threads.find((t) => t.id === CARD)).toMatchObject({ state: 'answered', reply: expect.stringContaining(words) })
    expect((await readThreads(offId)).threads).toEqual([])
    for (const [method, at, body] of [['POST', `/tasks/${offId}/threads/open`, { title: 'Stakes', reply: words, from: 'node' }], ['PATCH', `/tasks/${offId}/threads/th-ad0e0999`, { reply: words }], ['GET', `/tasks/${offId}/threads`, undefined]] as const) {
      const refused = await api<{ error?: { code: string } }>(method, at, body, sid)
      expect([method, refused.status, refused.json.error?.code]).toEqual([method, 409, 'threads_off'])
    }
  })
})
