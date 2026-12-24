/** Which replies a press on a box names (src/core/org/thread-press-replies.ts). Made-up garden threads. */
import { describe, expect, it } from 'vitest'
import { pressedReplies } from '../../../src/core/org/thread-press-replies.js'

const at = (min: number) => new Date(Date.UTC(2026, 0, 5, 8) + min * 60_000).toISOString()
const reply = (n: number, min: number, extra: object = {}) => ({ id: `rp-${String(n).padStart(12, '0')}`, n, name: `A${n}`, kind: 'answer', text: `Bed ${n} is dug.`, at: at(min), filedAt: at(min), from: 'summary', placed: true, ...extra })
const his = (id: string, req: number, min: number, replies: object[], extra: object = {}) => ({ id, req, round: 'A', via: 'chat', at: at(min), text: 'Is it dug?', replies, ...extra })
const thread = (messages: object[]) => ({ id: 'th-garden000001', title: 'Beds', state: 'answered', tno: 1, createdAt: at(0), updatedAt: at(60), messages }) as never

describe('the last unread words of a thread', () => {
  it('an answer that came by a card line has no slot on his message: its reply is read, and the message is not handed to the old marks', () => {
    const t = thread([his('tm-beans', 1, 1, [reply(1, 5)])])
    expect(pressedReplies(t, [{ id: 'tm-beans', at: at(5) }])).toEqual({ answers: [], replies: [{ req: 1, name: 'A1' }] })
  })

  it('one with a slot is still named to them, so the press ends the card as any last one does', () => {
    const answer = { text: 'Bed 1 is dug.', at: at(5), readAt: at(6) }
    const t = thread([his('tm-beans', 1, 1, [reply(1, 5, { from: 'answer', acted: { how: 'ack', at: at(6) } }), reply(2, 9)], { answer })])
    expect(pressedReplies(t, [{ id: 'tm-beans', at: at(9) }])).toEqual({ answers: [{ id: 'tm-beans', at: at(9) }], replies: [{ req: 1, name: 'A2' }] })
  })
})
