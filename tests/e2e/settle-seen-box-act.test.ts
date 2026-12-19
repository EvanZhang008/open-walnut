/**
 * threads_settle_seen_own on, the production Threads switches of 2026-12-13 (as settle-seen-reaction.test.ts), a real
 * server, only the CLI faked (QA r33: "ok, understood, thanks." in Chinese, typed on an answered card from the Threads
 * screen, became a new request in 3 of 3 runs). On that screen every answered card's field is a box of the card
 * (threads_card_boxes, threads_box_input), so his words go with the box they were typed in (`threadRe`, `threadReAt`),
 * as web/src/components/org/thread-card-boxes.tsx sends them; the card above a chat sends the same way:
 *   - his thanks in the answer's box: his act, the card stays answered, and a working line with words settles it;
 *   - the same in ASCII ("ok, understood, thanks."): his act;
 *   - his "yes, thanks" in the box of an offer: a request, the card working;
 *   - QA's words typed in the chat's own composer: joined to the newest answer as his act (the older rule made
 *     them a new card), the card answered;
 *   - an hour after a thanks no turn answered, the recheck pass settles the card (QA r33 item 2), in every form of it.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-settle-seen-box-act', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { OPEN_WORD_MS, settleSeenOwnNow } from '../../src/core/org/thread-settle.js'
import { runThreadRecheck } from '../../src/core/org/thread-recheck.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cliStarts, cliTakes, flow, of, opensHisChat, questionAfter, readTime, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000005ee33a'
const ON = 'ack_means_known action_needed_everywhere ask_threads asks_same_by_meaning letters_as_threads org_leaders reply_thread_line reply_turn_threads task_threads threads_ack_clear threads_ack_stays threads_apart_own_card threads_ask_is_needs threads_below threads_box_input threads_branch_keeps_parent threads_card_boxes threads_card_check threads_card_full threads_card_stream threads_card_whole threads_chat_cards threads_choice_reads_box threads_close_motion threads_close_settled threads_complete_task_closes threads_decision_one_card threads_done_group threads_done_has_result threads_feed_stable threads_fold_by_state threads_followup_joins threads_hand_quoted threads_holding_ack threads_join_later threads_kept_by_walnut threads_layers threads_layers_auto threads_leave_at_once threads_line_words_current threads_modes threads_node_closes_finished threads_one_card threads_one_matter threads_one_matter_open threads_pop_up threads_reply_is_card threads_reply_said threads_reply_tag threads_request_readable threads_requests threads_search threads_sqlite threads_working_by_task'.split(' ')
const SWITCHES = { ...Object.fromEntries(ON.map((k) => [k, true])), threads_settle_seen_own: true }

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
  await readTime(reply)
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
  await startFlow({ sid: SID, title: 'Orchard helper', project: 'Garden' })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Orchard plan.'
  await setTag(true, SWITCHES)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true); expect(settleSeenOwnNow()).toBe(true) }, { timeout: 5000 })
}, 60_000)
afterAll(async () => { await stopFlow() })

describe('his thanks typed in a box of an answered card, threads_settle_seen_own on (QA r33)', () => {
  it('QA\'s words in the answer\'s box: his act, the card answered; a working line with words settles it', async () => {
    const id = await ask('How deep should the leek trench be?', 'About fifteen centimetres, earthed up as they grow.')
    await sayInBox(ACK, id)
    const filed = await card(id)
    expect(filed.state).toBe('answered')
    expect(filed.messages.at(-1)?.act).toBe(true)
    await questionAfter(await turnEnds(await cliTakes(), `You are welcome.\n\n<walnut-card thread="${id}" state="working"/>`))
    await sleep(6_000)
    const t = await card(id)
    expect(t.state).toBe('answered')
    expect(t.closed).toMatchObject({ how: 'acked', by: 'agent', settled: 'chat' })
  }, 120_000)

  it('the same words in ASCII in the box: his act', async () => {
    const id = await ask('When should the onions be lifted?', 'When the tops fall over and yellow.')
    await sayInBox('ok, understood, thanks.', id)
    const t = await card(id)
    expect(t.state).toBe('answered')
    expect(t.messages.at(-1)?.act).toBe(true)
    await questionAfter(await turnEnds(await cliTakes(), `<walnut-card thread="${id}" state="done"/>`))
  }, 120_000)

  it('his "yes, thanks" in the box of an offer is a request: the card goes working', async () => {
    const id = await ask('When should the hedge be cut?', 'Late August suits it. I can add it to the calendar for you if you want.')
    await sayInBox('yes, thanks', id)
    const t = await card(id)
    expect(t.state).toBe('working')
    expect(t.messages.at(-1)?.act).toBeUndefined()
    await questionAfter(await turnEnds(await cliTakes(), `Added for August 25.\n\n<walnut-card thread="${id}" state="done"/>`))
    // He reads the result and acknowledges it: no card in his sight keeps a word of the node's he has not
    // reacted to, which would hold the next case's bare reaction off the newest answer (thread-agent-files.ts reactionHomeClear).
    const acked = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads/${id}`, { method: 'PATCH', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ close: 'acked' }) })
    expect(acked.status, await acked.clone().text()).toBe(200)
  }, 120_000)

  it('QA\'s words in the chat\'s composer join the newest answer as his act: the card stays answered', async () => {
    const id = await ask('How far apart should the beans go?', 'Fifteen centimetres in the row.')
    // The chat's own join window as production has it (the flow helper turns joins off).
    delete process.env.WALNUT_THREAD_JOIN_SECS
    try { await say(ACK) } finally { process.env.WALNUT_THREAD_JOIN_SECS = '0' }
    // The older rule read two words at most: these three made a new card of their own, a new request (QA r33).
    // On a failure: every open card, as the reaction's join reads them (one answer in his sight he has not reacted to).
    const open = (await all()).filter((x) => !x.closed && !x.mergedInto).map((x) => [x.id === id ? 'this' : x.id, x.state, x.chatOnly ? 'chat' : 'card', x.messages.map((m) => [m.text.slice(0, 16), m.answer?.text.slice(0, 16), m.act ?? false])])
    expect((await all()).filter((x) => !x.closed && x.id !== id && x.messages.some((m) => m.text === ACK)), JSON.stringify(open)).toEqual([])
    const t = await card(id)
    expect(t.state).toBe('answered')
    expect(t.messages.at(-1)?.act).toBe(true)
    expect(t.messages.at(-1)?.text).toBe(ACK)
    await questionAfter(await turnEnds(await cliTakes(), 'You are welcome.'))
    await sleep(3_000)
    expect((await card(id)).state).toBe('answered')
  }, 120_000)

  // Every form of his act, the three phrases too, Chinese and ASCII (review r33 r1, M1: the sweeps' "word of his
  // left open" read the three phrases as a word owed an answer, so only the bare thanks ever settled).
  it('his thanks with no turn after it, in every form: an hour on, the recheck pass settles the card, never before', async () => {
    const FORMS: Array<[string, string, string]> = [
      [THANKS, 'When should the garlic go in?', 'October, a month before the ground freezes.'],
      [ACK, 'When should the shallots go in?', 'In early spring, once the soil can be worked.'],
      ['ok, understood, thanks.', 'When should the broad beans go in?', 'November, or February in a cold garden.'],
    ]
    for (const [text, question, reply] of FORMS) {
      const id = await ask(question, reply)
      await sayInBox(text, id)
      const at = Date.parse((await card(id)).messages.at(-1)!.at)
      expect((await card(id)).messages.at(-1)?.act, text).toBe(true)
      // No turn reads it (QA: a copy server that never resumes the session). Before the hour: held.
      await runThreadRecheck(at + OPEN_WORD_MS - 60_000)
      expect((await card(id)).closed, text).toBeUndefined()
      await runThreadRecheck(at + OPEN_WORD_MS + 60_000)
      expect((await card(id)).closed, text).toMatchObject({ how: 'acked', by: 'agent', settled: 'chat' })
      // The turn his thanks started ends only now, so the next form's question is the next turn the CLI takes.
      await questionAfter(await turnEnds(await cliTakes(), 'You are welcome.'))
    }
  }, 240_000)
})
