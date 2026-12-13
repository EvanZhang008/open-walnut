/**
 * The owed-answer shapes QA's run of 2026-12-13 left (the earlier-owed fill, aa2736c661), on a real
 * server with only the CLI faked, through the real turn end and the node's own ops:
 *  - (a) after a newer question was answered in full, a turn that answered a question of his on
 *    another thread, speaking for this thread only, put its words over the older question's holding
 *    words, though they answer the other question;
 *  - (c) a question asked on a thread whose card already held the node's summary, merged by the node
 *    into his thread after a turn that spoke only for that thread, got no answer from the next full
 *    answers there (the turn's, then the node's own thread_update);
 *  - (d) the node takes a wrong answer off with its own thread_update answer_off while he has not
 *    reacted to it, and the next full answer fills it; once he wrote again after it, the answer is his
 *    (he_has_it, thread-answer-off.ts) and stays.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-answer-earlier-owed-merged'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import type { ThreadMessage } from '../../src/core/org/threads-model.js'
import { cliTakes, filedUnder, flow, questionAfter, resultEnds, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000ea21f'
const FLAGS = { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_layers: true, threads_card_stream: true }

const card = (attrs: string) => `<walnut-card ${attrs}/>`
const op = (name: string, args: Record<string, unknown>) => executeOp(name, args, { apiBase: `${flow.base}/api/v1`, callerSid: flow.sid, origin: LOCAL_ORIGIN })

/** His message by its words, wherever it is now, with its thread. */
async function msg(text: string): Promise<{ t: string; m: ThreadMessage }> {
  const file = await readThreads(flow.taskId)
  for (const t of file.threads) for (const m of t.messages) if (m.text === text && !t.mergedInto && !t.movedTo) return { t: t.id, m }
  throw new Error(`no message ${text}`)
}

/**
 * He asks; the turn ends with `reply` (built from the thread his message went to). Answers that thread.
 * `noChat`: the turn's reply reaches no transcript, so the chat's read files nothing (QA's mock CLI).
 */
async function turn(text: string, reply: (x: string) => string, threadId?: string, noChat = false): Promise<string> {
  await say(text, threadId)
  const rows = await cliTakes()
  const x = filedUnder(rows[0])
  await questionAfter(await (noChat ? resultEnds(rows, reply(x)) : turnEnds(rows, reply(x))))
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

const Q1 = 'How tall should the bean poles be?'
const Q2 = 'And should the poles lean together at the top?'
const Q0 = 'Separately, a new subject: which netting suits the pea rows?'
const Q3 = 'And do the bean poles need a crossbar?'
const Q4 = 'Should the poles go in before the frost ends?'
const Q5 = 'How deep should each pole go into the soil?'
const HOLD = 'Checking the bean variety first.'

describe('the owed-answer shapes QA found on the earlier-owed fill', () => {
  let home = ''
  let other = ''

  beforeAll(async () => {
    await startFlow({ sid: SID, title: 'Bean patch helper', project: 'Garden' })
    await setTag(true, FLAGS)
    await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  }, 60_000)
  afterAll(stopFlow)

  it('(a) a turn that answered his question on another thread, speaking for this thread only, leaves the older holding words as they were', async () => {
    home = await turn(Q1, (x) => `${HOLD}\n\n${card(`thread="${x}" state="working"`)}`)
    await vi.waitFor(async () => { expect((await msg(Q1)).m.answer?.interim).toBe(true) }, { timeout: 10_000, interval: 250 })
    const full = 'Use poles two metres tall, lean them together and tie the tops with twine, which keeps the wigwam steady in the wind.'
    await turn(Q2, (x) => `${full}\n\n${card(`thread="${x}" state="answered"`)}`, home)
    await answeredWith(Q2, 'two metres tall')
    // A thread of its own for the peas, which the node answers in full: its card holds the node's summary.
    other = await turn(Q0, (x) => `Use a fine mesh netting a metre high, pegged at both ends, so the pea tendrils catch it early.\n\n${card(`thread="${x}" state="answered"`)}`)
    expect(other).not.toBe(home)
    await answeredWith(Q0, 'fine mesh')
    // He asks about the bean poles on the pea thread; the turn speaks for his bean thread only (and the chat's read
    // finds no reply for it, so his question there keeps no answer: QA's shape c).
    expect(await turn(Q3, () => `A crossbar helps the poles on windy plots, lashed where they cross.\n\n${card(`thread="${home}" state="answered"`)}`, other, true)).toBe(other)
    expect((await msg(Q3)).t).toBe(other)
    const held = (await msg(Q1)).m.answer
    expect(held?.interim, `q1 keeps its holding words, got ${JSON.stringify(held)}`).toBe(true)
    expect(held?.text ?? '').toContain(HOLD)
  }, 180_000)

  it('(c) the question on the summarised thread, merged in by the node, gets the next full answer there (the turn\'s, then the node\'s own)', async () => {
    const r = await op('thread_update', { id: other, merge_into: home })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    const moved = await msg(Q3)
    expect(moved.t).toBe(home)
    expect(moved.m.answer, `q3 has no answer after the merge, got ${JSON.stringify(moved.m.answer)}`).toBeUndefined()
    // Repro C of review round 2 kept: the pea question its own thread's summary answered keeps that answer.
    const peas = (await msg(Q0)).m.answer?.text
    const full = 'Two-metre poles with a crossbar lashed on top, pushed thirty centimetres into the soil, hold the heaviest crop.'
    await turn(Q4, (x) => `${full}\n\n${card(`thread="${x}" state="answered"`)}`, home)
    await answeredWith(Q4, 'crossbar lashed on top')
    await answeredWith(Q3, 'crossbar lashed on top')
    expect((await msg(Q0)).m.answer?.text).toBe(peas)
  }, 120_000)

  it('(d) the node takes its wrong answer off while he has not reacted, and the next full answer fills it; once he wrote again it is his', async () => {
    await turn(Q5, (x) => `The netting for the peas goes a metre high.\n\n${card(`thread="${x}" state="answered"`)}`, home)
    await answeredWith(Q5, 'netting for the peas')
    const off = await op('thread_update', { id: home, answer_off: (await msg(Q5)).m.id })
    expect(off.ok, JSON.stringify(off)).toBe(true)
    expect((await msg(Q5)).m.answer).toBeUndefined()
    const words = 'Push each pole thirty centimetres into the soil, deeper on sandy beds, and firm the earth around it.'
    const r = await op('thread_update', { id: home, state: 'answered', reply: words })
    expect(r.ok, JSON.stringify(r)).toBe(true)
    await answeredWith(Q5, 'thirty centimetres into the soil')
    // Q2's answer came before his later messages there: he has read past it, so the node cannot take it off (by design).
    const his = await op('thread_update', { id: home, answer_off: (await msg(Q2)).m.id })
    expect(his.ok).toBe(false)
    expect(JSON.stringify(his)).toContain('he reacted to the answer')
    expect((await msg(Q2)).m.answer?.text ?? '').toContain('two metres tall')
  }, 120_000)
})
