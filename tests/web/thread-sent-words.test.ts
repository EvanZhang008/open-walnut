/**
 * His words on a card of a thread below are read from the thread's record, never from the card's
 * own memory (web/src/components/org/ThreadSentWords.tsx; 2026-11-20: a reply sent on a card
 * vanished after a redraw while the card stayed, so the card lost its history).
 *
 * Guard: fails when PoppedThreadCard draws a reply it sent from anything but ThreadSentWords (a
 * card-local echo comes back), or when the selector drops a reply still on its way.
 */
import { describe, it, expect } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { deliveryNote, wordsNotAnswered } from '../../web/src/components/org/ThreadSentWords'
import { heardOn } from '../../web/src/components/org/thread-drawn-now'
import { drawLeft, leftMark } from '../../web/src/components/org/thread-left'
import type { OrgThread, OrgThreadMessage } from '../../web/src/api/org-threads'

const base = (over: Partial<OrgThread> = {}): OrgThread => ({
  id: 'th-aaaaaaaaaaaa', title: 'Garden fence paint', state: 'working', messages: [],
  createdAt: '2026-11-20T10:00:00.000Z', updatedAt: '2026-11-20T10:30:00.000Z', by: 'task:t1', ...over,
})
const answered: OrgThreadMessage = {
  id: 'tm-111111111111', at: '2026-11-20T10:05:00.000Z', text: 'Which colour is left?', via: 'chat',
  answer: { text: 'Green and white are left.', at: '2026-11-20T10:06:00.000Z' },
}

describe('his words on a card, from the record', () => {
  it('a reply on its way shows after a redraw, with nothing kept by the card', () => {
    const reply: OrgThreadMessage = { id: 'tm-222222222222', at: '2026-11-20T10:20:00.000Z', text: 'Paint it green, just do it', via: 'follow-up', delivery: { state: 'claimed', at: '2026-11-20T10:20:02.000Z' } }
    const t = base({ reply: 'Green or white for the fence?', replyAt: '2026-11-20T10:10:00.000Z', messages: [answered, reply] })
    expect(wordsNotAnswered(t).map((m) => m.text)).toEqual(['Paint it green, just do it'])
  })

  it('a reply still on its way shows even when the summary was rewritten after it', () => {
    const reply: OrgThreadMessage = { id: 'tm-333333333333', at: '2026-11-20T10:20:00.000Z', text: 'White then', via: 'follow-up', delivery: { state: 'pending', at: '2026-11-20T10:20:00.000Z' } }
    const t = base({ reply: 'Waiting for the paint shop.', replyAt: '2026-11-20T10:25:00.000Z', messages: [answered, reply] })
    expect(wordsNotAnswered(t).map((m) => m.id)).toEqual([reply.id])
  })

  it('a delivered reply stays until the node speaks again; then it is history', () => {
    const reply: OrgThreadMessage = { id: 'tm-444444444444', at: '2026-11-20T10:20:00.000Z', text: 'Green', via: 'follow-up', delivery: { state: 'delivered', at: '2026-11-20T10:20:05.000Z' } }
    const t = base({ reply: 'Green or white?', replyAt: '2026-11-20T10:10:00.000Z', messages: [answered, reply] })
    expect(wordsNotAnswered(t).map((m) => m.id)).toEqual([reply.id])
    const later = { ...t, reply: 'Painting it green now.', replyAt: '2026-11-20T10:22:00.000Z' }
    expect(wordsNotAnswered(later)).toEqual([])
    const withAnswer = { ...t, messages: [answered, { ...reply, answer: { text: 'On it.', at: '2026-11-20T10:21:00.000Z' } }] }
    expect(wordsNotAnswered(withAnswer)).toEqual([])
  })

  it('a reply just sent shows once: from the server answer until the record holds it', () => {
    const sent: OrgThreadMessage = { id: 'tm-555555555555', at: '2026-11-20T10:20:00.000Z', text: 'Green', via: 'follow-up', delivery: { state: 'pending', at: '2026-11-20T10:20:00.000Z' } }
    const before = base({ reply: 'Green or white?', replyAt: '2026-11-20T10:10:00.000Z', messages: [answered] })
    expect(wordsNotAnswered(before, [sent]).map((m) => m.id)).toEqual([sent.id])
    const after = { ...before, messages: [answered, { ...sent, delivery: { state: 'claimed' as const, at: '2026-11-20T10:20:01.000Z' } }] }
    expect(wordsNotAnswered(after, [sent]).map((m) => m.delivery?.state)).toEqual(['claimed'])
  })

  it('every reply still on its way shows; only the ones the task already has are capped', () => {
    const on = (i: number): OrgThreadMessage => ({ id: `tm-60000000000${i}`, at: `2026-11-20T10:2${i}:00.000Z`, text: `Reply ${i}`, via: 'follow-up', delivery: { state: i === 0 ? 'claimed' : 'delivered', at: `2026-11-20T10:2${i}:01.000Z` } })
    const t = base({ reply: 'Green or white?', replyAt: '2026-11-20T10:10:00.000Z', messages: [answered, ...[0, 1, 2, 3, 4].map(on)] })
    // The oldest is still on its way: it stays, with the newest three the task has.
    expect(wordsNotAnswered(t).map((m) => m.text)).toEqual(['Reply 0', 'Reply 2', 'Reply 3', 'Reply 4'])
  })

  it('a reply he took back, and one an agent wrote for him, say so', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/components/org/ThreadSentWords.tsx'), 'utf8')
    expect(src).toMatch(/withdrawn \? `Taken back before/)
    const back = (wasRead: boolean) => deliveryNote({ id: 'tm-7', at: '2026-11-20T10:20:00.000Z', text: 'Green', via: 'follow-up', delivery: { state: 'dropped', at: '2026-11-20T10:21:00.000Z', withdrawn: true, ...(wasRead ? { wasRead: true } : {}) } } as OrgThreadMessage, 'Garden')
    expect([back(false), back(true)]).toEqual(['Taken back before Garden read it.', 'Taken back. Garden had read it, and was told.'])
    expect(src).toMatch(/Sent for you by another task/)
    const server = fs.readFileSync(path.join(__dirname, '../../src/core/org/thread-reply.ts'), 'utf8')
    expect(server).toMatch(/state: 'dropped', at, withdrawn: true/)
  })

  it('the popped card draws his sent words only through ThreadSentWords', () => {
    const src = fs.readFileSync(path.join(__dirname, '../../web/src/components/org/PoppedThreadCard.tsx'), 'utf8')
    expect(src).toContain('<ThreadSentWords ')
    // The reply it sent is forgotten once the record holds it (a split or move never brings it back).
    expect(src).toMatch(/if \(recorded\) setSent\(\(was\) => was\.filter\(/)
    expect(src).not.toMatch(/org-thread-popped-sent-words|org-thread-unread-by-task/)
  })
})

// 2026-12-20: his one reply was drawn twice on a card of a thread below (threads-pop-up.spec.ts, two
// sent-words): the page's own guess of it (heardOn, id local-...) stayed drawn over the server's record
// that already held it under the server's id. However his words reach the card, they read once.
describe('his one reply draws once, whatever came first', () => {
  const PRESS = '2026-11-20T10:20:00.000Z'
  const WORDS = 'Paint the fence green, just do it'
  const guess: OrgThreadMessage = { id: `local-${PRESS}`, at: PRESS, text: WORDS, via: 'follow-up' }
  const filed: OrgThreadMessage = { id: 'tm-777777777777', at: '2026-11-20T10:20:01.500Z', text: WORDS, via: 'follow-up', delivery: { state: 'pending', at: '2026-11-20T10:20:01.500Z' } }
  const asked = { reply: 'Green or white?', replyAt: '2026-11-20T10:10:00.000Z' }

  it('the guess and the filed message: only the filed one', () => {
    const t = base({ ...asked, messages: [answered, filed, guess] })
    expect(wordsNotAnswered(t).map((m) => m.id)).toEqual([filed.id])
  })

  it('the guess and the server answer for the same press, before the record holds it: only the answer', () => {
    const t = base({ ...asked, messages: [answered, guess] })
    expect(wordsNotAnswered(t, [filed]).map((m) => m.id)).toEqual([filed.id])
  })

  it('a message listed twice (a read and an event): once, as its later copy', () => {
    const read = { ...filed, delivery: { state: 'delivered' as const, at: '2026-11-20T10:20:09.000Z' } }
    const t = base({ ...asked, messages: [answered, filed, read] })
    expect(wordsNotAnswered(t, [filed]).map((m) => [m.id, m.delivery?.state])).toEqual([[filed.id, 'delivered']])
  })

  it('the same words an agent sent for him do not hide his own guess', () => {
    const forHim: OrgThreadMessage = { ...filed, id: 'tm-999999999999', delivery: { state: 'pending', at: filed.at, by: 'task:t2' } }
    expect(wordsNotAnswered(base({ ...asked, messages: [answered, forHim, guess] })).map((m) => m.id)).toEqual([forHim.id, guess.id])
  })

  it('the guess alone still shows, and the same words he said long before do not hide it', () => {
    expect(wordsNotAnswered(base({ ...asked, messages: [answered, guess] })).map((m) => m.id)).toEqual([guess.id])
    const before: OrgThreadMessage = { ...filed, id: 'tm-888888888888', at: '2026-11-20T10:12:00.000Z', delivery: { state: 'delivered', at: '2026-11-20T10:12:05.000Z' } }
    expect(wordsNotAnswered(base({ ...asked, messages: [answered, before, guess] })).map((m) => m.id)).toEqual([before.id, guess.id])
  })

  it('the mark drawn over the record that holds his words adds no guess (heardOn at his press)', () => {
    const t = base({ ...asked, messages: [answered, filed] })
    expect(heardOn(t, undefined, WORDS, PRESS).messages.map((m) => m.id)).toEqual([answered.id, filed.id])
    // Before the record holds them, the guess is drawn.
    expect(heardOn(base({ ...asked, messages: [answered] }), undefined, WORDS, PRESS).messages.map((m) => m.id)).toEqual([answered.id, guess.id])
  })

  it('the store mark over the server record that holds his words draws them once, at every redraw', () => {
    // His press marks the card (useOrgThreads.ts leave: its view is heardOn at his press); the server's
    // answer then lays its record under the mark, and the mark is drawn again on each redraw.
    const pressed = base({ ...asked, state: 'needs', messages: [answered] })
    const marks = new Map([[pressed.id, leftMark(pressed, 'reply', (t: OrgThread) => heardOn(t, undefined, WORDS, PRESS))]])
    const at = Date.now()
    expect(drawLeft([pressed], marks, at)[0].messages.map((m) => m.id)).toEqual([answered.id, guess.id])
    const record = base({ ...asked, messages: [answered, filed] })
    for (let i = 0; i < 2; i++) {
      const [drawn] = drawLeft([record], marks, at)
      expect(drawn.left).toBeTruthy()
      expect(drawn.messages.filter((m) => m.text === WORDS).map((m) => m.id)).toEqual([filed.id])
      expect(wordsNotAnswered(drawn).map((m) => m.id)).toEqual([filed.id])
    }
  })
})
