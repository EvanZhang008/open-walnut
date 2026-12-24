/**
 * One matter, one thread, at the door that opens a node's threads, on a real server (experiment
 * threads_one_matter_open: src/core/org/thread-one-object.ts, thread-one-object-join.ts and
 * thread_create's route; design note 28, 2026-12-08: agents kept opening a new thread for a matter
 * already open). An agent's thread about a code review is open; then:
 *
 *   1. a trigger's open whose ref is that review is written on it (200, `joined`), no new thread;
 *   2. an agent's open naming the review in its title is written on it too;
 *   3. beside a thread waiting on his decision about the same object, the open goes on as before;
 *   4. a new decision about the review is refused, naming the thread to ask it on, unless it says
 *      why it stands apart (separate_reason);
 *   5. off: every open opens a thread, as before.
 *
 * Only the Claude CLI is mocked (no CLI runs: the messages wait in the queue). Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import fs from 'node:fs/promises'
import type { AddressInfo } from 'node:net'
import { createMockConstants } from '../helpers/mock-constants.js'
import { choiceOptions } from '../helpers/choice-card.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-one-matter-open'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { WALNUT_HOME } from '../../src/constants.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { sessionRunner } from '../../src/providers/claude-code-session.js'
import { addTask } from '../../src/core/task-manager.js'
import { createSessionRecord, updateSessionRecord } from '../../src/core/session-tracker.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const SID = '66666666-7777-4888-9999-bbbbbbbbbbbb'
const REVIEW = 'https://code.example.org/garden/pull/42'
let base = ''
let taskId = ''

beforeAll(async () => {
  process.env.WALNUT_THREAD_JOIN_SECS = '0'
  await fs.rm(WALNUT_HOME, { recursive: true, force: true })
  vi.spyOn(sessionRunner as unknown as { processNext(sessionId: string, mode?: string): Promise<void> }, 'processNext').mockResolvedValue(undefined)
  const server = await startServer({ port: 0, dev: true })
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
  taskId = (await addTask({ title: 'Build the trellis', project: 'Garden' })).task.id
  await createSessionRecord(SID, taskId, 'Garden', WALNUT_HOME)
  await updateSessionRecord(SID, { process_status: 'stopped' })
  const on = await fetch(`${base}/api/tasks/${taskId}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ threads_on: true }) })
  expect(on.status).toBe(200)
})

afterAll(async () => {
  delete process.env.WALNUT_THREAD_JOIN_SECS
  await stopServer()
  vi.restoreAllMocks()
  await fs.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {})
})

async function open(body: Record<string, unknown>): Promise<{ status: number; thread: OrgThread; joined?: { into: string; object: string } }> {
  const res = await fetch(`${base}/api/v1/tasks/${taskId}/threads/open`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify(body),
  })
  const j = (await res.json()) as { thread: OrgThread; joined?: { into: string; object: string } }
  return { status: res.status, ...j }
}
async function setSwitch(on: boolean): Promise<void> {
  const put = await fetch(`${base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads_one_matter_open: on } }) })
  expect(put.status).toBe(200)
}
const openCount = async () => (await readThreads(taskId)).threads.filter((t) => !t.closed).length

describe('an open about an object an open thread names', () => {
  let review: OrgThread

  it('on: a trigger whose ref is the review writes on the thread about it, and opens none', async () => {
    await setSwitch(true)
    const first = await open({ title: 'Trellis review', text: `Opened the review: ${REVIEW}`, reply: 'The trellis change is up for review; It is waiting for its reviewers.', state: 'answered', from: 'node' })
    expect(first.status, JSON.stringify(first)).toBe(201)
    review = first.thread
    const n = await openCount()
    const again = await open({ title: 'New review comments', text: 'Two comments arrived on the review.', reply: 'Two review comments came in; Both ask for a thicker post.', state: 'answered', from: 'trigger', ref: REVIEW, tldr: 'Reviewers want a thicker post' })
    expect(again.status).toBe(200)
    expect(again.thread.latest).toBe('Reviewers want a thicker post')
    expect(again.joined).toMatchObject({ into: review.id })
    expect(again.thread.id).toBe(review.id)
    expect(await openCount()).toBe(n)
    expect((await readThreads(taskId)).threads.find((t) => t.id === review.id)!.reply).toContain('Two review comments came in')
  })

  it('on: an agent naming the review in its title writes on it too', async () => {
    const n = await openCount()
    const r = await open({ title: `Merge ${REVIEW}?`, text: 'It was approved.', reply: 'The review was approved and merged.', state: 'answered', from: 'node' })
    expect(r.status).toBe(200)
    expect(r.joined?.into).toBe(review.id)
    expect(await openCount()).toBe(n)
  })

  it('on: beside a thread waiting on his decision about the same object, the open goes on', async () => {
    const decision = await open({ title: 'Paint ticket GDN-777', text: 'GDN-777 asks which paint.', reply: 'Which paint for the trellis, GDN-777: the green or the brown?', state: 'needs', from: 'node', options: choiceOptions('Green', 'Brown'), user_kind: 'user_own', user_kind_why: 'It is his own garden.' })
    expect(decision.status).toBe(201)
    const r = await open({ title: 'GDN-777 paint delivery', text: 'The paint shop wrote.', reply: 'The paint shop can deliver either colour on Friday.', state: 'answered', from: 'node' })
    expect(r.status).toBe(201)
    expect(r.joined).toBeUndefined()
  })

  it('on: a new decision about the review is refused naming the thread to ask it on; with a separate reason it opens', async () => {
    const refused = await open({ title: `Rebase ${REVIEW}?`, text: 'It conflicts.', reply: 'Rebase the trellis change now, or wait?', state: 'needs', from: 'trigger', ref: REVIEW, options: choiceOptions('Rebase now', 'Wait'), user_kind: 'user_own', user_kind_why: 'It is his own garden.' })
    expect(refused.status).toBe(409)
    expect(JSON.stringify(refused)).toContain(review.id)
    const r = await open({ title: `Rebase ${REVIEW}?`, text: 'It conflicts.', reply: 'Rebase the trellis change now, or wait for the paint ticket?', state: 'needs', from: 'node', options: choiceOptions('Rebase now', 'Wait'), user_kind: 'user_own', user_kind_why: 'It is his own garden.', separate_reason: 'The paint is another decision than the rebase.' })
    expect(r.status, JSON.stringify(r)).toBe(201)
    expect(r.joined).toBeUndefined()
  })

  it('on: a thread closed since the read takes nothing: the join\'s write is refused under the lock', async () => {
    const store = await import('../../src/core/org/threads-store.js')
    await store.patchThread(taskId, review.id, { close: 'dropped' }, 'human')
    expect((await readThreads(taskId)).threads.find((t) => t.id === review.id)!.closed).toBeTruthy()
    // The write a join makes, on a thread its read saw open and that closed since: refused, nothing written.
    await expect(store.patchThread(taskId, review.id, { reply: 'One late comment.', state: 'answered' }, `task:${taskId}` as never, undefined, { openOnly: true })).rejects.toMatchObject({ code: 'thread_closed' })
    expect((await readThreads(taskId)).threads.find((t) => t.id === review.id)!.reply).not.toContain('One late comment')
    // And an open about the review now opens its own thread: the closed one takes nothing.
    const r = await open({ title: 'Late review comment', text: 'x', reply: 'One late comment came in.', state: 'answered', from: 'trigger', ref: REVIEW })
    expect(r.status).toBe(201)
    expect(r.joined).toBeUndefined()
  })

  it('off: the same open opens a thread, as before', async () => {
    await setSwitch(false)
    const n = await openCount()
    const r = await open({ title: 'More review comments', text: 'One more comment.', reply: 'One more review comment came in.', state: 'answered', from: 'trigger', ref: REVIEW })
    expect(r.status).toBe(201)
    expect(r.joined).toBeUndefined()
    expect(await openCount()).toBe(n + 1)
  })
})
