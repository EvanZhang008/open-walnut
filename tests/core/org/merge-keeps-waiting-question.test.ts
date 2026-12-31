/**
 * A merge said to be "the same" decision keeps the question the kept card waited on (threads-model.ts mergeThreads, thread-merge-way.ts
 * carriedDecision). The merged card held another task's question (its place, reportAsk): that place goes along, and the kept card's
 * own question, its words, choices, id and kind stay what he answers. Only a needs that IS the task's question by its id, or the
 * caller's word for a place of the node's own question, holds it once as that question. Made-up garden cards.
 */
import { describe, expect, it } from 'vitest'
import { mergeThreads, type OrgThread, type ThreadsFile } from '../../../src/core/org/threads-model.js'

const at = (m: number) => new Date(Date.parse('2026-12-30T12:00:00.000Z') + m * 60_000).toISOString()
const OPTIONS = [{ label: 'The north corner' }, { label: 'By the shed' }, { label: 'Not this year' }]
const waiting = (askId: string): OrgThread => ({
  id: 'th-0b0000000001', title: 'The fruit cage', titled: true, state: 'needs', createdAt: at(0), updatedAt: at(5), by: 'human',
  reply: 'Where does the fruit cage go? The north corner is sheltered.', replyAt: at(5), needsAt: at(5), askId, userKind: 'user_own', options: OPTIONS,
  messages: [{ id: 'tm-0b0000000001', at: at(0), text: 'Where should the fruit cage go?', via: 'chat', req: 1, replies: [{ id: 'rp-0b0000000001', name: 'A1', at: at(5), filedAt: at(5), kind: 'ask', from: 'ask', text: 'Where does the fruit cage go? The north corner is sheltered.', ask: 'Where does the fruit cage go?', askId, options: OPTIONS.map((o) => o.label), userKind: 'user_own' }] }],
} as unknown as OrgThread)
/** The card Walnut opened for task C's question, brought up by hand, no longer asking there. */
const taskAsk = (id: string): OrgThread => ({
  id: 'th-0a0000000001', title: 'Which net goes over the chard?', titled: true, state: 'pending', createdAt: at(1), updatedAt: at(2), by: 'task:task-c',
  opener: { text: 'The fine net keeps the birds off.', at: at(1), from: 'task', by: 'task:task-c' }, messages: [],
  askThread: { id, at: at(1) }, reportAsk: { id, ask: 'Which net goes over the chard?', at: at(1), options: [{ label: 'The fine net' }, { label: 'No net' }] },
  movedFrom: { task: 'task-c', title: 'Chard', at: at(3), by: 'task:task-t', kind: 'hand', why: 'One matter for the lead.' },
} as unknown as OrgThread)
/** `from` merged into `into` as one decision on task T, whose own status asks `ownAsk` ('' for nothing). */
const merged = (into: OrgThread, from: OrgThread, ownAsk: string): OrgThread => {
  const file = { version: 1, taskId: 'task-t', threads: [into, from] } as unknown as ThreadsFile
  return mergeThreads(file, from.id, into.id, 'task:task-t' as never, at(4), { sameDecision: true, ownAsk }).file.threads.find((t) => t.id === into.id)!
}

describe('a merge said to be the same decision, into a card that waits on him', () => {
  it('another task\'s question: the kept card\'s own question stays, with its words, choices, id and kind; the place goes along', () => {
    const kept = merged(waiting('ak-0b00000001'), taskAsk('ask-0a0001'), '')
    expect({ state: kept.state, askId: kept.askId, userKind: kept.userKind, options: kept.options?.map((o) => o.label), reply: kept.reply, needsAt: kept.needsAt })
      .toEqual({ state: 'needs', askId: 'ak-0b00000001', userKind: 'user_own', options: OPTIONS.map((o) => o.label), reply: waiting('ak-0b00000001').reply, needsAt: at(5) })
    expect([kept.reportAsk?.id, kept.askThread?.id]).toEqual(['ask-0a0001', 'ask-0a0001'])
  })

  it('the node\'s own question said to be one with it: held once, as that question, as before', () => {
    const kept = merged(waiting('ak-0b00000001'), taskAsk('ask-0a0001'), 'ask-0a0001')
    expect({ state: kept.state, askId: kept.askId, options: kept.options, reportAsk: kept.reportAsk?.id }).toEqual({ state: 'working', askId: undefined, options: undefined, reportAsk: 'ask-0a0001' })
    // The question it takes the place of is no lost text: it stays on the card as the message that asked it, its words and choices.
    const asked = kept.messages.flatMap((m) => (m as { replies?: Array<{ kind?: string; ask?: string; options?: string[]; text?: string }> }).replies ?? []).find((r) => r.kind === 'ask')
    expect(asked && { ask: asked.ask, options: asked.options, text: asked.text }).toEqual({ ask: 'Where does the fruit cage go?', options: OPTIONS.map((o) => o.label), text: waiting('ak-0b00000001').reply })
  })

  it('a needs that is the task\'s question by its id is held once, as the task\'s own question', () => {
    const kept = merged(waiting('ask-0a0001'), taskAsk('ask-0a0001'), '')
    expect({ state: kept.state, askId: kept.askId, options: kept.options, reportAsk: kept.reportAsk?.id }).toEqual({ state: 'working', askId: undefined, options: undefined, reportAsk: 'ask-0a0001' })
  })
})
