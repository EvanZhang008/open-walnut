/**
 * A full answer goes under every earlier message of his there that has no answer at all and came
 * after the thread's last full reply, on a real server with only the CLI faked, through the real
 * turn end (src/core/org/reply-part-answers.ts, reply-part.ts owedBefore) and the node's own
 * thread_update (threads-model.ts updateThread, thread-answer-earlier.ts).
 *
 * 2026-12-12: a node answered a thread in full after his last message, but the answer went under
 * none of his messages: (b) a message read by an earlier turn sat outside every later turn's window;
 * (c) a message moved in by a merge after its own turn kept no answer; (d) a message whose wrong
 * answer was taken off (answer_off) got none from the next full answer. The overdue recheck then kept
 * sending the node back to a thread it had answered. (a) holding words under an older message behind
 * a newer one keep the old rule (review round 3, M1/S1): answering the newer does not fill the older
 * one's promise. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answer-earlier-owed'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads, mergeThread, patchThread } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import type { ThreadMessage } from '../../src/core/org/threads-model.js'
import { cliTakes, filedUnder, flow, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000ea21e'
const FLAGS = { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_layers: true, threads_card_stream: true }

const card = (attrs: string) => `<walnut-card ${attrs}/>`

/** His message by its words, wherever it is now, with its thread. */
async function msg(text: string): Promise<{ t: string; m: ThreadMessage }> {
  const file = await readThreads(flow.taskId)
  for (const t of file.threads) for (const m of t.messages) if (m.text === text && !t.mergedInto && !t.movedTo) return { t: t.id, m }
  throw new Error(`no message ${text}`)
}

/** He asks; the turn ends with `reply` (built from the thread his message went to). Answers that thread. */
async function turn(text: string, reply: (x: string) => string, threadId?: string): Promise<string> {
  await say(text, threadId)
  const rows = await cliTakes()
  const x = filedUnder(rows[0])
  await questionAfter(await turnEnds(rows, reply(x)))
  // The chat's read after the turn has run too.
  await new Promise((r) => setTimeout(r, 1500))
  return x
}

/** The message holds a real answer holding `words`. */
async function answeredWith(text: string, words: string): Promise<void> {
  await vi.waitFor(async () => {
    const { m } = await msg(text)
    expect(m.answer?.interim, `${text}: no holding words left, got ${JSON.stringify(m.answer)}`).toBeFalsy()
    expect(m.answer?.text ?? '', `${text}: holds the full answer`).toContain(words)
  }, { timeout: 10_000, interval: 250 })
}

describe('a full answer goes under every earlier message of his with no answer, newer than the last full reply', () => {
  let home = ''

  beforeAll(async () => {
    await startFlow({ sid: SID, title: 'Bean patch helper', project: 'Garden' })
    await setTag(true, FLAGS)
    await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  }, 60_000)
  afterAll(stopFlow)

  it('(a) old rule kept: a newer question answered in full gets the answer, the older one keeps its holding words', async () => {
    const q1 = 'How tall should the bean poles be?'
    home = await turn(q1, (x) => `Checking the bean variety first.\n\n${card(`thread="${x}" state="working"`)}`)
    await vi.waitFor(async () => { expect((await msg(q1)).m.answer?.interim).toBe(true) }, { timeout: 10_000, interval: 250 })
    const q2 = 'And should the poles lean together at the top?'
    const full = 'Use poles two metres tall, lean them together and tie the tops with twine, which keeps the wigwam steady in the wind.'
    await turn(q2, (x) => `${full}\n\n${card(`thread="${x}" state="answered"`)}`, home)
    expect((await msg(q2)).t).toBe(home)
    await answeredWith(q2, 'two metres tall')
    const held = (await msg(q1)).m.answer
    expect(held?.interim, `q1 keeps its holding words, got ${JSON.stringify(held)}`).toBe(true)
    expect(held?.text ?? '').toContain('Checking the bean variety')
  }, 120_000)

  it('(d) a message whose wrong answer was taken off gets the next full answer', async () => {
    const q2 = 'And should the poles lean together at the top?'
    await patchThread(flow.taskId, home, { answer_off: (await msg(q2)).m.id }, `task:${flow.taskId}`)
    expect((await msg(q2)).m.answer).toBeUndefined()
    // The next turn answers his thread in full with no new message of his there: his question on another bed.
    const other = 'Separately, a new subject: when should the pea rows be sown?'
    const full = 'Cut the poles to two metres and lean them in pairs, tied at the top with twine, so the beans climb both sides.'
    await turn(other, (x) => `Sow the peas in early spring, a finger deep.\n\n${card(`thread="${x}" state="answered"`)}\n\n${full}\n\n${card(`thread="${home}" state="answered"`)}`)
    await answeredWith(q2, 'lean them in pairs')
  }, 120_000)

  it('(b, c) a message moved in after its own turn, then outside every later window, gets the next full answer', async () => {
    // He asks on a thread of its own; the turn speaks for his bean thread only, so nothing is filed under it there.
    const q3 = 'Separately, a new subject: do the bean poles need a crossbar?'
    const x = await turn(q3, () => `A crossbar helps on windy plots.\n\n${card(`thread="${home}" state="answered"`)}`)
    expect(x).not.toBe(home)
    // The node takes the crossbar question into the bean thread later (its own merge).
    await mergeThread(flow.taskId, x, home, `task:${flow.taskId}`)
    const moved = await msg(q3)
    expect(moved.t).toBe(home)
    // Whatever the turn and the chat's read filed under it first, take it off: the shape is a message with no answer.
    if (moved.m.answer) await patchThread(flow.taskId, home, { answer_off: moved.m.id }, `task:${flow.taskId}`)
    expect((await msg(q3)).m.answer).toBeUndefined()
    const other = 'Separately, a new subject: how far apart should the leek rows be?'
    const full = 'Two-metre poles with a crossbar lashed at the top hold the heaviest bean crop through a gale.'
    await turn(other, (y) => `Thirty centimetres between leek rows.\n\n${card(`thread="${y}" state="answered"`)}\n\n${full}\n\n${card(`thread="${home}" state="answered"`)}`)
    await answeredWith(q3, 'crossbar lashed')
  }, 120_000)

  it('the node\'s own thread_update answering his thread in full fills a message with no answer', async () => {
    const q3 = 'Separately, a new subject: do the bean poles need a crossbar?'
    const held = await msg(q3)
    if (held.m.answer) await patchThread(flow.taskId, home, { answer_off: held.m.id }, `task:${flow.taskId}`)
    expect((await msg(q3)).m.answer).toBeUndefined()
    const words = 'Bamboo poles two metres tall, a crossbar of hazel lashed on top, and the beans tied in once they reach it.'
    const r = await executeOp('thread_update', { id: home, state: 'answered', reply: words }, { apiBase: `${flow.base}/api/v1`, callerSid: flow.sid, origin: LOCAL_ORIGIN })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    await answeredWith(q3, 'crossbar of hazel')
  }, 60_000)

  // Review r1, M1: with the reply as the card off (card lines still on), the summary fills nothing new: today's behaviour.
  it('with threads_reply_is_card off, the node\'s own thread_update leaves a message with no answer as it was', async () => {
    const q3 = 'Separately, a new subject: do the bean poles need a crossbar?'
    await patchThread(flow.taskId, home, { answer_off: (await msg(q3)).m.id }, `task:${flow.taskId}`)
    expect((await msg(q3)).m.answer).toBeUndefined()
    await setTag(true, { ...FLAGS, threads_reply_is_card: false })
    await vi.waitFor(() => { expect(replyIsCardNow()).toBe(false) }, { timeout: 5000 })
    try {
      const words = 'Hazel poles two metres tall with a lashed crossbar, the beans tied in each week until they reach the top.'
      const r = await executeOp('thread_update', { id: home, state: 'answered', reply: words }, { apiBase: `${flow.base}/api/v1`, callerSid: flow.sid, origin: LOCAL_ORIGIN })
      expect(r.ok, JSON.stringify(r)).toBe(true)
      await new Promise((r) => setTimeout(r, 1500))
      expect((await msg(q3)).m.answer, 'no answer filed by the summary with the switch off').toBeUndefined()
    } finally {
      await setTag(true, FLAGS)
    }
  }, 60_000)
})
