/**
 * A thread with nothing left for him closes by itself, on a real server (experiment
 * threads_close_settled; src/core/org/thread-settle.ts, thread-settle-run.ts).
 *
 * He types in the chat of a task with Threads on (the phone's send route), the CLI takes it, the turn
 * ends as a real one does and its reply is read as the answer under his message; the node marks the
 * thread answered with its own op. Then:
 *   - switch off: his next question closes nothing;
 *   - switch on: the sweep closes the standing thread he plainly read, and only it: a thread whose
 *     result came later by thread_update stays, one in needs stays, one the node opened stays;
 *   - on: he asks, reads the chat answer, asks something else: when that turn ends (not when his
 *     message is filed) the first is closed with its reason ("settled": "chat" on its close, read
 *     back by the route) and its answer known, the second, which took his message, open;
 *   - the sweep at start, after a restart, closes the standing eligible thread and only it.
 *
 * What's real: server, routes, task and threads stores, the send path, the turn end, the answers'
 * read, the config switch and its sync. Mocked: constants, the daemon file reader, the CLI.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-settle'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import type { AddressInfo } from 'node:net'
import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { settleNow } from '../../src/core/org/thread-settle.js'
import { startServer, stopServer } from '../../src/web/server.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { cardOf, cliTakes, flow, of, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import '../../src/ops/index.js'

const SID = '5e55104a-0000-4000-8000-00000005e771'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Tending the garden.'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden helper', project: 'Garden' })
  flow.statusAnswer = WORKING
}, 40_000)

afterAll(stopFlow)

async function switches(settle: boolean): Promise<void> {
  await setTag(false, { threads_kept_by_walnut: true, threads_close_settled: settle })
  await vi.waitFor(() => { expect(settleNow()).toBe(settle) }, { timeout: 5000 })
}

const asSession = (name: string, args: Record<string, unknown>) =>
  executeOp(name, args, { apiBase: `${flow.base}/api/v1`, origin: LOCAL_ORIGIN, callerMode: 'session', callerSid: SID })
const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

/** He asks in the chat, the turn ends with `reply` read under his message, the node marks it answered. */
async function askAndAnswer(question: string, reply: string): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  const id = await cardOf(rows[0])
  await turnEnds(rows, reply)
  await vi.waitFor(async () => { expect((await thread(id)).messages[0].answer?.text).toContain(reply) }, { timeout: 10_000 })
  const r = await asSession('thread_update', { id, state: 'answered' })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  // Long enough after the answer for him to have read it (thread-view.ts readAfter).
  await sleep(2_200)
  return id
}

/** Threads written as they stood a while ago, beside his real ones. */
async function seed(threads: OrgThread[]): Promise<void> {
  await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, ...threads] }, out: null }))
}

// Each its own answer: one chat reply filed under several of his threads settles none of them (shared_answer).
function standing(id: string, over: Partial<OrgThread> = {}, answerSid = SID): OrgThread {
  return {
    id, title: `Standing ${id}`, titled: true, state: 'answered', createdAt: ago(60), updatedAt: ago(58), by: `task:${flow.taskId}`,
    messages: [{ id: `tm-${id.slice(3)}`, at: ago(60), text: 'Which mulch suits the rose bed?', via: 'chat', sid: SID, answer: { text: `Bark mulch, two inches deep (${id.slice(-2)}).`, at: ago(59), sid: answerSid } }],
    ...over,
  }
}

describe('a thread with nothing left for him closes by itself', () => {
  let first = ''

  it('switch off: his next question closes nothing', async () => {
    await switches(false)
    first = await askAndAnswer('How often should the tomatoes be watered?', 'Every two days, deeper in hot weather.')
    await say('Where should the new compost bin go?')
    const rows = await cliTakes()
    const bin = await cardOf(rows[0])
    await turnEnds(rows, 'By the shed, out of the afternoon sun.')
    // Its answer is read a moment after the turn's end (thread-answers.ts RESULT_SETTLE_MS). Until
    // then a sweep reads his words only up to this message (thread-settle.ts beforeHisOpenWord), so
    // the next test's switch would find `first` not seen since: it raced the read and passed only
    // when the start sweep happened to come after the switch.
    await vi.waitFor(async () => { expect((await thread(bin)).messages[0].answer?.text).toContain('By the shed') }, { timeout: 10_000 })
    const t = await thread(first)
    expect(t.closed).toBeUndefined()
    expect(t.state).toBe('answered')
  }, 60_000)

  it('switch on: the sweep closes the standing thread he plainly read, and only it', async () => {
    await seed([
      // A result that came later, with thread_update: not seen.
      standing('th-5e7100a1', { reply: 'The bark mulch order arrived.', replyAt: ago(30), reply_by: `task:${flow.taskId}`, lineReplyAt: '1970-01-01T00:00:00.000Z' }),
      // In needs: a decision of his.
      standing('th-5e7100a2', { state: 'needs', needsAt: ago(58) }),
      // The node opened it.
      standing('th-5e7100a3', { opener: { text: 'A mail about the seed order came in.', at: ago(61), from: 'mail', by: `task:${flow.taskId}` } }),
    ])
    await switches(true)
    await vi.waitFor(async () => { expect((await thread(first)).closed?.settled).toBe('chat') }, { timeout: 10_000 })
    for (const id of ['th-5e7100a1', 'th-5e7100a2', 'th-5e7100a3']) expect((await thread(id)).closed, id).toBeUndefined()
  }, 60_000)

  it('on: he asks, reads the chat answer, asks something else: the first closes with its reason and its answer known', async () => {
    const pots = await askAndAnswer('How many clay pots fit on the porch shelf?', 'Twelve small pots, or eight medium ones.')
    await say('Do the hedge clippers need sharpening?')
    const rows = await cliTakes()
    const next = await cardOf(rows[0])
    // Not when his message is filed: at the end of the turn it started.
    await sleep(500)
    expect((await thread(pots)).closed).toBeUndefined()
    await turnEnds(rows, 'Yes, once before spring.')
    await vi.waitFor(async () => { expect((await thread(pots)).closed).toMatchObject({ how: 'acked', by: 'agent', settled: 'chat' }) }, { timeout: 10_000 })
    const t = await thread(pots)
    expect(t.known?.through).toBe(t.messages[t.messages.length - 1].id)
    expect(t.messages.every((m) => !m.answer || (m.readAt && m.readAt >= m.answer.at))).toBe(true)
    expect((await thread(next)).closed).toBeUndefined()
    // The route hands the reason to his closed row.
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads?closed=1`)
    const body = await res.json() as { threads: Array<{ id: string; closed?: { settled?: string } }> }
    expect(body.threads.find((x) => x.id === pots)?.closed?.settled).toBe('chat')
    // The standing ones still stand.
    for (const id of ['th-5e7100a1', 'th-5e7100a2', 'th-5e7100a3']) expect((await thread(id)).closed, id).toBeUndefined()
  }, 60_000)

  it('the sweep at start closes the standing eligible thread, and only it', async () => {
    await seed([
      standing('th-5e7100b1'),
      // His message after it, in that chat: he went on. Answered already: a message still waiting for
      // its answer belongs to a turn still running, which a sweep leaves to that turn's end.
      standing('th-5e7100b2', { state: 'working', messages: [{ id: 'tm-5e7100b2', at: ago(50), text: 'Should the shed get a second coat?', via: 'chat', sid: SID, answer: { text: 'Yes, a second coat on Friday.', at: ago(49), sid: SID } }] }),
      // Its answer came from another session: not seen.
      standing('th-5e7100b3', {}, 'sess-elsewhere'),
    ])
    await stopServer()
    const server = await startServer({ port: 0, dev: true })
    flow.base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`
    await vi.waitFor(async () => { expect((await thread('th-5e7100b1')).closed?.settled).toBe('chat') }, { timeout: 25_000, interval: 500 })
    for (const id of ['th-5e7100b2', 'th-5e7100b3', 'th-5e7100a1', 'th-5e7100a2', 'th-5e7100a3']) expect((await thread(id)).closed, id).toBeUndefined()
  }, 60_000)
})
