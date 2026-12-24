/**
 * A thread with nothing left for him closes by itself, on a real server (experiment
 * threads_close_settled; src/core/org/thread-settle.ts, thread-settle-run.ts).
 *
 * What he saw is what he reacted to on that card (thread-settle.ts rule 3, reactedOnCard; since
 * 2026-12-24 the only reading): his next message about something else reads nothing there, so an
 * answer he has not reacted to waits for him however long he chats on.
 *
 * He types in the chat of a task with Threads on (the phone's send route), the CLI takes it, the
 * session opens his message as a card, and the turn ends on its answer with a card line. He reacts
 * by typing a thanks on that card (the same route, the card named), and the turn it starts ends on
 * a courtesy reply whose line adds nothing new. Then:
 *   - switch off: neither his question on another subject nor his thanks closes anything;
 *   - switch on: the sweep closes the standing thread he thanked on, and only it: the one he only
 *     wrote past stays, and so do, each thanked on alike, a thread whose result came later by
 *     thread_update, one in needs and one the node opened;
 *   - on: he asks, reads the chat answer, asks something else: that closes nothing. He thanks on the
 *     card: when that turn ends (not when his message is filed) it is closed with its reason
 *     ("settled": "chat" on its close, read back by the route) and its answer known, the others open;
 *   - the sweep at start, the switch turned on while the server was down, closes the standing
 *     threads he thanked on and only them.
 *
 * What's real: server, routes, task and threads stores, the send path, the card's opening, the turn
 * end and its card lines, the config switch and its sync. Mocked: constants, the daemon file reader,
 * the CLI. Written into the store: only threads as they stood a while ago (`standing`).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-settle'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { settleNow } from '../../src/core/org/thread-settle.js'
import { resetSettleRun } from '../../src/core/org/thread-settle-run.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { updateConfig } from '../../src/core/config-manager.js'
import { cardsWritten } from '../../src/core/sessions/status-thread-carded.js'
import { log } from '../../src/logging/index.js'
import { cardOf, cliTakes, flow, of, readTime, restartFlow, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'

const SID = '5e55104a-0000-4000-8000-00000005e771'
const WORKING = 'FOR_USER_STATE: working\nFOR_USER_NOW: Tending the garden.'
const THANKS = 'Thanks, got it.'
const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString()

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Garden helper', project: 'Garden' })
  flow.statusAnswer = WORKING
}, 40_000)

afterAll(stopFlow)

/** The reply a session writes is its card's (what production runs), and the settled rule as the test wants it. */
const switchesWith = (settle: boolean) => ({ threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_close_settled: settle })

async function switches(settle: boolean): Promise<void> {
  await setTag(true, switchesWith(settle))
  await vi.waitFor(() => { expect(settleNow()).toBe(settle); expect(replyIsCardNow()).toBe(true) }, { timeout: 5000 })
}

const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)!

/** He asks in the chat, the session opens his message as a card, and the turn ends with `reply` as that card's answer. */
async function askAndAnswer(question: string, reply: string): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  const id = await cardOf(rows[0])
  await turnEnds(rows, `${reply}\n\n<walnut-card thread="${id}" state="answered"/>`)
  await vi.waitFor(async () => {
    const t = await thread(id)
    expect(t.messages[0].answer?.text).toBe(reply)
    expect(t.state).toBe('answered')
  }, { timeout: 10_000 })
  // Long enough after the answer for him to have read it (thread-view.ts readAfter).
  await readTime(reply)
  return id
}

/**
 * He thanks on card `id`, and the turn his words start ends on a courtesy reply. Filed, his thanks is
 * his act on the card, no new request, and it closes nothing yet: his turn still runs.
 */
async function thanksOn(id: string): Promise<void> {
  await say(THANKS, id)
  const rows = await cliTakes()
  const filed = await thread(id)
  expect(filed.messages.at(-1)).toMatchObject({ text: THANKS, act: true })
  expect(filed.state).toBe('answered')
  expect(filed.closed).toBeUndefined()
  await turnEnds(rows, `You are welcome.\n\n<walnut-card thread="${id}" state="working"/>`)
}

/** Threads written as they stood a while ago, beside his real ones. */
async function seed(threads: OrgThread[]): Promise<void> {
  await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, ...threads] }, out: null }))
}

/**
 * A thread he asked, read and thanked on an hour ago, as the walk above leaves one: it settles
 * (`th-5e7100b1` below), so each other one stays for what `over` or `replySid` changes alone. Each its own
 * answer: one chat reply filed under several of his threads settles none of them (shared_answer).
 */
function standing(id: string, over: Partial<OrgThread> = {}, replySid = SID): OrgThread {
  const n = id.slice(3)
  return {
    id, title: `Standing ${id}`, titled: true, state: 'answered', createdAt: ago(60), updatedAt: ago(54), by: `task:${flow.taskId}`,
    messages: [
      { id: `tm-${n}`, at: ago(60), text: 'Which mulch suits the rose bed?', via: 'chat', sid: SID, answer: { text: `Bark mulch, two inches deep (${id.slice(-2)}).`, at: ago(59), sid: SID } },
      { id: `tm-${n}2`, at: ago(55), text: THANKS, via: 'follow-up', sid: SID, act: true, answer: { text: `You are welcome (${id.slice(-2)}).`, at: ago(54), sid: replySid, part: true, forAct: true } },
    ],
    ...over,
  }
}

describe('a thread with nothing left for him closes by itself', () => {
  /** He asked it and thanked on it with the switch off. */
  let first = ''
  /** He read its answer and never reacted to it: he only wrote about other things after it. */
  let bin = ''
  const STAY = ['th-5e7100a1', 'th-5e7100a2', 'th-5e7100a3']
  const allOpen = async (ids: readonly string[]) => { for (const id of ids) expect((await thread(id)).closed, id).toBeUndefined() }

  it('switch off: his question on another subject closes nothing, nor does his thanks on the card', async () => {
    await switches(false)
    first = await askAndAnswer('How often should the tomatoes be watered?', 'Every two days, deeper in hot weather.')
    bin = await askAndAnswer('Where should the new compost bin go?', 'By the shed, out of the afternoon sun.')
    await allOpen([first])
    await thanksOn(first)
    // The reply under his thanks is filed: from here on only the switch keeps the card open.
    await vi.waitFor(async () => { expect((await thread(first)).messages.at(-1)?.answer).toMatchObject({ text: 'You are welcome.', forAct: true }) }, { timeout: 10_000 })
    expect(await cardsWritten(SID, 10_000)).toBe(true)
    const t = await thread(first)
    expect(t.closed).toBeUndefined()
    expect(t.state).toBe('answered')
  }, 60_000)

  it('switch on: the sweep closes the standing thread he reacted to, and only it', async () => {
    await seed([
      // A result that came later, with thread_update: not seen.
      standing('th-5e7100a1', { reply: 'The bark mulch order arrived.', replyAt: ago(30), reply_by: `task:${flow.taskId}`, lineReplyAt: '1970-01-01T00:00:00.000Z' }),
      // In needs: a decision of his.
      standing('th-5e7100a2', { state: 'needs', needsAt: ago(53) }),
      // The node opened it.
      standing('th-5e7100a3', { opener: { text: 'A mail about the seed order came in.', at: ago(61), from: 'mail', by: `task:${flow.taskId}` } }),
    ])
    await switches(true)
    await vi.waitFor(async () => { expect((await thread(first)).closed?.settled).toBe('chat') }, { timeout: 10_000 })
    // The bin's answer he only wrote past, on another card: it waits for him.
    await allOpen([bin, ...STAY])
  }, 60_000)

  it('on: he reads the chat answer and asks something else, which closes nothing; he thanks on the card, and it closes with its reason and its answer known', async () => {
    const pots = await askAndAnswer('How many clay pots fit on the porch shelf?', 'Twelve small pots, or eight medium ones.')
    const next = await askAndAnswer('Do the hedge clippers need sharpening?', 'Yes, once before spring.')
    expect(await cardsWritten(SID, 10_000)).toBe(true)
    await allOpen([pots])
    // Not when his thanks is filed (thanksOn): at the end of the turn it started.
    await thanksOn(pots)
    await vi.waitFor(async () => { expect((await thread(pots)).closed).toMatchObject({ how: 'acked', by: 'agent', settled: 'chat' }) }, { timeout: 10_000 })
    const t = await thread(pots)
    expect(t.known?.through).toBe(t.messages[t.messages.length - 1].id)
    // Every answer of the node's is read; the reply under his thanks adds nothing to read (forAct).
    expect(t.messages.every((m) => !m.answer || m.answer.forAct || (m.readAt && m.readAt >= m.answer.at))).toBe(true)
    expect(t.messages.map((m) => !!m.answer?.forAct)).toEqual([false, true])
    // The route hands the reason to his closed row.
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads?closed=1`)
    const body = await res.json() as { threads: Array<{ id: string; closed?: { settled?: string } }> }
    expect(body.threads.find((x) => x.id === pots)?.closed?.settled).toBe('chat')
    // The answers he only wrote past stay, after this turn's pass too, and the standing ones still stand.
    await allOpen([next, bin, ...STAY])
  }, 60_000)

  it('the sweep at start closes the standing threads he reacted to, and only them', async () => {
    await switches(false)
    const herbs = await askAndAnswer('Which herbs take the shade by the wall?', 'Mint and parsley do well there.')
    await thanksOn(herbs)
    await vi.waitFor(async () => { expect((await thread(herbs)).messages.at(-1)?.answer?.forAct).toBe(true) }, { timeout: 10_000 })
    await seed([
      standing('th-5e7100b1'),
      // He never reacted on it: he went on about something else in that chat.
      standing('th-5e7100b2', { messages: standing('th-5e7100b2').messages.slice(0, 1) }),
      // The reply under his thanks came from another session: an answer of its own, not seen.
      standing('th-5e7100b3', {}, 'sess-elsewhere'),
    ])
    await allOpen([herbs, 'th-5e7100b1'])
    const info = vi.spyOn(log.task, 'info')
    // The switch is on in the config a new process reads: no change of it is heard, only the start's own sweep runs.
    await restartFlow(async () => {
      await updateConfig({ experimental: { threads_reply_tag: true, ...switchesWith(true) } })
      resetSettleRun()
    })
    const passes = () => info.mock.calls.filter((c) => c[0] === 'org threads: settled threads closed').map((c) => c[1] as unknown as { why: string; threads: string[] })
    await vi.waitFor(() => { expect(passes().map((p) => [p.why, [...p.threads].sort()])).toEqual([['start', [herbs, 'th-5e7100b1'].sort()]]) }, { timeout: 25_000, interval: 500 })
    for (const id of [herbs, 'th-5e7100b1']) expect((await thread(id)).closed?.settled, id).toBe('chat')
    await allOpen(['th-5e7100b2', 'th-5e7100b3', bin, ...STAY])
  }, 60_000)
})
