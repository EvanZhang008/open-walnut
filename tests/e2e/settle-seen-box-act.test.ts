/**
 * The production Threads switches of 2026-12-13 (as settle-seen-reaction.test.ts), a real
 * server, only the CLI faked (QA r33: "ok, understood, thanks." in Chinese, typed on an answered card from the Threads
 * screen). On that screen every answered card's field is a box of the card (threads_card_boxes, threads_box_input), so his
 * words go with the box they were typed in (`threadRe`, `threadReAt`), as web/src/components/org/thread-card-boxes.tsx
 * sends them. No list of words says what his message is: a thanks there is words like any, and the agent says what it was:
 *   - his thanks in the answer's box: the card working; the agent's emoji and a done line leave nothing of his waiting;
 *   - the same in ASCII ("ok, understood, thanks."): words like any;
 *   - his "yes, thanks" in the box of an offer: a request, the card working;
 *   - an hour after a thanks no turn answered, the recheck pass closes nothing: his words still wait for the agent.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-settle-seen-box-act', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { OPEN_WORD_MS } from '../../src/core/org/thread-settle.js'
import { runThreadRecheck } from '../../src/core/org/thread-recheck.js'
import { SHORT_SETTLE_MS, cliStarts, cliTakes, flow, of, opensHisChat, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000005ee33a'
const ON = 'ack_means_known action_needed_everywhere ask_threads letters_as_threads org_leaders reply_thread_line reply_turn_threads task_threads threads_ack_clear threads_ack_stays threads_apart_own_card threads_below threads_box_input threads_branch_keeps_parent threads_card_boxes threads_card_check threads_card_stream threads_chat_cards threads_choice_reads_box threads_close_motion threads_close_settled threads_complete_task_closes threads_done_group threads_feed_stable threads_fold_by_state threads_followup_joins threads_hand_quoted threads_holding_ack threads_kept_by_walnut threads_layers threads_layers_auto threads_leave_at_once threads_line_words_current threads_modes threads_node_closes_finished threads_one_card threads_one_matter threads_one_matter_open threads_pop_up threads_reply_is_card threads_reply_said threads_reply_tag threads_request_readable threads_requests threads_search threads_sqlite threads_working_by_task'.split(' ')
const SWITCHES = { ...Object.fromEntries(ON.map((k) => [k, true])) }

// Chinese, QA's words: "ok, understood, thanks." with full-width commas and the ideographic full stop.
const ACK = '\u597d\u7684\uff0c\u77e5\u9053\u4e86\uff0c\u8c22\u8c22\u3002'
// Chinese: "thanks." with the ideographic full stop.
const THANKS = '\u8c22\u8c22\u3002'

const all = async () => (await readThreads(flow.taskId)).threads
const card = async (id: string) => of(await all(), id)!
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function ask(question: string, reply: string): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  // His question is chat until a thread takes it: the session, once its CLI took the line, opens one for it (thread_create from chat).
  cliStarts(rows)
  const id = await opensHisChat(question.slice(0, 24))
  await questionAfter(await turnEnds(rows, `${reply}\n\n<walnut-card thread="${id}" state="answered"/>`))
  await vi.waitFor(async () => {
    await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
    expect((await card(id)).messages[0]?.answer?.text).toBe(reply)
  }, { timeout: 20_000, interval: 500 })
  return id
}

/** He types `text` in the box of the card's newest answer, as the Threads screen sends it (its ack id and the time it drew). */
async function sayInBox(text: string, id: string): Promise<void> {
  const t = await card(id)
  const m = [...t.messages].reverse().find((x) => x.answer)!
  const res = await fetch(`${flow.base}/api/v1/sessions/${flow.sid}/messages`, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ text, threadId: id, threadRe: m.id, threadReAt: m.answer!.at }),
  })
  expect(res.status, await res.clone().text()).toBe(202)
}

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Orchard helper', project: 'Garden', settleMs: SHORT_SETTLE_MS })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Orchard plan.'
  await setTag(true, SWITCHES)
  await vi.waitFor(() => {; }, { timeout: 5000 })
}, 60_000)
afterAll(async () => { await stopFlow() })

describe('his thanks typed in a box of an answered card (QA r33)', () => {
  it('QA\'s words in the answer\'s box: words like any, the card working; the agent\'s emoji and a done line leave nothing of his waiting', async () => {
    const id = await ask('How deep should the leek trench be?', 'About fifteen centimetres, earthed up as they grow.')
    await sayInBox(ACK, id)
    const filed = await card(id)
    expect([filed.state, filed.messages.at(-1)?.act]).toEqual(['working', undefined])
    await questionAfter(await turnEnds(await cliTakes(), `<walnut-card thread="${id}" state="done" react="\ud83d\udc4d"/>`))
    await sleep(6_000)
    const t = await card(id)
    expect([t.state, !!t.messages.at(-1)?.asksNothing, t.messages.at(-1)?.answer]).toEqual(['answered', true, undefined])
  }, 120_000)

  it('the same words in ASCII in the box: words like any', async () => {
    const id = await ask('When should the onions be lifted?', 'When the tops fall over and yellow.')
    await sayInBox('ok, understood, thanks.', id)
    const t = await card(id)
    expect([t.state, t.messages.at(-1)?.act]).toEqual(['working', undefined])
    await questionAfter(await turnEnds(await cliTakes(), `<walnut-card thread="${id}" state="done" react="\ud83d\udc4d"/>`))
  }, 120_000)

  it('his "yes, thanks" in the box of an offer is a request: the card goes working', async () => {
    const id = await ask('When should the hedge be cut?', 'Late August suits it. I can add it to the calendar for you if you want.')
    await sayInBox('yes, thanks', id)
    const t = await card(id)
    expect(t.state).toBe('working')
    expect(t.messages.at(-1)?.act).toBeUndefined()
    await questionAfter(await turnEnds(await cliTakes(), `Added for August 25.\n\n<walnut-card thread="${id}" state="done"/>`))
  }, 120_000)

  it('his thanks with no turn after it: an hour on, the recheck pass closes nothing, for his words wait on the agent', async () => {
    const id = await ask('When should the garlic go in?', 'October, a month before the ground freezes.')
    await sayInBox(THANKS, id)
    const at = Date.parse((await card(id)).messages.at(-1)!.at)
    // No turn reads it (QA: a copy server that never resumes the session).
    await runThreadRecheck(at + OPEN_WORD_MS - 60_000)
    expect((await card(id)).closed).toBeUndefined()
    await runThreadRecheck(at + OPEN_WORD_MS + 60_000)
    expect((await card(id)).closed).toBeUndefined()
    await questionAfter(await turnEnds(await cliTakes(), 'You are welcome.'))
  }, 240_000)
})
