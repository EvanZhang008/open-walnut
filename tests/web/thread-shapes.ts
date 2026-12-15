/**
 * Generated threads for the guards that walk every shape a card comes in
 * (tests/web/results-ack-guard.test.ts, tests/web/thread-sweep-ack-guard.test.ts): each state, answers
 * of every kind the writers file (a result, holding words short and long, a hand-off, with a part and
 * without), read or not, sent from the chat or as a Follow up, a second message of his of each kind, a
 * description, words from before the recorded moment (MOMENT), and his choice on a decision that left
 * the node's first post unread; on request, results from before that moment too (OLD_RESULTS).
 * Invented garden data.
 */
import type { ViewMessage, ViewThread } from '../../src/core/org/thread-view'

/** The moment threads_holding_ack came on in these tests. */
export const MOMENT = '2026-12-01T00:00:00.000Z'
export const NOW = Date.parse('2026-12-09T12:00:00.000Z')

export const T0 = '2026-12-09T09:00:00.000Z'
export const T1 = '2026-12-09T09:01:00.000Z'
export const T2 = '2026-12-09T11:00:00.000Z'
export const OLD0 = '2026-11-30T09:00:00.000Z'
export const OLD1 = '2026-11-30T09:01:00.000Z'
export const LONG = 'The north bed gets the tomatoes and the beans; the soil there tested at pH 6.5 and drains well after rain, and the stakes are ordered for Friday.'
export const ANSWERS: Record<string, ViewMessage['answer'] | undefined> = {
  none: undefined,
  result: { text: 'Cut the hedge in March.', at: T1, part: true },
  short: { text: 'On it.', at: T1, part: true, interim: true },
  long: { text: LONG, at: T1, part: true, interim: true },
  handedShort: { text: 'Handed to the pump task.', at: T1, part: true, interim: true, handedTo: ['task-pump'] },
  handedLong: { text: LONG, at: T1, part: true, interim: true, handedTo: ['task-pump'] },
  handedEmpty: { text: '', at: T1, part: true, interim: true, handedTo: ['task-pump'] },
  oldShort: { text: 'On it.', at: OLD1, part: true, interim: true },
  oldLong: { text: LONG, at: OLD1, part: true, interim: true },
  // As the writers file them with no part: a hand-off line (handOffHold: the whole reply, interim and
  // handedTo), and holding lines a turn filed outside a part.
  handOff: { text: 'Handed to the pump task with your words.', at: T1, interim: true, handedTo: ['task-pump'] },
  handOffLong: { text: LONG, at: T1, interim: true, handedTo: ['task-pump'] },
  handOffNone: { text: 'Handed on.', at: T1, interim: true, handedTo: [] },
  shortNoPart: { text: 'On it.', at: T1, interim: true },
  longNoPart: { text: LONG, at: T1, interim: true },
  oldHandOff: { text: 'Handed to the pump task with your words.', at: OLD1, interim: true, handedTo: ['task-pump'] },
}
/**
 * Results (no holding words) written before MOMENT and before every other word of the generated
 * threads: unread, they are the words a card held from before a later switch came on (the sweep's
 * older side, tests/web/thread-sweep-ack-guard.test.ts). Not in ANSWERS: a guard asks for them.
 */
export const OLD_RESULTS: Record<string, ViewMessage['answer'] | undefined> = {
  oldResult: { text: 'Mulch the hedge before the frost.', at: OLD1, part: true },
  oldResultNoPart: { text: 'The hedge was mulched in November.', at: OLD1 },
}
export type T = ViewThread & { id: string; title: string; state: string; createdAt: string; updatedAt: string; doneAt?: string }

/** Every shape, one per answer kind of `answers` (ANSWERS; a guard may add more kinds, such as OLD_RESULTS). */
export function shapes(answers: Record<string, ViewMessage['answer'] | undefined> = ANSWERS): Array<{ name: string; t: T }> {
  const out: Array<{ name: string; t: T }> = []
  for (const state of ['answered', 'working', 'pending', 'new', 'needs']) for (const [ak, a] of Object.entries(answers)) for (const read of [false, true]) for (const via of ['chat', 'follow-up']) for (const second of ['none', 'unanswered', 'boxAsk', 'answered']) for (const desc of [false, true]) {
    if (read && !a) continue
    const old = ak.startsWith('old')
    const msgs: ViewMessage[] = [{ id: 'tm-q1', at: old ? OLD0 : T0, text: 'where do the tomatoes go?', via, ...(via === 'chat' ? { readsNothing: true } : {}), ...(a ? { answer: a } : {}), ...(read && a ? { readAt: a.at } : {}) }]
    if (second === 'unanswered') msgs.push({ id: 'tm-q2', at: T2, text: 'and the hedge?', via: 'chat', readsNothing: true })
    if (second === 'boxAsk') msgs.push({ id: 'tm-q2', at: T2, text: 'which day?', via: 'follow-up', inBox: true, re: 'tm-q1', notLive: true, readsNothing: true } as ViewMessage)
    if (second === 'answered') msgs.push({ id: 'tm-q2', at: T2, text: 'and the roses?', via: 'chat', readsNothing: true, answer: { text: 'Prune the roses after the frost.', at: '2026-12-09T11:01:00.000Z', part: true } })
    const t = { id: 'th-000000a11001', title: 'The north bed', state, createdAt: old ? OLD0 : T0, updatedAt: T2, messages: msgs,
      ...(desc ? { reply: 'The beds are planned for spring.', replyAt: '2026-12-09T09:30:00.000Z', replyIs: 'reply' } : {}) } as T
    out.push({ name: `${state}/${ak}/${read ? 'read' : 'unread'}/${via}/${second}/${desc ? 'desc' : '-'}`, t })
  }
  // His choice on its decision (threads_choice_reads_box) left the node's opening post, and the update, unread.
  for (const state of ['working', 'pending', 'new']) for (const desc of [false, true]) {
    const t = { id: 'th-000000a11001', title: 'The north bed', state, createdAt: T0, updatedAt: T2,
      opener: { text: 'The north bed is dug and ready for planting.', at: T0, from: 'node' },
      messages: [{ id: 'tm-q1', at: T2, text: 'Plant the tomatoes there', via: 'follow-up', chose: true, notLive: true, readsNothing: true }],
      ...(desc ? { reply: 'The beds are planned for spring.', replyAt: '2026-12-09T09:30:00.000Z', replyIs: 'reply' } : {}) } as T
    out.push({ name: `${state}/chose/unread/follow-up/none/${desc ? 'desc' : '-'}`, t })
  }
  return out
}
