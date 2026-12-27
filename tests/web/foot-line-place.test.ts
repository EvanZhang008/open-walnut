/**
 * A line he sends from the card's foot stands from his press on where the server files it (web foot-sent.ts; the rule:
 * src/core/org/same-question.ts typedAt). 2026-12-27: under words of the agent's that name none of his questions the foot kept
 * the message those words are kept under and not their name, so his line was drawn in that question's Request and moved to a
 * box of its own once the server had it. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread, OrgThreadMessage } from '../../web/src/api/org-threads'
import { requestGroups } from '../../src/core/org/request-groups'
import { typedAt } from '../../src/core/org/same-question'
import { boxReplyRef } from '../../web/src/components/org/box-reply-ref'
import { footSent, withFootSent } from '../../web/src/components/org/foot-sent'
import type { CardBox } from '../../web/src/components/org/thread-card-boxes-model'

type Raw = Record<string, any>
const at = (min: number) => new Date(Date.parse('2026-12-01T08:00:00.000Z') + min * 60_000).toISOString()
const reply = (name: string, id: string, min: number, text: string, more: Raw = {}): Raw => ({ name, id, at: at(min), filedAt: at(min), kind: 'answer', text, from: 'answer', ...more })
const his = (id: string, req: number, min: number, text: string, more: Raw = {}): Raw => ({ id, req, round: 'A', at: at(min), text, via: 'follow-up', ...more })
const SHELF = 'tm-0000000000a1', VALVE = 'tm-0000000000b2', ANSWER = 'rp-0000000000a1', NONE = 'rp-0000000000b2'
/** Two questions wait, and words that name neither are kept under the newer one. A thread id for each test: the page keeps its sends by it. */
let no = 0
const thread = (): OrgThread => ({
  id: `th-${String(++no).padStart(12, '0')}`, title: 'Two beds', state: 'working', createdAt: at(0), updatedAt: at(20),
  messages: [his(SHELF, 1, 1, 'Which shelf was wet?', { replies: [reply('A1', ANSWER, 2, 'The lower one.')] }), his(VALVE, 2, 5, 'Is the valve warm?', { replies: [reply('A1', NONE, 9, 'All of it stayed dry.', { noAnswer: true })] })],
}) as unknown as OrgThread
const box = (t: OrgThread, id: string, name: string, more: Partial<CardBox<OrgThreadMessage>> = {}): CardBox<OrgThreadMessage> => {
  const m = t.messages.find((x) => x.id === id)! as unknown as Raw, r = m.replies.find((x: Raw) => x.name === name)
  return { key: `#${m.req} ${name}`, ackId: `#${m.req} ${name}`, kind: 'update', messages: [m], text: r.text, at: r.at, ack: null, ...more } as unknown as CardBox<OrgThreadMessage>
}
const boxOf = (t: OrgThread, id: string): readonly string[] => requestGroups(t as never).find((g) => g.ids.includes(id))!.ids
const drawnOf = (t: OrgThread) => t.messages.at(-1)!.id

describe('a line from the card foot, drawn from his press on', () => {
  it('under words that answer none of his: a box of its own, as the server files what it names', () => {
    const t = thread(), item = box(t, VALVE, 'A1'), drawn = withFootSent(t, [footSent(t, 'Is the tap by the wall shut?', undefined, item)])
    expect(boxOf(drawn, drawnOf(drawn))).toEqual([drawnOf(drawn)])
    const ref = boxReplyRef(t, item)!
    expect(ref).toMatchObject({ re: VALVE, replies: ['A1'] })
    expect(typedAt(t.messages as never, { id: 'tm-new', re: ref.re, reReplies: ref.replies } as never).re).toBe(NONE)
  })
  it('two lines there are one, and in no question of his', () => {
    const t = thread(), item = box(t, VALVE, 'A1'), sent = ['Is the tap by the wall shut?', 'The one with the blue tag.'].map((words) => footSent(t, words, undefined, item)), drawn = withFootSent(t, sent), last = drawn.messages.slice(-2) as unknown as Raw[]
    expect(last[0]!.req).toBe(last[1]!.req)
    expect(boxOf(drawn, last[0]!.id)).toEqual(last.map((m) => m.id))
  })
  it('under the answer to a question of his: in the Request of that question', () => {
    const t = thread(), drawn = withFootSent(t, [footSent(t, 'The left end of it?', undefined, box(t, SHELF, 'A1'))])
    expect(boxOf(drawn, drawnOf(drawn))).toEqual([SHELF, drawnOf(drawn)])
  })
})
