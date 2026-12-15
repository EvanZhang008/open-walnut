/**
 * One reply for one thread holds two plain state lines of it (2026-12-15, QA on an isolated server, a real Claude Code
 * session, cards mode on, 3 of 3 runs): its opening line, a sentence, `state="working"`, the tasks line, then a second
 * `state="working"` line for the same thread with `title` and `apart`. The reader refused both lines (lib/card-merge-line.ts
 * onePerThread), so no card was drawn, the thread his message opened was never placed, and no refusal was logged for it.
 * The org's rule: one line per thread per reply, a conflicting line drops only itself. On a real server with only the CLI
 * faked: the first line places and writes the thread, its words are filed once, and the Stop check sends back one error,
 * naming only the later line. Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-plain-line-twice'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { CARD_TAG_NAME, cardOpenLine } from '../../src/lib/card-tag.js'
import { chatCards } from '../../src/lib/card-chat-pieces.js'
import { cliTakes, filedUnder, flow, of, questionAfter, say, setTag, startFlow, stopFlow, stopHook, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0d41'
const FLAGS = { every_experiment: true, threads_auto_merge: false, inbox_needs_threads: false, router_chat_sources: false, threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_reply_said: true, threads_layers: true, threads_card_stream: true, threads_followup_joins: true }
const SAID = 'The compost bins are turned and the beds are mulched.'

const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)

describe('two plain state lines of one thread in one reply', () => {
  beforeAll(async () => {
    await startFlow({ sid: SID, title: 'Vegetable garden helper', project: 'Garden' })
    await setTag(true, FLAGS)
    await vi.waitFor(() => { expect(threadsRequestsNow() && replyIsCardNow()).toBe(true) }, { timeout: 5000 })
  }, 60_000)
  afterAll(stopFlow)

  it('the first line places and writes the thread, its words are filed once, and the Stop check sends back the later line only', async () => {
    await say('Are the compost bins turned yet?')
    const rows = await cliTakes()
    const bins = filedUnder(rows[0])
    const reply = [
      cardOpenLine(bins), SAID,
      `<${CARD_TAG_NAME} thread="${bins}" state="working"/>`,
      '<walnut-about tasks="task-garden1"/>',
      `<${CARD_TAG_NAME} thread="${bins}" state="working" title="Compost bins" apart="the shed roof is another matter"/>`,
    ].join('\n')
    // The Stop check sends back one error: the later line, the first read.
    const stop = await stopHook(reply)
    expect(stop.decision).toBe('block')
    expect(stop.reason ?? '').toContain(`2 card lines name ${bins}: one line per thread: the first was read, the later one was not`)
    expect((stop.reason ?? '').match(/card lines name/g)).toHaveLength(1)
    await questionAfter(await turnEnds(rows, reply))
    // The thread his message opened is placed and written from the first line.
    await vi.waitFor(async () => {
      const t = await thread(bins)
      expect(t?.forNow).toBeUndefined()
      expect(t?.state).toBe('working')
    }, { timeout: 10_000, interval: 200 })
    // Its words, filed once.
    const t = (await thread(bins))!
    expect(t.messages.filter((m) => m.answer?.text.includes(SAID))).toHaveLength(1)
    // The later line wrote nothing: no title from it, no thread split off by its apart.
    expect(t.title).not.toBe('Compost bins')
    expect((await readThreads(flow.taskId)).threads.some((x) => /shed roof/.test(x.title ?? ''))).toBe(false)
    // The chat draws one card of the thread from the first line, no card tag in any piece.
    const cards = chatCards(reply)?.pieces.filter((p) => p.kind === 'card') ?? []
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ thread: bins, text: SAID, tag: { thread: bins, state: 'working' } })
    for (const p of chatCards(reply)!.pieces) expect(p.text).not.toContain(`<${CARD_TAG_NAME}`)
  }, 90_000)

  // Review dupline r1, M1: a working line written ahead of the answer, with no words above it, kept nothing and refused
  // the answered line that held the answer, so the answer was filed nowhere and the chat drew the opposite card.
  it('a line with no words above it gives way to the later line that holds the answer: filed once, the thread answered, one answered card', async () => {
    await say('Are the peas netted?')
    const rows = await cliTakes()
    const peas = filedUnder(rows[0])
    const answer = 'The peas are netted and the beans are staked.'
    const reply = [`<${CARD_TAG_NAME} thread="${peas}" state="working"/>`, answer, `<${CARD_TAG_NAME} thread="${peas}" state="answered"/>`].join('\n')
    const stop = await stopHook(reply)
    expect(stop.reason ?? '').toContain(`2 card lines name ${peas}: one line per thread: the first with words above it was read, the other was not`)
    expect(stop.reason ?? '').not.toContain('went on no card')
    await questionAfter(await turnEnds(rows, reply))
    await vi.waitFor(async () => { expect((await thread(peas))?.state).toBe('answered') }, { timeout: 10_000, interval: 200 })
    expect((await thread(peas))!.messages.filter((m) => m.answer?.text.includes(answer))).toHaveLength(1)
    const cards = chatCards(reply)?.pieces.filter((p) => p.kind === 'card') ?? []
    expect(cards).toHaveLength(1)
    expect(cards[0]).toMatchObject({ thread: peas, text: answer, tag: { thread: peas, state: 'answered' } })
  }, 90_000)

  // Review dupline r2, R1: the line with no words above it stands right after another thread's line, so it shared that
  // line's part: it was read with the other thread's words, as working, and refused the answered line that held the answer.
  it('a line with no words of its own right after another thread\'s line gives way too: each thread filed with its own words', async () => {
    await say('Is the fence up?')
    const first = await cliTakes()
    const fence = filedUnder(first[0])
    await questionAfter(await turnEnds(first, ['The fence posts are set.', `<${CARD_TAG_NAME} thread="${fence}" state="working"/>`].join('\n')))
    await say('Is the gate hung?')
    const rows = await cliTakes()
    const gate = filedUnder(rows[0])
    expect(gate).not.toBe(fence)
    const [up, hung] = ['The fence is up.', 'The gate is hung.']
    const reply = [
      up, `<${CARD_TAG_NAME} thread="${fence}" state="answered"/>`,
      `<${CARD_TAG_NAME} thread="${gate}" state="working"/>`,
      hung, `<${CARD_TAG_NAME} thread="${gate}" state="answered"/>`,
    ].join('\n')
    const stop = await stopHook(reply)
    expect(stop.reason ?? '').toContain(`2 card lines name ${gate}: one line per thread: the first with words above it was read, the other was not`)
    expect(stop.reason ?? '').not.toContain('went on no card')
    await questionAfter(await turnEnds(rows, reply))
    await vi.waitFor(async () => {
      expect((await thread(gate))?.state).toBe('answered')
      expect((await thread(fence))?.state).toBe('answered')
    }, { timeout: 10_000, interval: 200 })
    const answers = async (id: string) => (await thread(id))!.messages.flatMap((m) => (m.answer ? [m.answer.text] : []))
    expect((await answers(gate)).filter((a) => a.includes(hung))).toHaveLength(1)
    expect((await answers(gate)).some((a) => a.includes(up))).toBe(false)
    expect((await answers(fence)).filter((a) => a.includes(up))).toHaveLength(1)
    const cards = chatCards(reply)?.pieces.filter((p) => p.kind === 'card') ?? []
    expect(cards.map((p) => p.kind === 'card' && [p.thread, p.text, p.tag?.state])).toEqual([[fence, up, 'answered'], [gate, hung, 'answered']])
  }, 90_000)
})
