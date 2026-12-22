/**
 * One message holds an answered line for a thread and, further down, a merge line for the same thread
 * (2026-12-14, a real reply: the body, `<walnut-card thread=A state="answered" title=.../>`, a few lines
 * of the agent's own thread list, then `<walnut-card thread=A merge=C/>`). On a real server with only
 * the CLI faked (src/core/org/reply-card.ts applyReplyCards).
 *
 * Before the fix the reader counted both as lines of one thread (lib/card-merge-line.ts onePerThread)
 * and refused both: no card, the answer filed nowhere. The rule is the turn's own
 * (reply-card-decision.ts lineSlot: a merge line never takes the place of a state line, nor a state
 * line of a merge). A card line's merge= with no words of his merges nothing now (explicit open,
 * always on: thread-agent-files-switch.ts mergeLineRefused; merges are calls), so the answered line
 * stands on its own thread: the answer is filed there, never lost, and the merge is not made. A line
 * of another thread in the same message still draws. Invented garden data.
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
import { cardOf, cliTakes, flow, of, questionAfter, resultEnds, say, setTag, startFlow, stopFlow, stopHook, streamMessage, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000000f0d31'
const FLAGS = { threads_kept_by_walnut: true, threads_one_matter: true, threads_reply_is_card: true, threads_requests: true, threads_reply_said: true }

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
    seeds = await cardOf(rows[0])
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Seeds.'
    await questionAfter(await turnEnds(rows, `Yes, the seed order went out this morning.\n\n<${CARD_TAG_NAME} thread="${seeds}" state="answered"/>`))
    await vi.waitFor(async () => { expect((await thread(seeds))?.state).toBe('answered') }, { timeout: 10_000, interval: 200 })
  }, 60_000)
  afterAll(stopFlow)

  it('the answered line stands: the answer files under its own thread, the merge line merges nothing', async () => {
    await say('Separately: are the tomato beds dug, and which seeds went into the order?')
    const rows = await cliTakes()
    const beds = await cardOf(rows[0])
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
    // The Stop check never reads the two as lines of one thread.
    const stop = await stopHook(reply)
    expect(stop.reason ?? '').not.toMatch(/card lines name/)
    await questionAfter(await turnEnds(rows, reply))
    // The answer, filed under his message on its own thread: the reply's body, never lost.
    await vi.waitFor(async () => { expect(await answered(beds, 'The tomato beds are dug and edged')).toBeTruthy() }, { timeout: 10_000, interval: 200 })
    expect((await thread(beds))!.state).toBe('answered')
    // No merge: both threads stay open, his messages where they were.
    expect((await thread(beds))!.mergedInto).toBeUndefined()
    expect((await thread(seeds))!.messages.some((m) => m.mergedFrom === beds)).toBe(false)
    expect((await thread(seeds))!.closed).toBeFalsy()
    // The chat draws the reply as its thread's card, no card tag in any piece.
    const pieces = chatCardPieces(reply)
    expect(pieces?.[0]).toMatchObject({ kind: 'card', thread: beds })
    expect(pieces?.[0]?.text).toContain('The tomato beds are dug and edged')
    for (const p of pieces ?? []) expect(p.text).not.toContain(`<${CARD_TAG_NAME}`)
  }, 90_000)

  // Across the messages of one turn the one slot rule does not join a merge line to a decision of its thread: the merge
  // keeps its own slot, the decision line stays with its reading (the carrier rule, tests/core/org/handed-on-answer.test.ts
  // F2 and tests/e2e/reply-handed-on.test.ts). 2026-12-14 a change applied the one-message rule over the turn's join and
  // refused the decision with it. The merge line merges nothing now; the decision line is still never refused for it.
  it('a decision line in one message and a merge line of its thread in the last: the decision is put to him, nothing merged', async () => {
    await say('Separately: should the bean poles be wire or wood?')
    const rows = await cliTakes()
    const poles = await cardOf(rows[0])
    expect(poles).not.toBe(seeds)
    const first = `Wire lasts longer, wood looks better. Once you pick, I order those poles and set them in the bed.\n\n<${CARD_TAG_NAME} thread="${poles}" state="needs" ask="Wire or wood for the bean poles?" options="Wire (recommended); Wood" kind="user_own" why="He picks the look" latest="Bean poles: wire or wood, waits on him"/>`
    const last = `<${CARD_TAG_NAME} thread="${poles}" merge="${seeds}"/>`
    await streamMessage(first, rows)
    await stopHook(first)
    await streamMessage(last)
    await questionAfter(await resultEnds(rows, last))
    await vi.waitFor(async () => { expect((await thread(poles))!.state).toBe('needs') }, { timeout: 10_000, interval: 200 })
    expect((await thread(poles))!.ask).toBe('Wire or wood for the bean poles?')
    expect((await thread(seeds))!.messages.some((m) => m.mergedFrom === poles)).toBe(false)
  }, 90_000)
})
