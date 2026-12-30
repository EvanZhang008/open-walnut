/**
 * The node, or the person, takes a wrongly attached answer off a message (thread_update `answer_off`;
 * src/core/org/thread-answer-off.ts), and the answers job never puts it back. The job can file an
 * unrelated reply under a question, so there must be a way to take it off.
 *
 * Walked as in use: a person types through the phone's send route, the CLI takes the line, the turn ends
 * with the runner's event and the answers job files the reply under that message. Then the session
 * calls the op through the real route as itself (agent parity: a session caller is never refused for
 * being one), and a person does the same through the route; the next turn's answers job
 * leaves the message without that reply, and a second take-off is refused.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-answer-off'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { resolveThreadAnswers } from '../../src/core/org/thread-answers.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { cardOf, cliTakes, flow, noticeTurnEnds, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000a0ff0'
const WRONG = 'The hedge by the north fence needs a trim before the frost.'

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden plan helper', project: 'Garden' })
  await setTag(true)
}, 40_000)

afterAll(stopFlow)

const threadNow = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!

/** A person asks; the turn answers with `reply`; the answers job files it under the message. */
async function askAndAnswer(question: string, reply: string): Promise<{ thread: string; message: string }> {
  await say(question)
  const rows = await cliTakes()
  const thread = await cardOf(rows[0])
  await questionAfter(await turnEnds(rows, `${reply}\n\n<walnut-card thread="${thread}" state="answered"/>`))
  await vi.waitFor(async () => { expect((await threadNow(thread)).messages[0].answer?.text).toContain(reply) }, { timeout: 10_000, interval: 100 })
  return { thread, message: (await threadNow(thread)).messages[0].id }
}

describe('answer_off through the route', () => {
  it('the session takes the answer off as itself: the receipt says so, the thread works, the next turn leaves it off', async () => {
    const q = await askAndAnswer('Which shelf holds the spare labels for the village library?', WRONG)
    const r = await executeOp('thread_update', { id: q.thread, answer_off: q.message }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    expect(JSON.stringify(r)).toContain(`The answer under ${q.message} is off and never goes back`)
    const t = await threadNow(q.thread)
    expect(t.state).toBe('working')
    expect(t.messages[0].answer).toBeUndefined()
    expect(t.messages[0].answerOff).toMatchObject({ by: `task:${flow.taskId}` })
    // A turn that ends after it runs the answers job again over the same chat: the reply stays off.
    const ended = await noticeTurnEnds('[Walnut] A teammate finished its step.', 'Noted.')
    await questionAfter(ended)
    await resolveThreadAnswers(flow.taskId, { endedAt: new Date().toISOString() })
    expect((await threadNow(q.thread)).messages[0].answer).toBeUndefined()
    // Taken off already: there is nothing left to take off.
    const again = await executeOp('thread_update', { id: q.thread, answer_off: q.message }, { apiBase: `${flow.base}/api/v1`, callerSid: SID, origin: LOCAL_ORIGIN })
    expect(again.ok).toBe(false)
    expect(JSON.stringify(again)).toContain('holds no answer')
  }, 60_000)

  it('a person takes one off through the same route', async () => {
    const q = await askAndAnswer('When does the frost usually start here?', 'The posts go in on Monday and the wire on Tuesday.')
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${q.thread}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ answer_off: q.message }) })
    expect(res.status, await res.clone().text()).toBe(200)
    const t = await threadNow(q.thread)
    expect(t.messages[0].answer).toBeUndefined()
    expect(t.messages[0].answerOff).toMatchObject({ by: 'human' })
    expect(t.state).toBe('working')
    const again = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${q.thread}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ answer_off: q.message }) })
    expect(again.status).toBe(409)
  }, 60_000)
})
