/**
 * One message holds an answered line for a thread and, further down, a merge line for the same thread
 * (2026-12-14, a real reply: the body, `<walnut-card thread=A state="answered" title=.../>`, a few lines
 * of the agent's own thread list, then `<walnut-card thread=A merge=C/>`). On a real server with only
 * the CLI faked (src/core/org/reply-card.ts applyReplyCards).
 *
 * Before the fix the reader counted both as lines of one thread (lib/card-merge-line.ts onePerThread)
 * and refused both: no merge, no card, the answer filed nowhere, and the Stop check sent the turn
 * back. The rule is the turn's own (reply-card-decision.ts lineSlot: a merge line never takes the
 * place of a state line, nor a state line of a merge): the merge wins and the answer files under the
 * thread it merged into, as when the two lines stand in two messages of one turn
 * (reply-card-merge-only-line.test.ts). A line of another thread in the same message still draws.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-merge-beside-answer'))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { threadsRequestsNow } from '../../src/core/org/thread-requests-switch.js'
import { CARD_TAG_NAME } from '../../src/lib/card-tag.js'
import { chatCardPieces } from '../../src/lib/card-chat-pieces.js'
import { cliTakes, filedUnder, flow, of, questionAfter, resultEnds, say, setTag, startFlow, stopFlow, stopHook, streamMessage, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0d31'
const FLAGS = { threads_kept_by_walnut: true, threads_reminder: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_reply_said: true }

const thread = async (id: string) => of((await readThreads(flow.taskId)).threads, id)
const answered = async (id: string, words: string) => (await thread(id))?.messages.find((m) => m.answer?.text.includes(words))

describe('a merge line beside an answered line of the same thread, in one message', () => {
  let seeds = ''

  beforeAll(async () => {
    await startFlow({ sid: SID, title: 'Vegetable garden helper', project: 'Garden' })
    await setTag(true, FLAGS)
    await vi.waitFor(() => { expect(threadsRequestsNow() && replyIsCardNow()).toBe(true) }, { timeout: 5000 })
    await say('Did the seed order go out?')
    const rows = await cliTakes()
    seeds = filedUnder(rows[0])
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Seeds.'
    await questionAfter(await turnEnds(rows, `Yes, the seed order went out this morning.\n\n<${CARD_TAG_NAME} thread="${seeds}" state="answered"/>`))
    await vi.waitFor(async () => { expect((await thread(seeds))?.state).toBe('answered') }, { timeout: 10_000, interval: 200 })
  }, 60_000)
  afterAll(stopFlow)

  it('the merge goes through, the answer files under the merged thread, and nothing is sent back', async () => {
    await say('Separately: are the tomato beds dug, and which seeds went into the order?')
    const rows = await cliTakes()
    const beds = filedUnder(rows[0])
    expect(beds).not.toBe(seeds)
    const body = 'The tomato beds are dug and edged:\n\n- two beds, 3 m each\n- the plan is in `garden/beds.md`'
    const list = [
      `${beds}: answered | title Tomato beds | beds dug | unknown`,
      `${seeds}: answered | title Seed order | seeds ordered | unknown`,
    ].join('\n')
    const reply = [
      body, '',
      `<${CARD_TAG_NAME} thread="${beds}" state="answered" title="Tomato beds"/>`,
      list,
      `<${CARD_TAG_NAME} thread="${beds}" merge="${seeds}"/>`,
    ].join('\n')
    // The Stop check reads the reply as written: no line of it is refused.
    const stop = await stopHook(reply)
    expect(stop.reason ?? '').not.toMatch(/card lines name/)
    expect(stop.decision).not.toBe('block')
    await questionAfter(await turnEnds(rows, reply))
    // The merge wins: the thread his message opened is now in the seed thread.
    await vi.waitFor(async () => { expect((await thread(seeds))?.messages.some((m) => m.mergedFrom === beds)).toBe(true) }, { timeout: 10_000, interval: 200 })
    expect((await thread(seeds))!.closed).toBeFalsy()
    // The answer, filed once under the merged thread: the reply's body, never lost.
    await vi.waitFor(async () => { expect(await answered(seeds, 'The tomato beds are dug and edged')).toBeTruthy() }, { timeout: 10_000, interval: 200 })
    expect((await thread(seeds))!.state).toBe('answered')
    // The chat draws the reply as its thread's card, no card tag in any piece.
    const pieces = chatCardPieces(reply)
    expect(pieces?.[0]).toMatchObject({ kind: 'card', thread: beds })
    expect(pieces?.[0]?.text).toContain('The tomato beds are dug and edged')
    for (const p of pieces ?? []) expect(p.text).not.toContain(`<${CARD_TAG_NAME}`)
  }, 90_000)

  // Review rawcard r2, M2: the rule holds across the messages of one turn. A decision on a thread in one message and a
  // merge line of that thread in the last are one line per thread (reply-card-decision.ts cardsNowRead over the turn's
  // join): the decision stays on its thread for him, the merge is not written and is told, never a merge that takes the
  // decision's thread away so the decision is put nowhere.
  it('a decision line in one message and a merge line of its thread in the last: the decision stays, the merge is not written', async () => {
    await say('Separately: should the bean poles be wire or wood?')
    const rows = await cliTakes()
    const poles = filedUnder(rows[0])
    expect(poles).not.toBe(seeds)
    const first = `Wire lasts longer, wood looks better.\n\n<${CARD_TAG_NAME} thread="${poles}" state="needs" ask="Wire or wood for the bean poles?" options="Wire (recommended); Wood" kind="user_own" why="He picks the look" latest="Waits on him"/>`
    const last = `<${CARD_TAG_NAME} thread="${poles}" merge="${seeds}"/>`
    await streamMessage(first, rows)
    await stopHook(first)
    await streamMessage(last)
    await questionAfter(await resultEnds(rows, last))
    await vi.waitFor(async () => { expect((await thread(poles))?.state).toBe('needs') }, { timeout: 10_000, interval: 200 })
    expect((await thread(poles))!.closed).toBeFalsy()
    expect((await thread(seeds))!.messages.some((m) => m.mergedFrom === poles)).toBe(false)
  }, 90_000)
})
