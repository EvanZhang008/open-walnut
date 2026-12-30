/**
 * What a card said before its task's question was put is no part of that question (src/core/org/held-ask-view.ts): it stands as its own
 * message. Told by the message the card names and by time, never by the words. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { heldOn } from '../../../src/core/org/held-ask-view.js'

const at = (min: number) => new Date(Date.parse('2026-12-20T08:00:00.000Z') + min * 60_000).toISOString()
const OLD = 'The north bed is dug. Put the first net over it.', ASK = 'Which net goes over the south bed?', WHY = 'The south bed gets the finer net.'
const card = (min: number, more: object = {}, reply: object = {}) => ({
  id: 'th-0c1b2c3d4e5f', title: 'Nets', state: 'answered', createdAt: at(0), updatedAt: at(130), reply: OLD, replyAt: at(min), last: 'rp-0c1b2c3d4e5f', reportAsk: { id: 'ask-net1', at: at(120), ask: ASK, explained: WHY },
  messages: [{ id: 'tm-0c1b2c3d4e5f', at: at(0), text: 'How are the beds?', via: 'chat', by: 'human', req: 1, round: 'A', replies: [{ name: 'A1', id: 'rp-0c1b2c3d4e5f', n: 1, at: at(min), filedAt: at(min), kind: 'answer', from: 'answer', text: OLD, placed: true, ...reply }] }], ...more,
})
const held = (t: object) => heldOn(t as never, { id: 'ask-net1', ask: ASK, more: WHY } as never, at(120)) as unknown as { reply: string; heldAsk: { reply?: string }; messages: Array<{ replies: Array<{ text: string; acted?: unknown }> }> }

describe('a card that holds its task\'s question', () => {
  it('says the question and its explanation alone: the answer from before it stands as its own message, not read', () => {
    const t = held(card(0))
    expect([t.reply, t.heldAsk.reply]).toEqual([`${ASK}\n\n${WHY}`, undefined])
    expect(t.messages[0]!.replies.map((r) => [r.text, r.acted])).toEqual([[OLD, undefined]])
  })
  it('keeps with it what the card said since the question was put, and what is that question', () => {
    for (const t of [card(125), card(120), card(0, {}, { kind: 'ask', askId: 'ask-net1' }), card(0, {}, { kind: 'update', explains: 'ask-net1' })]) expect(held(t).reply).toBe(`${ASK}\n\n${WHY}\n\n${OLD}`)
  })
  it('keeps with it the words of a card that names no message that says them, which stand nowhere else', () => {
    for (const last of [undefined, 'rp-0c1b2c3d4e00']) expect(held(card(0, { last })).reply).toBe(`${ASK}\n\n${WHY}\n\n${OLD}`)
    // The message it names says less than the card.
    expect(held(card(0, {}, { text: 'The north bed is dug.' })).reply).toBe(`${ASK}\n\n${WHY}\n\n${OLD}`)
  })
})
