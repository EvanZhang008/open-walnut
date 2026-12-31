/**
 * A decision the session's own op puts before him is shown once (experiment threads_reply_tag;
 * src/core/org/card-decision.ts giveOwnCardsDecisions, reply-card-decision.ts giveLineQuestion).
 *
 * One turn opened a thread for his chat, put it in needs with thread_update and no `ask`, and ended
 * with a card line carrying the question. The line yields to the op, so the card kept no question and
 * no decision id of the task: the status question listed it with no id to name, and the session's
 * status answer, asking the same decision, opened a second card. His press went to the first card and
 * the session wrote its answer on the second.
 *
 * Here the session answers the status question as it is told to: it names the card's decision id when
 * the question lists one. Real turn ends (tests/helpers/reply-card-flow.ts); only the CLI is faked.
 * Invented garden data.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest'
import { createMockConstants } from '../helpers/mock-constants.js'
import { mockLocalDaemonReader } from '../helpers/mock-local-daemon-reader.js'

vi.mock('../../src/constants.js', () => createMockConstants('walnut-reply-card-op-decision-once', { IS_EPHEMERAL: true }))
vi.mock('../../src/core/daemon-file-reader.js', () => mockLocalDaemonReader())

import { getTask } from '../../src/core/task-manager.js'
import { readThreads } from '../../src/core/org/threads-store.js'
import { settleUserStatusSync, syncUserStatuses } from '../../src/core/user-status-sync.js'
import { isDecisionId } from '../../src/core/ask-decision.js'
import type { OrgThread } from '../../src/core/org/threads-model.js'
import { requestsOf } from '../../src/core/org/thread-requests.js'
import { recordTold } from '../helpers/session-told.js'
import { executeOp } from '../../src/ops/executor.js'
import { LOCAL_ORIGIN } from '../../src/lib/caller-origin.js'
import { SHORT_SETTLE_MS, cliStarts, cliTakes, filedUnderNow, flow, of, questionAfter, say, setTag, startFlow, stopFlow, turnEnds } from '../helpers/reply-card-flow.js'
import { UNHEARD_ASK, yieldedQuestionText, yieldedText } from '../../src/core/org/reply-card-told.js'
import { choiceOptions, withAfterPick } from '../helpers/choice-card.js'
import type { QueuedMessage } from '../../src/core/session-message-queue.js'

const SID = '5e55104a-0000-4000-8000-00000000ce01'
const SWITCHES = {
  task_threads: true, ask_threads: true, threads_one_card: true, threads_one_matter: true, threads_reply_is_card: true,
  threads_card_stream: true, threads_answer_before_ask: true,
}
let taskId = ''

beforeAll(async () => {
  await startFlow({ sid: SID, title: 'Rose bed helper', project: 'Garden', settleMs: SHORT_SETTLE_MS })
  taskId = flow.taskId
  await setTag(true, SWITCHES)
}, 40_000)

afterAll(stopFlow)

async function op(name: string, args: Record<string, unknown>): Promise<unknown> {
  const r = await executeOp(name, args, { apiBase: `${flow.base}/api/v1`, origin: LOCAL_ORIGIN, callerMode: 'session', callerSid: SID })
  expect(r.ok, JSON.stringify(r)).toBe(true)
  return (r as { result: unknown }).result
}

type Shown = OrgThread & { heldAsk?: { id: string; ask: string } }
/** His Threads as his clients read them. */
async function listed(): Promise<Shown[]> {
  const res = await fetch(`${flow.base}/api/v1/tasks/${taskId}/threads`)
  expect(res.status).toBe(200)
  return ((await res.json()) as { threads: Shown[] }).threads.filter((t) => !t.closed)
}
const waiting = async (): Promise<string[]> => (await listed()).filter((t) => t.state === 'needs').map((t) => t.id)
/** The task's own ask items on his Needs you (none: the decision is its card's alone). */
const ownAskItems = async () => ((await getTask(taskId))!.user_status?.actions ?? []).filter((i) => i.kind === 'ask')

/** The card the status question lists for the decision whose words hold `words`, if it lists one. */
function listedId(prompt: string, words: string): string | undefined {
  const up = /Your threads' cards already ask him: (.*?)\. None of these is said again/s.exec(prompt)?.[1] ?? ''
  return [...up.matchAll(/(th-[0-9a-f]+) "([^"]*)"/g)].find((m) => m[2]!.includes(words))?.[1]
}

/** A status answer asking him a decision, as the real session writes it; `words` finds the card that already asks it. */
const asking = (ask: string, labels: string, words: string) => (prompt: string): string => {
  const id = listedId(prompt, words)
  return [
    'FOR_USER_STATE: needs-you',
    `FOR_USER_ASK: ${ask}`,
    'FOR_USER_ASK_OWN: spending: it is a choice about the garden',
    'FOR_USER_ASK_KIND: single',
    `FOR_USER_ASK_OPTIONS: ${labels}`,
    ...(id ? [`FOR_USER_ASK_SAME: ${id}`] : []),
    'FOR_USER_NOW: The choice is laid out for him.',
    'FOR_USER_NEXT: He picks, then I order.',
  ].join('\n')
}

/** He asks, the session opens a thread for his message: the turn's card, its CLI still running. */
async function opens(text: string, title: string): Promise<{ rows: QueuedMessage[]; card: string; alreadyUp: string[] }> {
  const alreadyUp = await waiting()
  await say(text)
  const rows = await cliTakes()
  cliStarts(rows)
  const made = await op('thread_create', { request: { title: 'Say where this stands' }, from: 'chat', title, tldr: `${title}: a choice for him.` }) as { thread: { id: string } }
  return { rows, card: made.thread.id, alreadyUp }
}

/** thread_update puts the card before him, with its summary and choices and no `ask`. */
const putsUp = (card: string, summary: string, labels: [string, string]) => op('thread_update', {
  id: card, state: 'needs', reply: withAfterPick(summary), options: choiceOptions(...labels),
  user_kind: 'spending', user_kind_why: 'it is a choice about the garden',
})

const line = (card: string, ask: string, labels: [string, string], more = '') =>
  `<walnut-card thread="${card}" state="needs" ask="${ask}" options="${labels[0]} (recommended); ${labels[1]}" kind="spending" why="it is a choice about the garden"${more}/>`

/**
 * What he sees after the status answer: of this turn's cards one waits on him, this one, and the
 * decision is nowhere else (`alreadyUp`: cards waiting before the turn, none in a passing run).
 */
async function oneCard(card: string, before: string[], alreadyUp: string[]): Promise<void> {
  // The status answer's own writes (its ask's thread, the report) settle with the next status derive.
  await settleUserStatusSync()
  await syncUserStatuses(new Set([taskId]))
  await settleUserStatusSync()
  expect((await listed()).map((t) => t.id).sort()).toEqual([...before].sort())
  expect((await waiting()).filter((id) => !alreadyUp.includes(id))).toEqual([card])
  expect((await readThreads(taskId)).threads.filter((t) => (t.askThread || t.reportAsk) && !alreadyUp.includes(t.id))).toEqual([])
  expect((await getTask(taskId))!.status_report?.ask ?? '').toBe('')
  expect((await getTask(taskId))!.user_status?.state).toBe('needs')
  expect(await ownAskItems()).toEqual([])
}

/** His press on a choice of the card (the chat card's send): it reaches the session as this card's answer. Answers what the session reads. */
async function presses(card: string, label: string): Promise<string> {
  await say(label, card)
  const rows = await cliTakes()
  expect(await filedUnderNow(rows[0]!)).toBe(card)
  expect(rows[0]!.message).toContain(card)
  const t = of((await readThreads(taskId)).threads, card)!
  expect(t.state).toBe('working')
  expect(t.messages.at(-1)).toMatchObject({ text: label })
  flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Ordering it.'
  const endedAt = await turnEnds(rows, `Now: ordering it.\n\n<walnut-card thread="${card}" state="answered"/>`)
  await questionAfter(endedAt)
  expect(await waiting()).not.toContain(card)
  return rows[0]!.message
}

describe('a decision a card of the turn puts to him is shown once', () => {
  it('thread_update without ask, then a card line with it: the status answer in other words lands on that card', async () => {
    const labels: [string, string] = ['Short hose', 'Long hose']
    const { rows, card, alreadyUp } = await opens('Which hose should we buy for the roses?', 'Hose for the roses')
    const summary = 'Which hose should we buy for the roses? My pick: the short one, it reaches the bed and costs $20; the long one is $45.'
    await putsUp(card, summary, labels)
    const upId = of((await readThreads(taskId)).threads, card)!.askId
    await putsUp(card, summary, labels)
    flow.statusAnswer = asking('Which hose for the roses? I recommend the short one at $20.', 'Short hose (recommended) | Long hose', 'hose')
    const before = (await listed()).map((t) => t.id)
    const endedAt = await turnEnds(rows, `${summary}\n\n${line(card, 'Short hose ($20) or long hose ($45)?', labels, ' decision="same"')}`)
    await questionAfter(endedAt)

    await oneCard(card, before, alreadyUp)
    const t = of((await readThreads(taskId)).threads, card)!
    // The id it got when the op put it up; the question in other words has a new one, so a press on the old picture is no yes to it.
    expect(isDecisionId(upId), `the card's decision id ${upId}`).toBe(true)
    expect(isDecisionId(t.askId), `the card's decision id ${t.askId}`).toBe(true)
    expect(t.askId).not.toBe(upId)
    // The line yields to the op, and says it is that decision: the question the op did not give is the line's, and the session reads that beside his answer, once.
    const asks = 'Short hose ($20) or long hose ($45)?'
    expect(t.ask).toBe(asks)
    const read = await presses(card, 'Short hose')
    expect(read.split(yieldedQuestionText(card, asks))).toHaveLength(2)
    expect(read).not.toContain('was not written')
  }, 90_000)

  it('a card line that asks about another order than the card describes: the card keeps the op\'s decision, and the session reads so with its next message, never woken for it', async () => {
    const labels: [string, string] = ['Approve', 'Not now']
    const { rows, card } = await opens('Can you order the tulips?', 'Tulips for the front bed')
    const summary = 'Approve order GDN-101, 30 dollars of tulips? My pick: approve, they arrive before the frost.'
    await putsUp(card, summary, labels)
    const up = of((await readThreads(taskId)).threads, card)!
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Waiting for his choice on the card.'
    const other = 'Approve order GDN-202, a 900 dollar greenhouse?'
    const heard = recordTold()
    try {
      await questionAfter(await turnEnds(rows, `Both orders are ready.\n\n${line(card, other, labels)}`))
      expect(await heard.told(SID, (m) => m.includes(UNHEARD_ASK))).toEqual([])
    } finally { heard.stop() }

    // His Approve is for what the card describes: the other order's question is never put over it.
    const t = of((await readThreads(taskId)).threads, card)!
    expect(t.ask ?? '').toBe('')
    expect(t.reply).toContain('GDN-101')
    expect(t.askId).toBe(up.askId)
    expect(requestsOf(t).flatMap((r) => r.replies).map((r) => [r.kind, r.text.includes('GDN-101'), r.text === 'Both orders are ready.', r.acted?.how])).toEqual([['ask', true, false, undefined], ['answer', false, true, undefined]])
    const read = await presses(card, 'Approve')
    expect(read.split(yieldedText(card) + UNHEARD_ASK)).toHaveLength(2)
    expect(read).not.toContain('GDN-202')
  }, 90_000)

  it.each([['at once', ''], ['after a follow-up of his the turn read', ' by the door'], ['a follow-up of his read only after it', ' on the wall']])('the turn\'s line has the same choices as its thread_update and no ask=, %s: its closing words stand once, with the decision', async (_n, where) => {
    const labels: [string, string] = ['Red pots', 'Blue pots'], why = 'Both pots hold the herbs. My pick: red, they cost 12 dollars.', closing = 'The shop keeps two of each until Friday.'
    const { rows, card } = await opens(`Which pots for the herbs${where}?`, `Pots for the herbs${where}`)
    if (where) await say('Do they stand frost?', card)
    if (where === ' by the door') rows.push(...await cliTakes())
    await op('thread_update', { id: card, state: 'needs', ask: 'Red or blue pots?', reply: why, options: choiceOptions(...labels), user_kind: 'spending', user_kind_why: 'it is a choice about the garden' })
    if (where === ' on the wall') rows.push(...await cliTakes())
    flow.statusAnswer = 'FOR_USER_STATE: working\nFOR_USER_NOW: Waiting for his choice on the card.'
    await questionAfter(await turnEnds(rows, `${closing}\n\n<walnut-card thread="${card}" state="needs" options="${labels[0]} (recommended); ${labels[1]}" kind="spending" why="it is a choice about the garden" latest="Pots: which colour"/>`))
    const t = of((await readThreads(taskId)).threads, card)!, said = requestsOf(t).flatMap((r) => r.replies)
    expect(said.filter((r) => r.text.includes(closing)).map((r) => [r.kind, r.text, r.acted?.how]), JSON.stringify(said)).toEqual([['ask', `${why}\n\n${closing}`, undefined]])
    await presses(card, 'Red pots')
  }, 90_000)

  it('the status answer in the card line\'s own words, naming no id, lands on that card', async () => {
    const labels: [string, string] = ['Bark mulch', 'Straw mulch']
    const { rows, card, alreadyUp } = await opens('What mulch goes on the rose bed?', 'Mulch for the roses')
    await putsUp(card, 'Two mulches fit the bed. My pick: bark, it lasts two seasons; straw is cheaper.', labels)
    const ask = 'Bark mulch or straw mulch on the rose bed?'
    // No id named: the card's own words are what joins the two.
    flow.statusAnswer = asking(ask, 'Bark mulch (recommended) | Straw mulch', 'never listed')
    const before = (await listed()).map((t) => t.id)
    const endedAt = await turnEnds(rows, `I compared two mulches for the bed.\n\n${line(card, ask, labels, ' decision="same"')}`)
    await questionAfter(endedAt)

    await oneCard(card, before, alreadyUp)
    await presses(card, 'Bark mulch')
  }, 90_000)

  it('thread_update alone, no card line: the status question lists the card with its id', async () => {
    const labels: [string, string] = ['Cedar trellis', 'Steel trellis']
    const { rows, card, alreadyUp } = await opens('Which trellis for the climbing rose?', 'Trellis for the climber')
    await putsUp(card, 'Which trellis should the climbing rose get? My pick: cedar, it matches the fence; steel lasts longer.', labels)
    flow.statusAnswer = asking('Pick the climber\'s support: the cedar frame or the steel one.', 'Cedar trellis (recommended) | Steel trellis', 'trellis')
    const before = (await listed()).map((t) => t.id)
    const endedAt = await turnEnds(rows, 'The choice is on the card.')
    const q = await questionAfter(endedAt)

    expect(listedId(q.prompt, 'trellis'), q.prompt).toBeTruthy()
    await oneCard(card, before, alreadyUp)
    await presses(card, 'Cedar trellis')
  }, 90_000)
})
