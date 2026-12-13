/**
 * threads_settle_seen_own on, the production Threads switches of 2026-12-13 (GET /api/v1/config; the
 * switches with no tie to Threads left out), a real server, only the CLI faked (QA r31: a card he
 * reacted to never closed; his "ok, thanks" on the card made it working and stayed open):
 *   - his words about the answer on the card and a bare done seen line: the line closes it;
 *   - his bare thanks on the card with a working line and words: it stays answered, and settles at that turn's end;
 *   - his bare thanks on the card with courtesy words only, which the Done check reads as no result: it settles
 *     (review r31 r2, M2); with words only that hold a result: it stays answered, the words wait for him (B3);
 *   - his "yes, thanks" to an offer: a request, the card working, the result under it waits for him (r2, M1);
 *   - his bare thanks, then a correction with an answered line: open (B3);
 *   - his bare "ok" on the card: a request, the card working (B2);
 *   - his words with news of their own answered with words and an answered line: open (the session says a new
 *     answer is in for him; stage notes, r31-seen.md);
 *   - switch off: his bare thanks makes the card working, as before.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-settle-seen-reaction', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { settleSeenOwnNow } from '../../src/core/org/thread-settle.js'
import { setSeenJudgeOverride } from '../../src/core/org/thread-seen-check.js'
import { resetDoneReads, setDoneJudgeOverride } from '../../src/core/org/done-has-result.js'
import { replyIsCardNow } from '../../src/core/org/reply-is-card-switch.js'
import { cliTakes, filedUnder, flow, of, questionAfter, readTime, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000005ee31a'
const ON = 'ack_means_known action_needed_everywhere ask_threads asks_same_by_meaning letters_as_threads org_leaders reply_thread_line reply_turn_threads task_threads threads_ack_clear threads_ack_stays threads_apart_own_card threads_ask_is_needs threads_audit threads_below threads_box_input threads_branch_keeps_parent threads_card_boxes threads_card_check threads_card_full threads_card_reasons threads_card_stream threads_card_whole threads_chat_cards threads_choice_reads_box threads_close_motion threads_close_settled threads_complete_task_closes threads_decision_one_card threads_done_group threads_done_has_result threads_dup_record threads_each_question threads_feed_stable threads_fold_by_state threads_followup_joins threads_hand_quoted threads_holding_ack threads_join_later threads_kept_by_walnut threads_layers threads_layers_auto threads_leave_at_once threads_line_words_current threads_merge_lossless threads_modes threads_node_closes_finished threads_one_card threads_one_matter threads_one_matter_open threads_pop_up threads_reply_is_card threads_reply_said threads_reply_tag threads_request_readable threads_requests threads_search threads_seen_check threads_sqlite threads_working_by_task'.split(' ')
const OFF = 'threads_auto_merge threads_one_id threads_related threads_reminder threads_request_view'.split(' ')
const SWITCHES = { ...Object.fromEntries(ON.map((k) => [k, true])), ...Object.fromEntries(OFF.map((k) => [k, false])), threads_settle_seen_own: true }

const all = async () => (await readThreads(flow.taskId)).threads
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function ask(question: string, reply: string): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  const id = filedUnder(rows[0])
  await questionAfter(await turnEnds(rows, `${reply}\n\n<walnut-card thread="${id}" state="answered" title="${question.slice(0, 24)}"/>`))
  await vi.waitFor(async () => {
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
    expect(((await res.json()) as { threads: Array<{ id: string; messages: Array<{ answer?: { text: string } }> }> }).threads.find((t) => t.id === id)?.messages[0].answer?.text).toBe(reply)
  }, { timeout: 20_000, interval: 500 })
  await readTime(reply)
  return id
}

/** He writes `words` on card `id`; the turn ends on `reply`, read back a while after, as QA read it. */
async function onCard(id: string, words: string, reply: string): Promise<void> {
  await say(words, id)
  const rows = await cliTakes()
  await questionAfter(await turnEnds(rows, reply))
  await sleep(6_000)
  await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
  await sleep(1_000)
}
const card = async (id: string) => of(await all(), id)!
/** Card `id` once the chat's whole reply under his newest message is filed there (a read of the threads reads the chat). */
async function replyFiled(id: string) {
  await vi.waitFor(async () => {
    await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
    expect((await card(id)).messages.at(-1)?.answer).toBeDefined()
  }, { timeout: 30_000, interval: 1_000 })
  await sleep(2_000)
  return card(id)
}

beforeAll(async () => {
  setSeenJudgeOverride(async () => '"his words" => SAME')
  // A courtesy reply ("You are welcome...") reads as an acknowledgement, anything else as a result.
  setDoneJudgeOverride(async (input) => input.split('\n').filter((l) => l.startsWith('{')).map((l) => { const c = JSON.parse(l) as { id: string; summary: string }; return JSON.stringify({ id: c.id, kind: /^you are welcome/i.test(c.summary) ? 'ack' : 'result', why: 'by its words' }) }).join('\n'))
  await startFlow({ sid: SID, title: 'Orchard helper', project: 'Garden' })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Orchard plan.'
  await setTag(true, SWITCHES)
  await vi.waitFor(() => { expect(replyIsCardNow()).toBe(true); expect(settleSeenOwnNow()).toBe(true) }, { timeout: 5000 })
}, 60_000)
afterAll(async () => { setSeenJudgeOverride(null); setDoneJudgeOverride(null); resetDoneReads(); await stopFlow() })

// Chinese: "OK, thanks", QA's words.
const THANKS = '\u597d\u7684\uff0c\u8c22\u8c22'

describe('his reaction on the card, threads_settle_seen_own on', () => {
  it('his words about the answer on the card and a bare done seen line: the line closes it', async () => {
    const id = await ask('How much mulch for the pear tree?', 'Two buckets of bark mulch, five centimetres deep.')
    await onCard(id, 'Great, two buckets it is.', `<walnut-card thread="${id}" state="done" seen="yes"/>`)
    expect((await card(id)).closed).toMatchObject({ how: 'acked' })
  }, 120_000)

  it('his bare thanks on the card, a working line with words: it stays answered and settles at that turn\'s end', async () => {
    const id = await ask('Which rootstock for a small plum?', 'Pixy rootstock keeps a plum under three metres.')
    await onCard(id, THANKS, `You are welcome.\n\n<walnut-card thread="${id}" state="working"/>`)
    const t = await card(id)
    expect(t.state).toBe('answered')
    expect(t.closed).toMatchObject({ how: 'acked', by: 'agent', settled: 'chat' })
    expect(t.messages[1]?.answer?.interim).toBeUndefined()
  }, 120_000)

  // Review r31 r2, M2: a reply with no line under his act is nothing new for him when the Done check reads it as no
  // result (a courtesy reply); words with no line that hold a result wait for his reaction as any answer does (r1, B3).
  it('his bare thanks on the card, courtesy words only: it stays answered and settles', async () => {
    const id = await ask('When do cherries ripen here?', 'Late June to mid July, by variety.')
    await onCard(id, THANKS, 'You are welcome, enjoy the cherries.')
    const t = await replyFiled(id)
    expect(t.state).toBe('answered')
    expect(t.messages[1]?.act).toBe(true)
    expect(t.closed).toMatchObject({ by: 'agent', settled: 'chat' })
  }, 120_000)

  it('his bare thanks on the card, words only that hold a result: it stays answered, and the words wait for him', async () => {
    const id = await ask('When do figs ripen here?', 'Late August, by variety.')
    await onCard(id, THANKS, 'One more thing: the early crop on last year\'s wood ripens in late June.')
    const t = await replyFiled(id)
    expect(t.state).toBe('answered')
    expect(t.messages[1]?.act).toBe(true)
    expect(t.messages[1]?.answer?.forAct).toBeUndefined()
    expect(t.closed).toBeUndefined()
  }, 120_000)

  it('his "yes, thanks" to an offer is a request: the card goes working, and the result under it waits for him', async () => {
    const id = await ask('When should the pruning day be?', 'June works. I can add it to the calendar for you if you want.')
    await say('yes, thanks', id)
    const w = await card(id)
    expect(w.state).toBe('working')
    expect(w.messages[1]?.act).toBeUndefined()
    await questionAfter(await turnEnds(await cliTakes(), `Added to the calendar for June 3.\n\n<walnut-card thread="${id}" state="done"/>`))
    await sleep(6_000)
    expect((await card(id)).closed).toBeUndefined()
  }, 120_000)

  it('his words with news of their own, answered with words and an answered line: open, the answer before them known', async () => {
    const id = await ask('When should the apple trees be pruned?', 'Late winter, while the trees are dormant.')
    await onCard(id, 'Good, late winter suits me, I will do it in February.', `February is a good pick.\n\n<walnut-card thread="${id}" state="answered" seen="yes"/>`)
    const t = await card(id)
    expect(t.closed).toBeUndefined()
    expect(t.known?.through).toBe(t.messages[0].id)
  }, 120_000)

  it('his bare thanks, then a correction with an answered line: open', async () => {
    const id = await ask('When should the plums be thinned?', 'In early June, to a hand apart.')
    await onCard(id, THANKS, `Correction: I was wrong, it is early May in your zone.\n\n<walnut-card thread="${id}" state="answered"/>`)
    const t = await card(id)
    expect(t.messages[1]?.act).toBe(true)
    expect(t.messages[1]?.answer?.forAct).toBeUndefined()
    expect(t.closed).toBeUndefined()
  }, 120_000)

  it('his bare "ok" on the card is a request: the card goes working', async () => {
    const id = await ask('How deep should the asparagus go?', 'About twenty centimetres, crowns spread flat.')
    await say('ok', id)
    const t = await card(id)
    expect(t.state).toBe('working')
    expect(t.messages[1]?.act).toBeUndefined()
    await questionAfter(await turnEnds(await cliTakes(), 'Noted.'))
  }, 120_000)

  it('switch off: his bare thanks on the card makes it working, as before', async () => {
    const id = await ask('How far apart should the currants go?', 'One and a half metres between bushes.')
    await setTag(true, { ...SWITCHES, threads_settle_seen_own: false })
    await vi.waitFor(() => { expect(settleSeenOwnNow()).toBe(false) }, { timeout: 5000 })
    await onCard(id, THANKS, 'You are welcome.')
    const t = await card(id)
    expect(t.state).toBe('working')
    expect(t.closed).toBeUndefined()
  }, 120_000)
})
