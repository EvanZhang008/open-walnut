/**
 * A thread with nothing left for him closes by itself, on a real server
 * (src/core/org/thread-settle.ts, thread-settle-run.ts).
 *
 * What he saw is what he reacted to on that card (thread-settle.ts rule 3, reactedOnCard; since
 * 2026-12-24 the only reading): his next message about something else reads nothing there, so an
 * answer he has not reacted to waits for him however long he chats on.
 *
 * He types in the chat of a task with Threads on (the phone's send route), the CLI takes it, the
 * session opens his message as a card, and the turn ends on its answer with a card line. The standing
 * threads are his thanks as an older release filed it, his act on the card. Then:
 *   - Threads turned on: the sweep closes the standing thread he thanked on, and only it: each
 *     thanked on alike, a thread whose result came later by thread_update stays, and so do one in
 *     needs and one the node opened;
 *   - he asks, reads the chat answer, asks something else: that closes nothing. He thanks on the
 *     card, and the turn ends on the agent's emoji for it: no list of words says what his message is,
 *     so his thanks is no act, and the sweep that closes a standing thread leaves this one open;
 *   - the sweep at start, after a restart, closes the standing thread he thanked on and only it.
 *
 * What's real: server, routes, task and threads stores, the send path, the card's opening, the turn
 * end and its card lines, the Threads switch and its sync. Mocked: constants, the daemon file reader,
 * the CLI. Written into the store: only threads as they stood a while ago (`standing`).
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-thread-settle'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads, writeThreadsFor } from '../../src/core/org/threads-store.js'
import { threadsOnNow } from '../../src/core/org/keeps-threads.js'
import { resetSettleRun } from '../../src/core/org/thread-settle-run.js'
import { cardsWritten } from '../../src/core/sessions/status-thread-carded.js'
import { log } from '../../src/logging/index.js'
import { cardOf, cliTakes, flow, of, restartFlow, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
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

/** Threads on or off, the reply a session writes its card's (what production runs). */
async function threads(on: boolean): Promise<void> {
  await setTag(on, { threads: on })
  await vi.waitFor(() => { expect(threadsOnNow()).toBe(on) }, { timeout: 5000 })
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
  return id
}

/**
 * He thanks on card `id`, and the turn his words start ends on the agent's emoji for them and a done line. No list of words
 * says what his message is: filed, his thanks is words like any, and it closes nothing yet; the agent's emoji says it asks nothing.
 */
async function thanksOn(id: string): Promise<void> {
  await say(THANKS, id)
  const rows = await cliTakes()
  const filed = await thread(id)
  expect(filed.messages.at(-1)).toMatchObject({ text: THANKS })
  expect(filed.messages.at(-1)?.act).toBeUndefined()
  expect(filed.closed).toBeUndefined()
  await turnEnds(rows, `<walnut-card thread="${id}" state="done" needs="nothing" react="\ud83d\udc4d"/>`)
}

/** Threads written as they stood a while ago, beside his real ones. */
async function seed(threads: OrgThread[]): Promise<void> {
  await writeThreadsFor(flow.taskId, (cur) => ({ file: { ...cur, threads: [...cur.threads, ...threads] }, out: null }))
}

/**
 * A thread he asked, read and thanked on an hour ago, as the walk above leaves one: it settles
 * (`th-5e7100b1` below), so each other one stays for what `over` or `replySid` changes alone. Each its own
 * answer: one chat reply filed under several of his threads settles none of them he has not read it on.
 * His thanks is over an hour old: one with no reply yet holds its card while its turn may still run (OPEN_WORD_MS).
 */
function standing(id: string, over: Partial<OrgThread> = {}, replySid = SID): OrgThread {
  const n = id.slice(3)
  return {
    id, title: `Standing ${id}`, titled: true, state: 'answered', createdAt: ago(90), updatedAt: ago(74), by: `task:${flow.taskId}`,
    messages: [
      { id: `tm-${n}`, at: ago(90), text: 'Which mulch suits the rose bed?', via: 'chat', sid: SID, readAt: ago(75), answer: { text: `Bark mulch, two inches deep (${id.slice(-2)}).`, at: ago(89), sid: SID } },
      { id: `tm-${n}2`, at: ago(75), text: THANKS, via: 'follow-up', sid: SID, act: true, ...(replySid === SID ? {} : { answer: { text: `You are welcome (${id.slice(-2)}).`, at: ago(74), sid: replySid, part: true, forAct: true } }) },
    ],
    ...over,
  }
}

describe('a thread with nothing left for him closes by itself', () => {
  const STAY = ['th-5e7100a1', 'th-5e7100a2', 'th-5e7100a3']
  const allOpen = async (ids: readonly string[]) => { for (const id of ids) expect((await thread(id)).closed, id).toBeUndefined() }

  it('Threads turned on: the sweep closes the standing thread he reacted to, and only it', async () => {
    await threads(true)
    await seed([
      standing('th-5e7100a0'),
      // A result that came later, with thread_update: not seen.
      standing('th-5e7100a1', { reply: 'The bark mulch order arrived.', replyAt: ago(30), reply_by: `task:${flow.taskId}`, lineReplyAt: '1970-01-01T00:00:00.000Z' }),
      // In needs: a decision of his.
      standing('th-5e7100a2', { state: 'needs', needsAt: ago(53) }),
      // The node opened it.
      standing('th-5e7100a3', { opener: { text: 'A mail about the seed order came in.', at: ago(91), from: 'mail', by: `task:${flow.taskId}` } }),
    ])
    await threads(false)
    await allOpen(['th-5e7100a0', ...STAY])
    await threads(true)
    await vi.waitFor(async () => { expect((await thread('th-5e7100a0')).closed?.settled).toBe('chat') }, { timeout: 10_000 })
    await allOpen(STAY)
  }, 60_000)

  it('he reads the chat answer and asks something else, which closes nothing; he thanks on the card and the agent puts its emoji on it: no word of his closes the card', async () => {
    const pots = await askAndAnswer('How many clay pots fit on the porch shelf?', 'Twelve small pots, or eight medium ones.')
    const next = await askAndAnswer('Do the hedge clippers need sharpening?', 'Yes, once before spring.')
    expect(await cardsWritten(SID, 10_000)).toBe(true)
    await allOpen([pots])
    await thanksOn(pots)
    await vi.waitFor(async () => {
      const t = await thread(pots)
      expect([t.messages.at(-1)?.reactions?.map((r) => r.emoji), !!t.messages.at(-1)?.asksNothing]).toEqual([['\ud83d\udc4d'], true])
    }, { timeout: 10_000 })
    // A sweep runs (it closes a standing thread, his act as an older release filed it), and leaves his thanks of now open.
    await seed([standing('th-5e7100c0')])
    await threads(false)
    await threads(true)
    await vi.waitFor(async () => { expect((await thread('th-5e7100c0')).closed?.settled).toBe('chat') }, { timeout: 10_000 })
    // The route hands the reason to his closed row.
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads?closed=1`)
    const body = await res.json() as { threads: Array<{ id: string; closed?: { settled?: string } }> }
    expect(body.threads.find((x) => x.id === 'th-5e7100c0')?.closed?.settled).toBe('chat')
    await allOpen([pots, next, ...STAY])
  }, 60_000)

  it('the sweep at start closes the standing threads he reacted to, and only them', async () => {
    await seed([
      standing('th-5e7100b1'),
      // He never reacted on it: he went on about something else in that chat.
      standing('th-5e7100b2', { messages: standing('th-5e7100b2').messages.slice(0, 1).map(({ readAt: _read, ...m }) => m) }),
      // The reply under his thanks came from another session: an answer of its own, not seen.
      standing('th-5e7100b3', {}, 'sess-elsewhere'),
    ])
    await allOpen(['th-5e7100b1'])
    const info = vi.spyOn(log.task, 'info')
    await restartFlow(async () => { resetSettleRun() })
    const passes = () => info.mock.calls.filter((c) => c[0] === 'org threads: settled threads closed').map((c) => c[1] as unknown as { why: string; threads: string[] })
    await vi.waitFor(() => { expect(passes().map((p) => [p.why, [...p.threads].sort()])).toEqual([['start', ['th-5e7100b1']]]) }, { timeout: 25_000, interval: 500 })
    expect((await thread('th-5e7100b1')).closed?.settled).toBe('chat')
    await allOpen(['th-5e7100b2', 'th-5e7100b3', ...STAY])
  }, 60_000)
})
