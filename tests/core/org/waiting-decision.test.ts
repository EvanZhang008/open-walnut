/**
 * Every place that says what a card asks him says the decision that waits on it (src/core/org/kept-served.ts), never what its
 * agent said since. 2026-12-27: an agent asked "stop from afar, carry on or not?" on a card, then answered another request there.
 * The card kept the decision, yet a task that waited on it read "Waiting on: the same decision in ...: <the later answer>", and
 * the Needs you of the card's own task said that answer too. Each reader is asked here on one card of that shape (the question put
 * in words alone, no line of its own), on one that keeps two, and on one whose decision is over. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'
import fsp from 'node:fs/promises'
import { createMockConstants } from '../../helpers/mock-constants.js'

vi.mock('../../../src/constants.js', () => createMockConstants('walnut-waiting-decision'))

import { WALNUT_HOME } from '../../../src/constants.js'
import { updateConfig } from '../../../src/core/config-manager.js'
import { resolveDecisionOwner } from '../../../src/core/decision-owner.js'
import { cardAnswerFit } from '../../../src/core/org/card-answer-thread.js'
import { threadDecisionsOf } from '../../../src/core/org/card-decision.js'
import { cardAsk, cardPointed, cardsFor, onceAsked, pointerTo, type DecisionPointer } from '../../../src/core/org/card-pointer.js'
import { asStored, servedAsking, waitingDecision } from '../../../src/core/org/kept-served.js'
import { threadCounts } from '../../../src/core/org/thread-groups.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'
import { asksDecision } from '../../../src/core/org/undecided.js'
import { threadPushContent } from '../../../src/core/push/thread-push.js'
import { exactWords } from '../../../src/core/same-ask.js'
import { threadItemText } from '../../../src/core/sessions/owed-waits.js'
import { askedNowOf } from '../../../src/core/sessions/standing-follow.js'
import { refreshPromptInputs } from '../../../src/core/sessions/prompt-inputs.js'
import type { Task } from '../../../src/core/types.js'
import { taskThreadNeeds } from '../../../src/core/user-status.js'
import { asAsked } from '../../../web/src/components/org/kept-question.js'
import { threadRead, threadRow } from '../../../src/ops/org-answer-shapes.js'
import { LIVE_THREADS_FLAGS } from '../../helpers/live-threads-flags.js'

type Raw = Record<string, any>
const Q = 'Stop the pump from afar, carry on or not?', WORDS = `${Q} The tank is half full and the hose is loose.`, PICKS = ['Carry on', 'Not now']
const LATER = 'The seed list is sorted by month now.', OLDER = 'Larch or oak for the raised bed?'
const NODE = 'garden-lead', ID = 'th-00000000000a'
const at = (min: number) => new Date(Date.UTC(2026, 11, 27, 8, min)).toISOString()
const asked = (min: number, name: string, askId: string, text: string, picks: readonly string[], over: Raw = {}): Raw => ({ name, id: `rp-${askId.slice(4)}`, at: at(min), filedAt: at(min), kind: 'ask', text, from: 'ask', askId, options: [...picks], undecided: true, keptOpen: at(min + 5), ...over })
/** The card as it was stored: it asked, then its agent answered another request there. */
const card = (replies: Raw[] = [asked(10, 'A2', 'ask-pump01', WORDS, PICKS)], over: Raw = {}): OrgThread => ({
  id: ID, title: 'Pump', titled: true, tno: 1, state: 'working', by: `task:${NODE}`, createdAt: at(0), updatedAt: at(30), needsAt: at(10), askId: 'ask-pump01', reply: LATER, replyAt: at(30), reply_by: `task:${NODE}`,
  messages: [
    { id: 'tm-000000000001', at: at(1), text: 'How is the pump?', via: 'chat', req: 1, round: 'A', answer: { text: 'It runs.', at: at(2) }, replies: [{ name: 'A1', id: 'rp-000001', at: at(2), filedAt: at(2), kind: 'answer', text: 'It runs.', from: 'answer', placed: true, acted: { at: at(3), how: 'ack' } }, ...replies] },
    { id: 'tm-000000000002', at: at(20), text: 'Sort the seed list.', via: 'chat', req: 2, round: 'A', answer: { text: LATER, at: at(30) }, replies: [{ name: 'A1', id: 'rp-000002', at: at(30), filedAt: at(30), kind: 'answer', text: LATER, from: 'answer', placed: true }] },
  ], ...over,
} as unknown as OrgThread)
const two = () => card([asked(5, 'A2', 'ask-beds01', OLDER, ['Larch', 'Oak'], { ask: OLDER }), asked(10, 'A3', 'ask-pump01', WORDS, PICKS)])
const owner = { id: NODE, title: 'Garden', phase: 'IN_PROGRESS', status: 'in_progress', org_role: 'lead', project: 'Garden', threads_on: true } as unknown as Task
const waiter = (ref: DecisionPointer) => ({ id: 'pump-worker', title: 'Pump worker', parent_task_id: NODE, project: 'Garden', phase: 'IN_PROGRESS', status: 'in_progress', status_report: { state: 'needs', ask: 'Carry on with the pump?', at: at(12), same_as: NODE, decision_owner: ref } }) as unknown as Task
const pointer = (over: Partial<DecisionPointer> = {}): DecisionPointer => ({ taskId: NODE, thread: ID, decisionId: 'ask-pump01', askKey: exactWords(Q), at: at(12), ...over })
const pointedAt = (t: OrgThread, ref = pointer()) => resolveDecisionOwner(waiter(ref), NODE, [owner, waiter(ref)], ref, () => ({ decisions: [], threads: [t] }))

beforeAll(async () => {
  await fsp.mkdir(WALNUT_HOME, { recursive: true })
  await updateConfig({ experimental: { ...LIVE_THREADS_FLAGS } } as never); await refreshPromptInputs()
})
afterAll(async () => { await fsp.rm(WALNUT_HOME, { recursive: true, force: true }).catch(() => {}) })

/** Every reader, by the question it says of a card. */
const READERS: Record<string, (t: OrgThread) => string | null | undefined> = {
  'the one function': (t) => waitingDecision(t)?.ask,
  'the counts of a node\'s Threads': (t) => threadCounts([t], Date.parse(at(40))).ask,
  'the Needs you of its task': (t) => taskThreadNeeds({ state: 'waiting' } as never, { threads: threadCounts([t], Date.parse(at(40))) } as never).ask,
  'a task that waits on the same decision': (t) => pointedAt(t)?.ask,
  'the key a new pointer keeps': (t) => (pointerTo(cardAsk(owner, t)).askKey === exactWords(Q) ? Q : 'another'),
  'a mark a standing pass follows': (t) => askedNowOf(t).now,
  'what holds a task\'s close': (t) => threadItemText(t),
  'a phone push': (t) => threadPushContent(t, owner).body,
  'thread_get': (t) => threadRead(t).ask as string,
  'thread_list': (t) => threadRow(t).ask as string,
  'the decisions a task\'s threads carry': (t) => threadDecisionsOf({ threads_on: true }, [t]).find((d) => d.open)?.ask,
}

describe('a card that keeps a decision under a later answer', () => {
  it.each(Object.entries(READERS))('%s says the decision', (_who, read) => {
    expect(read(card())).toBe(Q)
  })
  it.each(Object.entries(READERS))('%s names the one the card draws first of two', (_who, read) => {
    expect(asAsked(two() as never).ask, 'what the card draws').toBe(WORDS)
    expect(read(two())).toBe(Q)
  })

  it('its choices, id, words and time go with it', () => {
    expect(waitingDecision(card())).toMatchObject({ id: 'ask-pump01', at: at(10), words: WORDS, kept: true, options: PICKS.map((label) => ({ label })) })
    expect(cardAsk(owner, card())).toMatchObject({ card: ID, since: at(10), decision: { id: 'ask-pump01' } })
    expect(askedNowOf(card())).toMatchObject({ id: 'ask-pump01', now: Q })
  })

  it('thread_get keeps the stored reply and state beside it', () => {
    const read = threadRead(card())
    expect(read).toMatchObject({ state: 'working', reply: LATER, ask: Q, ask_id: 'ask-pump01', asked_at: at(10), options: PICKS.map((label) => ({ label })) })
    // On a card in needs nothing is added: its reply is the question.
    const own = threadRead(card([], { state: 'needs', reply: WORDS, options: [{ id: '1', label: 'Carry on' }] }))
    expect(own).not.toHaveProperty('ask_id')
    expect(own).not.toHaveProperty('ask')
  })

  it('his answer that quotes either question finds the card', () => {
    const other = card([], { id: 'th-00000000000b', title: 'Seeds', state: 'answered', askId: undefined, needsAt: undefined })
    for (const [q, pick] of [[Q, 'Carry on'], [OLDER, 'Oak']]) expect(cardAnswerFit([other, two()], `Answer to "${q}": ${pick}`)?.thread.id, q).toBe(ID)
  })

  it('the served card names the id of the decision it shows, wherever it is listed', () => {
    const listed = { ...two(), askId: 'ak-other00001', ask_id: 'ak-other00001' }
    const served = servedAsking(listed) as Raw
    expect(served).toMatchObject({ askId: 'ask-pump01', ask_id: 'ask-pump01' })
    expect(asStored(served)).toEqual(listed)
  })
})

describe('the card a task id means', () => {
  const [pump, beds, hose] = ['th-0a0b0c01', 'th-0a0b0c02', 'th-0a0b0c03'].map((id) => ({ ...two(), id, tasks: undefined }) as unknown as OrgThread)
  const forPump = { ...pump!, tasks: ['pump-worker'] } as OrgThread
  it('is never one for being the only one open', () => {
    expect(cardsFor([pump!], 'pump-worker')).toEqual({ one: undefined, naming: [] })
  })
  it('is the only one that lists the asking task', () => {
    expect(cardsFor([forPump], 'pump-worker').one?.id).toBe(pump!.id)
    expect(cardsFor([beds!, forPump, hose!], 'pump-worker').one?.id).toBe(pump!.id)
  })
  it('is none when several could be meant, whatever they ask', () => {
    expect(cardsFor([beds!, hose!], 'pump-worker')).toEqual({ one: undefined, naming: [] })
    const both = cardsFor([forPump, { ...beds!, tasks: ['pump-worker'] } as OrgThread], 'pump-worker')
    expect(both.one).toBeUndefined()
    expect(both.naming).toHaveLength(2)
  })
})

describe('a pointer to one of two decisions', () => {
  const beds = pointer({ decisionId: 'ask-beds01', askKey: exactWords(OLDER) })
  it('says the one it was set on, while that one waits', () => {
    expect(pointedAt(two(), beds)?.ask).toBe(OLDER)
  })
  it('one whose decision is over is not held by the other', () => {
    const t = card([asked(5, 'A2', 'ask-beds01', OLDER, ['Larch', 'Oak'], { ask: OLDER, keptOpen: undefined, undecided: undefined, acted: { at: at(6), how: 'done' } }), asked(10, 'A3', 'ask-pump01', WORDS, PICKS)])
    expect(cardPointed(owner, [t], beds)).toBeUndefined()
    expect(onceAsked(t, OLDER)).toBe(true)
  })
  it('one an older version keyed by the later answer still holds', () => {
    expect(pointedAt(card(), pointer({ decisionId: undefined, askKey: exactWords(LATER) }))?.ask).toBe(Q)
  })
})

describe('a decision that is over', () => {
  it('thread_get says which question his words with no answer yet came on, never as one that waits', () => {
    const his = card([], { ask: Q })
    his.messages = [{ ...his.messages[1]!, answer: undefined, replies: [] } as never]
    expect(threadRead(his)).toMatchObject({ state: 'working', ask_replied: Q })
    expect(threadRead(his)).not.toHaveProperty('ask')
    expect(threadRow(his)).not.toHaveProperty('ask')
  })
  const over = () => card([asked(10, 'A2', 'ask-pump01', WORDS, PICKS, { ask: Q, acted: { at: at(15), how: 'choice', pick: { label: 'Carry on' } } })], { ask: Q, state: 'answered' })
  it('is named beside his pick in thread_get, once, and beside no other message of his', () => {
    const t = over(), pick = { id: 'tm-00000000000f', at: at(15), text: 'Carry on', via: 'follow-up', req: 9, answers: { ask_id: 'ask-pump01' } } as never
    t.messages = [...t.messages, pick]
    for (const view of [threadRead(t), threadRead(t, { message: 'tm-00000000000f' })]) {
      const rows = (view.messages_shown as Array<{ id: string; to_question?: string }>).filter((m) => m.to_question)
      expect(rows.map((m) => [m.id, m.to_question])).toEqual([['tm-00000000000f', Q]])
    }
  })
  it('is named by none of them', () => {
    expect(asksDecision(over())).toBe(false)
    expect(waitingDecision(over())).toBeUndefined()
    expect(threadCounts([over()], Date.parse(at(40))).ask).toBeUndefined()
    expect(threadRead(over())).not.toHaveProperty('ask')
    expect(threadRead(over())).not.toHaveProperty('ask_replied')
    expect(threadRow(over())).not.toHaveProperty('ask')
    expect(threadItemText(over())).toBe('Answer the thread "Pump"')
  })
})
