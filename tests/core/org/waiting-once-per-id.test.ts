/**
 * A card waits on him for each question once (asked-answer.ts waitingOnCard): a message that asks the card's own question under
 * its id, left open as a merge files the one it brings, is that question, not a second one beside it. Listed twice, a rule that
 * keeps a decision id only where exactly one question waits would read two and drop it. Made-up garden cards.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { waitingOnCard } from '../../../src/core/org/asked-answer.js'
import { requestResponseNow, setRequestResponse } from '../../../src/core/org/request-response-switch.js'
import type { OrgThread } from '../../../src/core/org/threads-model.js'

const card = (messageAsks: string): OrgThread => ({
  id: 'th-0a0000000007', title: 'Which net goes over the chard?', state: 'needs', createdAt: '2026-12-31T06:40:00.000Z', updatedAt: '2026-12-31T08:10:00.000Z', askId: 'ask-q00007',
  messages: [{ id: 'tm-0c0000000007', at: '2026-12-31T07:10:00.000Z', text: 'Where should the cage go?', req: 1, replies: [{ name: 'A1', filedAt: '2026-12-31T08:10:00.000Z', at: '2026-12-31T08:00:00.000Z', text: 'North is sheltered.', kind: 'ask', from: 'ask', askId: messageAsks, id: 'rp-90b2dcae64ee', undecided: true }] }],
} as unknown as OrgThread)

describe('a card waits on him for each question once', () => {
  // A card's questions are read message by message (threads_request_response).
  let was = false
  beforeAll(() => { was = requestResponseNow(); setRequestResponse(true) })
  afterAll(() => setRequestResponse(was))
  it('its own question, also asked by a message left open under its id, is listed once', () => {
    expect(waitingOnCard(card('ask-q00007')).map((w) => w.id)).toEqual(['ask-q00007'])
  })
  it('a card no message of which asks its question lists it once, from its own fields', () => {
    const t = card('ask-q00007')
    expect(waitingOnCard({ ...t, messages: t.messages.map((m) => ({ ...m, replies: [] })) } as OrgThread).map((w) => w.id)).toEqual(['ask-q00007'])
  })
})
