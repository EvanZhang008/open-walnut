/**
 * Threads on as a person turns them on (2026-12-19: Settings lists Threads as one switch, and its
 * parts come with it as one set, src/core/experimental.ts `inThreadsSet`). Every other test of
 * Threads runs on the test runs' own Threads (WALNUT_EXPERIMENTS_ON, marked THREADS_BY_RUN), whose
 * parts keep the rule from before; this one walks the shipped path, on a real server with only the
 * CLI faked:
 *
 *   1. config.yaml holds `threads: true` and nothing else of Threads, with no mark: the parts in the
 *      set read on, the storage ones off, and the flags every client reads say so;
 *   2. he types in a task's chat; the session opens a thread for it with one call (thread_create,
 *      threads_explicit_open, one of the set) and the turn ends on its card line: the thread is
 *      written, answered, and shown to him;
 *   3. his Acknowledge, with the task still at work: the card goes to Known by his hand, out of his
 *      sight, and his press is recorded (the greyed card he can undo, threads_ack_stays, one of the
 *      set): the card greys in place.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-threads-set-on'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { setAuditReadOverride } from '../../src/core/org/thread-audit-call.js'
import { THREADS_BY_RUN } from '../../src/core/experimental.js'
import { cliTakesAndAnswers, flow, questionAfter, say, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000c5e70'
const ANSWER = 'The beds are dug: all four, with compost worked in.'

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Dig the beds', project: 'Garden' })
  // His one switch, as Settings writes it: Threads on, nothing else of Threads.
  const put = await fetch(`${flow.base}/api/config`, { method: 'PUT', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ experimental: { threads: true } }) })
  expect(put.status).toBe(200)
  // The model reads the set makes answer at once: the card says it all, and nothing joins.
  setAuditReadOverride('whole', async () => 'Cannot place: nothing\nWHOLE')
  setAuditReadOverride('join', async () => '')
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Digging the beds.'
}, 180_000)

afterAll(async () => { setAuditReadOverride('whole', null); setAuditReadOverride('join', null); await stopFlow() })

/** A thread call as the session makes it (its caller header). */
async function asSession(method: string, path: string, body: unknown): Promise<{ status: number; json: Record<string, any> }> {
  const res = await fetch(`${flow.base}/api/v1${path}`, { method, headers: { 'content-type': 'application/json', 'x-walnut-caller-sid': SID }, body: JSON.stringify(body) })
  return { status: res.status, json: await res.json().catch(() => ({})) as Record<string, any> }
}

describe('Threads on by his own switch: the whole set, on a real server', () => {
  let id = ''

  it('the config holds his choice with no mark, and the parts read as the set', async () => {
    const got = await (await fetch(`${flow.base}/api/config`)).json() as { config: { experimental: Record<string, boolean> }; experimentalEffective: Record<string, boolean> }
    expect(got.config.experimental.threads).toBe(true)
    expect(got.config.experimental[THREADS_BY_RUN]).toBeUndefined()
    const on = got.experimentalEffective
    for (const part of ['threads_reply_tag', 'threads_reply_is_card', 'threads_one_matter', 'threads_ack_stays', 'threads_card_boxes', 'ack_means_known']) expect(on[part], part).toBe(true)
    // His messages are numbered whenever Threads are on; the storage parts stay out of the set.
    expect(on.threads_requests).toBe(true)
    for (const part of ['threads_sqlite', 'threads_search']) expect(on[part], part).toBe(false)
  })

  it('the task opens a thread for his question and its card line answers it: written, answered and shown to him', async () => {
    await say('Are the beds dug?')
    const rows = await cliTakesAndAnswers()
    const made = await asSession('POST', `/tasks/${flow.taskId}/threads/open`, { from: 'chat', title: 'Beds', tldr: 'Checking the beds.', description: 'Whether the four beds are dug and ready.' })
    expect(made.status, JSON.stringify(made.json)).toBe(201)
    id = made.json.thread.id
    expect(id).toMatch(/^th-/)
    await questionAfter(await turnEnds(rows, [
      `<walnut-card open="${id}"/>`,
      'Yes, done this morning.',
      `<walnut-card thread="${id}" state="answered" latest="${ANSWER}"/>`,
    ].join('\n')))
    await vi.waitFor(async () => {
      const t = (await readThreads(flow.taskId)).threads.find((x) => x.id === id)
      expect(t?.state).toBe('answered')
    }, { timeout: 15_000 })
    const view = await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)).json() as { threads: Array<{ id: string; shown?: boolean }> }
    expect(view.threads.find((x) => x.id === id)).toMatchObject({ shown: true })
  }, 90_000)

  it('his Acknowledge files it as done and records his press: the card greys in place, his Undo drawn', async () => {
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ close: 'acked' }) })
    expect(res.status, await res.clone().text()).toBe(200)
    const t = (await readThreads(flow.taskId)).threads.find((x) => x.id === id)!
    // Acknowledge means he knows (ack_means_known, one of the set): the task's work still runs, so the
    // card goes to Done (the group the set draws, thread-done-kind.ts), by his hand, and leaves his sight.
    expect(t.known?.by).toBe('human')
    const view = await (await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)).json() as { threads: Array<{ id: string; shown?: boolean; group?: string }> }
    expect(view.threads.find((x) => x.id === id)).toMatchObject({ shown: false, group: 'finished' })
    // His press is recorded only while greyed cards stay (threads_ack_stays): the card greys where it
    // stands, his Undo drawn on it.
    expect(t.ackUndo?.length).toBe(1)
  }, 30_000)
})
