/**
 * A question that waits keeps the seat its card drew it in, so its field stays one element (web/src/components/org/question-seats.ts):
 * the decision's box, or its place in the Request it was put in. In a browser, with his caret and a recording:
 * tests/e2e/browser/thread-field-stays.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { asAsked, askedNow, asksHim, asksNamed, besideBox, isBoxless } from '../../web/src/components/org/kept-question'
import { askPutBy } from '../../web/src/components/org/request-decided'
import { seatRows, seated, seatsIn } from '../../web/src/components/org/question-seats'
import { ACK_STAY_MS, NO_STAYS, NO_BOXES, greyedAgain, placeOf, readBase, type Stay } from '../../web/src/components/org/ack-stay'
import { drawStays } from '../../web/src/components/org/ack-stay-draw'
import { decisionKindOf } from '../../web/src/components/org/thread-card-decision'

const at = (min: number) => `2026-01-05T10:${String(min).padStart(2, '0')}:00.000Z`
type Reply = { id: string; askId: string; at: string; ask: string; keptOpen?: true; undecided?: true; acted?: object }
const put = (askId: string, min: number): Reply => ({ id: `rp-${askId}`, name: `r-${askId}`, kind: 'ask', at: at(min), text: `About ${askId}`, ask: `What of ${askId}?`, askId, options: [{ label: 'Yes' }, { label: 'No' }] }) as unknown as Reply
/** The thread as stored after `min` minutes: `own` is the question it asks first (none: it is answered), any other one that waits is kept open. */
const row = (min: number, own: string | null, replies: readonly Reply[], more: object = {}): OrgThread => {
  const its = replies.find((r) => r.askId === own)
  return {
    id: 'th-1', title: 'The rose bed', createdAt: at(0), updatedAt: at(min), state: own ? 'needs' : 'answered', reply: 'The bed is weeded.', replyAt: at(min), ...(its ? { ask: its.ask, askId: own, needsAt: its.at, options: [{ id: '1', label: 'Yes' }, { id: '2', label: 'No' }] } : {}),
    messages: [{ id: 'm1', at: at(0), text: 'How is the bed?', replies: replies.map((r) => (r.askId === own || r.acted ? r : { ...r, keptOpen: true, undecided: true })) }], ...more,
  } as unknown as OrgThread
}
/** Where the card of `t` draws each question that waits. */
const seatsOf = (t: OrgThread): Record<string, 'box' | 'request'> => {
  const boxed = decisionKindOf({ t: asAsked(t), held: false, item: false, oneCard: true, letter: false, choice: false }) !== null
  return Object.fromEntries([...(boxed ? [[asAsked(t).askId!, 'box']] : []), ...besideBox(t, boxed).map(({ r }) => [r.askId!, 'request'])])
}

/** What can come on a card, each on the questions there are: none where it cannot happen now. */
type Card = { min: number; own: string | null; replies: readonly Reply[]; more: object }
const waits = (c: Card, id: string) => c.replies.some((r) => r.askId === id && !r.acted)
const ended = (c: Card, id: string, how: string): Card | null => (waits(c, id) ? { ...c, own: c.own === id ? null : c.own, replies: c.replies.map((r) => (r.askId === id ? { ...r, acted: { how, ended: true, at: at(c.min) } } : r)) } : null)
const EVENTS: Record<string, (c: Card) => Card | null> = {
  'a second question': (c) => ({ ...c, own: 'dig', replies: [...c.replies, put('dig', c.min)] }),
  'a third question': (c) => ({ ...c, own: 'mulch', replies: [...c.replies, put('mulch', c.min)] }),
  'an answer of the agent': (c) => ({ ...c, own: null }),
  'a title': (c) => ({ ...c, more: { requests: [{ id: 'm1', title: 'The bed' }] } }),
  'his answer to the first': (c) => ended(c, 'bark', 'choice'),
  'his answer to the second': (c) => ended(c, 'dig', 'reply'),
  'the first is over by the agent': (c) => ended(c, 'bark', 'replaced'),
}
const orders = (of: readonly string[]): string[][] => (of.length ? of.flatMap((x) => orders(of.filter((y) => y !== x)).map((rest) => [x, ...rest])) : [[]])

describe('the seat of a question that waits', () => {
  it('is the one it was first drawn in, in every order of what comes on its card', () => {
    let kept = 0
    for (const order of orders(Object.keys(EVENTS))) {
      let c: Card = { min: 1, own: 'bark', replies: [put('bark', 1)], more: {} }, drawn = row(1, 'bark', c.replies), had = seatsIn(drawn), seats = seatsOf(drawn)
      expect(seats).toEqual({ bark: 'box' })
      for (const [i, name] of order.entries()) {
        const next = EVENTS[name]!({ ...c, min: c.min + 1 })
        if (!next) continue
        c = next
        // As his answer is on its way the row asks nothing, whatever else waits on it.
        if (name.startsWith('his answer')) had = seatsIn(seated(had, row(c.min, null, [], c.more)), had)
        drawn = seated(had, row(c.min, c.own, c.replies, c.more))
        had = seatsIn(drawn, had)
        const now = seatsOf(drawn), said = order.slice(0, i + 1).join(', ')
        // Every one that waits is drawn, once, and he is told that it asks him.
        expect(Object.keys(now).sort(), said).toEqual(c.replies.filter((r) => !r.acted).map((r) => r.askId).sort())
        expect(askedNow(drawn, 'box' in Object.fromEntries(Object.entries(now).map(([k, v]) => [v, k]))).map((t) => t.askId).sort(), said).toEqual(Object.keys(now).sort())
        expect(asksHim(drawn), said).toBe(Object.keys(now).length > 0)
        for (const [id, seat] of Object.entries(seats)) if (now[id]) { kept++; expect(now[id], `${id} after ${said}`).toBe(seat) }
        seats = { ...seats, ...now }
      }
    }
    expect(kept).toBeGreaterThan(5_000)
  })
  it('is given anew on a card drawn anew: the one asked first has the box', () => {
    const both = row(5, 'dig', [put('bark', 1), put('dig', 5)])
    expect(seatsOf(both)).toEqual({ dig: 'box', bark: 'request' })
    expect(seatRows([both], new Map())).toEqual([both])
    expect(seatRows([both], new Map())![0]).toBe(both)
  })
  it('is the one of its Request still once he answered it there, on a card greyed again after news: it stands there once', () => {
    const his = { how: 'choice', ended: true, pick: { label: 'No' }, at: at(3) }, first = put('bark', 1), second = put('dig', 2)
    const asked = seatsIn(seated(seatsIn(row(1, 'bark', [first])), row(2, 'dig', [first, second])))
    // He answered the first one, in the box: the second waits on in its Request, with no question in the box. News then left the card its place alone.
    const one = seated(asked, row(3, 'dig', [{ ...first, acted: his }, second]))
    expect([isBoxless(one), seatsOf(one)]).toEqual([true, { dig: 'request' }])
    const press: Stay = { row: one, base: readBase(one), filed: false, done: false, whole: true, boxes: NO_BOXES, word: 'Chose No' }
    // He answers the second: nothing on the card needs him, so it is grey again, as it stood.
    const now = row(4, null, [{ ...first, acted: his }, { ...second, acted: { ...his, pick: { label: 'Yes' }, at: at(4) } }])
    const drawn = drawStays([now], { ...NO_STAYS, deadline: ACK_STAY_MS, stays: new Map([[one.id, greyedAgain(one, placeOf(one, press))]]) })![0]!
    expect(seatsOf(drawn)).toEqual({ dig: 'request' })
  })
  it('makes no new row where nothing moves, and one row once', () => {
    const first = row(1, 'bark', [put('bark', 1)]), both = row(5, 'dig', [put('bark', 1), put('dig', 5)]), rows = [both]
    const drawn = seatRows(rows, new Map([['/th-1', { row: first, drawn: first, seats: seatsIn(first) }]]))!
    expect(seatsOf(drawn[0]!)).toEqual({ bark: 'box', dig: 'request' })
    expect(seatRows(rows, new Map([['/th-1', { row: both, drawn: drawn[0]!, seats: seatsIn(drawn[0]!) }]]))![0]).toBe(drawn[0])
    const same = [first]
    expect(seatRows(same, new Map([['/th-1', { row: first, drawn: first, seats: seatsIn(first) }]]))).toBe(same)
  })
  it('is nothing to a closed thread, or one asked in a task', () => {
    const first = row(1, 'bark', [put('bark', 1)])
    for (const more of [{ closed: { at: at(6) } }, { askedIn: { task: 't-2', title: 'Beds', ask: 'x' } }]) {
      const now = row(6, 'dig', [put('bark', 1), put('dig', 5)], more)
      expect(seated(seatsIn(first), now)).toBe(now)
      expect(isBoxless(now)).toBe(false)
    }
  })
})

describe('a card in the chat, whose own message put one question', () => {
  it('asks that one while it waits and nothing once it is over, in every order of what comes on its thread', () => {
    for (const order of orders(Object.keys(EVENTS))) {
      let c: Card = { min: 1, own: 'bark', replies: [put('bark', 1)], more: {} }
      for (const [i, name] of order.entries()) {
        const next = EVENTS[name]!({ ...c, min: c.min + 1 })
        if (!next) continue
        c = next
        const t = row(c.min, c.own, c.replies, c.more), said = order.slice(0, i + 1).join(', ')
        for (const { ask, askId } of c.replies) {
          const asks = asksNamed(t, askPutBy(t, ask)!)
          expect(asks && asAsked(asks).ask, `${said}: ${askId}`).toBe(waits(c, askId) ? ask : null)
          if (asks && c.own === askId) expect(asks, `${said}: the one the thread asks first is drawn as the thread is`).toBe(t)
        }
      }
    }
  })
})
