/**
 * The fixed words his Acknowledge of a decision sends (src/core/org/decision-ack.ts) are for the task that asked. No card, list or
 * view draws them as a message of his, and the question he closed is none he answered. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { DECISION_ACK_TEXT } from '../../src/core/org/decision-ack'
import { answersIn } from '../../web/src/components/org/decision-answer'
import { withDecidedQuestions } from '../../web/src/components/org/request-decided'
import { endedOf, endedWord } from '../../web/src/components/org/decision-ended'
import { answeredWord } from '../../web/src/components/sessions/chat-thread-card-grey'
import type { OrgThread } from '../../web/src/api/org-threads'

const at = (min: number) => new Date(Date.parse('2026-12-27T09:00:00.000Z') + min * 60_000).toISOString()
const ask = { id: 'rp-0000000000a1', name: 'A1', at: at(5), filedAt: at(5), kind: 'ask', from: 'ask', text: 'Both are free.', ask: 'Which bed takes the bulbs?', askId: 'ask-a', options: ['South', 'North'], placed: true }
const threadWith = (text: string, acted: object) => ({
  id: 'th-0000000000a0', title: 'Bulbs', state: 'answered', createdAt: at(0), updatedAt: at(9),
  messages: [
    { id: 'tm-0000000000a1', at: at(0), text: 'where do the bulbs go', via: 'chat', req: 1, round: 'A', replies: [{ ...ask, acted: { at: at(9), ...acted } }] },
    { id: 'tm-0000000000a2', at: at(9), text, via: 'follow-up', act: true, readsNothing: true, onQuestion: { askId: 'ask-a' } },
  ],
}) as unknown as OrgThread
const boxesOf = (t: OrgThread, under?: string) => ({ decision: null, earlier: [], open: t.messages.map((m, i) => ({ key: m.id, ackId: m.id, kind: 'answer', messages: [m], text: i ? under : 'Both are free.', at: m.at, ack: null, asked: m.at })) }) as unknown as Parameters<typeof withDecidedQuestions>[0]

describe('his Acknowledge of a decision', () => {
  const acked = threadWith(DECISION_ACK_TEXT, { how: 'close', ended: true })

  it('is no message of his on the card, and answers nothing', () => {
    expect(withDecidedQuestions(boxesOf(acked), acked).open.map((b) => b.messages.map((m) => m.id))).toEqual([['tm-0000000000a1']])
    expect(answersIn(acked).size).toBe(0)
  })

  it('leaves what the agent said under it', () => {
    const open = withDecidedQuestions(boxesOf(acked, 'Then I plant neither.'), acked).open
    expect(open.map((b) => [b.text, b.messages.length])).toEqual([['Both are free.', 1], ['Then I plant neither.', 0]])
  })

  it('words of his own stay', () => {
    const said = threadWith('South, by the gate', { how: 'reply' })
    expect(withDecidedQuestions(boxesOf(said), said).open).toHaveLength(2)
    expect(answersIn(said).size).toBe(1)
  })

  it('says Acknowledged wherever a card says how its question ended, and Replied only for his own words', () => {
    const endedBy = (t: OrgThread) => endedOf({ ...t, status5: { ended: { [ask.id]: 'replied' } } } as never, ask.id)!
    const own = threadWith('South, by the gate', { how: 'reply' })
    expect([endedWord(endedBy(acked)), answeredWord(endedBy(acked))]).toEqual(['Acknowledged', 'Acknowledged'])
    expect([endedWord(endedBy(own)), answeredWord(endedBy(own))]).toEqual(['Replied', 'Replied'])
  })
})
