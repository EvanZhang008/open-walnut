/**
 * A full set of Threads switches turned on, a real server, only the CLI faked. No list of words says what his message is:
 * a short thanks on a card is words like any, so the card goes working and waits on the agent, which says what it was:
 *   - words about the answer on the card and a bare done seen line: the seen mark alone does not close it;
 *   - a thanks on the card with a working line and words: the card working, the words under it;
 *   - a thanks, the agent's emoji alone on it: it asks nothing, and the card is answered again, as before the thanks;
 *   - a thanks, a done line with the emoji: answered, nothing of his waiting;
 *   - a thanks, a done line with no words: answered, and his thanks still waits;
 *   - a thanks answered with words and no line: the words its answer, the card working;
 *   - a "yes, thanks" to an offer: a request, the card working, the result under it waits for the user;
 *   - a thanks, then a correction with an answered line: open;
 *   - a bare "ok" on the card: a request, the card working;
 *   - words with news of their own answered with words and an answered line: open.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-settle-seen-reaction', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { readThreads } from '../../src/core/org/threads-store.js'
import { SHORT_SETTLE_MS, cliStarts, cliTakes, flow, of, opensHisChat, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'

const SID = '5e55104a-0000-4000-8000-0000005ee31a'
const ON = 'ack_means_known action_needed_everywhere ask_threads letters_as_threads org_leaders reply_thread_line reply_turn_threads task_threads threads_ack_clear threads_ack_stays threads_apart_own_card threads_below threads_box_input threads_branch_keeps_parent threads_card_boxes threads_card_check threads_card_stream threads_chat_cards threads_choice_reads_box threads_close_motion threads_close_settled threads_complete_task_closes threads_done_group threads_feed_stable threads_fold_by_state threads_followup_joins threads_hand_quoted threads_holding_ack threads_kept_by_walnut threads_layers threads_layers_auto threads_leave_at_once threads_line_words_current threads_modes threads_node_closes_finished threads_one_card threads_one_matter threads_one_matter_open threads_pop_up threads_reply_is_card threads_reply_said threads_reply_tag threads_request_readable threads_requests threads_search threads_sqlite threads_working_by_task'.split(' ')
const SWITCHES = { ...Object.fromEntries(ON.map((k) => [k, true])) }

const all = async () => (await readThreads(flow.taskId)).threads
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))
async function ask(question: string, reply: string): Promise<string> {
  await say(question)
  const rows = await cliTakes()
  // His question is chat until a thread takes it: the session, once its CLI took the line, opens one for it (thread_create from chat).
  cliStarts(rows)
  const id = await opensHisChat(question.slice(0, 24))
  await questionAfter(await turnEnds(rows, `${reply}\n\n<walnut-card thread="${id}" state="answered"/>`))
  await vi.waitFor(async () => {
    const res = await fetch(`${flow.base}/api/v1/tasks/${flow.taskId}/threads`)
    expect(((await res.json()) as { threads: Array<{ id: string; messages: Array<{ answer?: { text: string } }> }> }).threads.find((t) => t.id === id)?.messages[0].answer?.text).toBe(reply)
  }, { timeout: 20_000, interval: 500 })
  return id
}

/** The user writes `words` on card `id`; the turn ends on `reply`, and the threads are read back after a pause. */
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
  await startFlow({ sid: SID, title: 'Orchard helper', project: 'Garden', settleMs: SHORT_SETTLE_MS })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Orchard plan.'
  await setTag(true, SWITCHES)
  await vi.waitFor(() => {; }, { timeout: 5000 })
}, 60_000)
afterAll(async () => { await stopFlow() })

// Chinese for "OK, thanks": a short thanks, words like any.
const THANKS = '\u597d\u7684\uff0c\u8c22\u8c22'

describe('his thanks on the card', () => {
  it('his words about the answer on the card and a bare done seen line: the seen mark alone does not close it', async () => {
    const id = await ask('How much mulch for the pear tree?', 'Two buckets of bark mulch, five centimetres deep.')
    await onCard(id, 'Great, two buckets it is.', `<walnut-card thread="${id}" state="done" seen="yes"/>`)
    expect((await card(id)).closed).toBeUndefined()
  }, 120_000)

  it('his thanks on the card, a working line with words: the card working, the words under his thanks', async () => {
    const id = await ask('Which rootstock for a small plum?', 'Pixy rootstock keeps a plum under three metres.')
    await onCard(id, THANKS, `You are welcome.\n\n<walnut-card thread="${id}" state="wip" needs="nothing"/>`)
    const t = await card(id)
    expect([t.state, t.closed, t.messages[1]?.act, t.messages[1]?.answer?.text]).toEqual(['working', undefined, undefined, 'You are welcome.'])
  }, 120_000)

  it('his thanks, the agent\'s emoji alone on it: it asks nothing, and the card stays as it was', async () => {
    const id = await ask('Which rootstock for a small cherry?', 'Gisela 5 keeps a cherry small.')
    await onCard(id, THANKS, `<walnut-card thread="${id}" react="\ud83d\udc4d"/>`)
    const t = await card(id)
    expect([t.state, t.closed, !!t.messages[1]?.asksNothing, t.messages[1]?.answer]).toEqual(['answered', undefined, true, undefined])
  }, 120_000)

  it('his thanks, a done line with the emoji: answered, and nothing of his waits', async () => {
    const id = await ask('Which rootstock for a small apple?', 'M27 keeps an apple under two metres.')
    await onCard(id, THANKS, `<walnut-card thread="${id}" state="done" react="\ud83d\udc4d"/>`)
    const t = await card(id)
    expect([t.state, !!t.messages[1]?.asksNothing, t.messages[1]?.answer]).toEqual(['answered', true, undefined])
  }, 120_000)

  it('his thanks, a done line with no words: answered, and his thanks still waits', async () => {
    const id = await ask('Which rootstock for a small pear?', 'Quince C keeps a pear small.')
    await onCard(id, THANKS, `<walnut-card thread="${id}" state="done"/>`)
    const t = await card(id)
    expect([t.state, t.messages[1]?.asksNothing, t.messages[1]?.answer]).toEqual(['answered', undefined, undefined])
  }, 120_000)

  it('his thanks answered with words and no line: the words are its answer, and the card stays working', async () => {
    const id = await ask('When do cherries ripen here?', 'Late June to mid July, by variety.')
    await onCard(id, THANKS, 'You are welcome, enjoy the cherries.')
    const t = await replyFiled(id)
    expect([t.state, t.closed, t.messages[1]?.act, t.messages[1]?.answer?.text]).toEqual(['working', undefined, undefined, 'You are welcome, enjoy the cherries.'])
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

  it('his thanks, then a correction with an answered line: open', async () => {
    const id = await ask('When should the plums be thinned?', 'In early June, to a hand apart.')
    await onCard(id, THANKS, `Correction: I was wrong, it is early May in your zone.\n\n<walnut-card thread="${id}" state="answered"/>`)
    const t = await card(id)
    expect(t.messages[1]?.act).toBeUndefined()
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
})
