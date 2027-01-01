/**
 * The web's side of "his Acknowledge never closes a card that still owes him an answer"
 * (threads_reply_is_card; core/org/thread-answer-ack.ts owesHim): the drawing before the server
 * answers (thread-left.ts answersReadOn) files the card as the server does, back to working and never
 * closed; the boxed card draws his question as "No answer yet" with no Acknowledge on it; and the card
 * leaves For your information for Working, so it is never listed for him with nothing to press. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardView, listedForHim, setReadsNothingRead, type ViewMessage, type ViewThread } from '../../src/core/org/thread-view'
import { threadGroupOf } from '../../src/core/org/thread-groups'
import { boxesOfCard } from '../../web/src/components/org/thread-card-boxes-model'
import { answersReadOn, answersTakeCard } from '../../web/src/components/org/thread-left'
import type { OrgThread } from '../../web/src/api/org-threads'
import { named } from '../../src/core/org/which-message-name.js'

const NOW = Date.parse('2026-11-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const CEDAR = 'Cedar: it lasts twenty years in wet ground and needs no paint.'
/** q1 answered and unread, q2 typed in the chat with no answer yet; the node called the card answered. */
const card = (q2 = 'And how far apart should the posts stand?'): OrgThread => named({
  id: 'th-000000f00011', title: 'Fence posts', state: 'answered', createdAt: at(60), updatedAt: at(10), reply: CEDAR, replyAt: at(40), replyIs: 'reply',
  messages: [
    { id: 'tm-f00011', at: at(50), text: 'Which wood for the posts?', via: 'chat', readsNothing: true, answer: { text: CEDAR, at: at(40), part: true } },
    { id: 'tm-f00012', at: at(20), text: q2, via: 'chat', readsNothing: true },
  ],
} as unknown as OrgThread)
const SEEN = [{ id: 'tm-f00011', at: at(40) }]
const boxes = (raw: OrgThread, t = named(raw)) => boxesOfCard(t as unknown as ViewThread<ViewMessage>, cardView(t as unknown as ViewThread<ViewMessage>, new Set(), { reply: true }), new Set(), false, NOW)

beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))

describe('a card that still owes him an answer, on the web', () => {
  it('before his press: For your information, the answer with its Acknowledge, his question "No answer yet" with none', () => {
    const t = card()
    expect(threadGroupOf(t, listedForHim([t], NOW).length > 0, NOW)).toBe('read')
    const b = boxes(t)
    expect(b.open.map((x) => [x.kind, x.key, !!x.ack])).toEqual([['answer', 'tm-f00011', true], ['waiting', 'tm-f00012', false]])
  })

  it('his press of the answer\'s box is drawn as the server files it: open, working, out of For your information', () => {
    const t = card()
    const after = answersReadOn(t, SEEN, at(5))!
    expect(after.closed).toBeUndefined()
    expect(after.state).toBe('working')
    expect(answersTakeCard(t, SEEN, [t], NOW)).toBe(true)
    expect(listedForHim([after], NOW)).toEqual([])
    expect(threadGroupOf(after, false, NOW)).toBe('working')
    // His question is still drawn, as one that waits for its answer, with nothing to press on it.
    expect(boxes(after).open.map((x) => [x.kind, x.key, !!x.ack])).toEqual([['waiting', 'tm-f00012', false]])
  })

  it('his words the agent marked as asking nothing: the press closes the card; unmarked, they wait as any words', () => {
    const marked = card('thanks')
    marked.messages[1] = { ...marked.messages[1]!, asksNothing: { by: 'task:fence', at: at(15) } }
    expect(answersReadOn(marked, SEEN, at(5))!.closed).toMatchObject({ how: 'acked', by: 'human' })
    expect(answersReadOn(card('thanks'), SEEN, at(5))!.closed).toBeUndefined()
  })
})
