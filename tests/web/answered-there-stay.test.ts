/**
 * A pick on one card also ends another card that asks the same (web/src/components/org/answered-there-stay.ts): the other is held
 * as a pick on it would hold it, so nothing in sight moves (drawn anew, or gone from the list, it would shift what stands under
 * it). With unread words on it, only its decision greys. Asked again, it waits for an answer at once.
 * Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { ACK_STAY_MS, DECISION_BOX, NO_STAYS, answersDecision, elseWaits, stayAcked, stayChose, type AckStays } from '../../web/src/components/org/ack-stay'
import { endOf } from '../../web/src/components/org/ack-stay-ends'
import { drawStays, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { doneOn } from '../../web/src/components/org/ConversationStatus'
import { headLeft, pressesIn } from '../../web/src/components/org/stay-head-part'
import { askedAs, gaveHere, heldAsAsked, questionNameOf } from '../../web/src/components/org/kept-question'
import { withQuestionAtHome } from '../../web/src/components/org/request-decided'
import { eachOf } from '../../web/src/components/org/request-each'
import { answeredThereBetween, anyUntold, asSeenTill, picksFollowed, stayThere } from '../../web/src/components/org/answered-there-stay'
import { repickHeld } from '../../src/core/org/thread-repick'
import type { OrgThread } from '../../web/src/api/org-threads'
import { named } from '../../src/core/org/which-message-name.js'

const T0 = Date.parse('2026-12-27T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NEWS = 'The beds were measured this morning.', ASK = 'Which bed takes the bulbs?', BEDS = ['South bed', 'North bed']

/** The other card as it asks him, as the server sends it; `news`: with an update of the agent's he has not read over the question. */
function asking(news = false, more: Partial<OrgThread> = {}): OrgThread {
  const ask = { id: 'rp-0000000000b2', name: 'A2', at: iso(-20), filedAt: iso(-20), kind: 'ask', from: 'ask', text: 'Both are free.', ask: ASK, askId: 'ask-b', options: BEDS, placed: true, n: 2 }
  const update = { id: 'rp-0000000000b1', name: 'A1', at: iso(-60), filedAt: iso(-60), kind: 'update', from: 'opener', text: NEWS, n: 1, ...(news ? {} : { acted: { at: iso(-30), how: 'ack' } }) }
  return named({
    id: 'th-0000000000b0', title: 'The bulbs by the gate', titled: true, state: 'needs', ask: ASK, askId: 'ask-b', needsAt: iso(-20), options: BEDS.map((label, i) => ({ id: `bed-${i + 1}`, label })), reply: 'Both are free.', replyAt: iso(-20), createdAt: iso(-60), updatedAt: iso(-20), messages: [],
    opener: { text: NEWS, at: iso(-60), from: 'node', by: 'task:garden', req: 1, round: 'A', replies: [update, ask] }, ...more,
  }) as unknown as OrgThread
}
/** The same card as the server serves it once he picked the south bed on another: his pick on its question, and no newer time. */
function ended(t: OrgThread): OrgThread {
  const { options: _o, ...rest } = t, opener = t.opener as unknown as { replies: Array<{ kind: string }> }
  return { ...rest, state: 'working', opener: { ...opener, replies: opener.replies.map((r) => (r.kind === 'ask' ? { ...r, acted: { at: iso(0), how: 'choice', pick: { id: 'bed-1', label: 'South bed' }, there: { thread: 'th-0000000000a0' } }, voidWhy: 'You answered this on "The bulbs": South bed.' } : r)) } } as unknown as OrgThread
}
const settled = (m: AckStays, row: OrgThread) => settleStays(m, [row], new Set(row.state === 'needs' ? [row.id] : []), true)

describe('a decision he answered on another card', () => {
  it('stays where it stood, greyed whole, his pick on it, as his own press there would leave it', () => {
    const was = asking(), now = ended(was), cards = answeredThereBetween([was], [now])
    expect(cards.map((c) => c.row)).toEqual([was])
    const m = settled(stayThere(NO_STAYS, cards, T0), now), s = m.stays.get(was.id)!, his = stayChose(NO_STAYS, was, T0, 'Chose South bed', false).stays.get(was.id)!
    expect(answersDecision(s)).toBe(true)
    expect(s).toMatchObject({ row: was, whole: true, word: his.word, sent: { text: 'South bed', pick: true } })
  })

  it('goes on asking at its head for a message over the question he has not read, which a press on this card would have read', () => {
    const was = asking(true), now = ended(was), m = stayThere(NO_STAYS, answeredThereBetween([was], [now]), T0)
    expect(pressesIn(doneOn(m, was.id))).toMatchObject([{ id: DECISION_BOX, there: true }])
    expect(headLeft(was, pressesIn(doneOn(m, was.id)))).toBe('read')
    expect(headLeft(was, [{ id: DECISION_BOX }]), 'his own press here').toBe('wip')
  })

  it('says the pick that stands once he changes it on the card he picked on, and offers no change of its own', () => {
    const was = asking(), now = ended(was), m = stayThere(NO_STAYS, answeredThereBetween([was], [now]), T0)
    expect(picksFollowed(m, [now])).toBe(m)
    const other = JSON.parse(JSON.stringify(now).replace('"pick":{"id":"bed-1","label":"South bed"}', '"pick":{"id":"bed-2","label":"North bed"}')) as OrgThread
    expect(picksFollowed(m, [other]).stays.get(was.id)).toMatchObject({ word: 'Chose North bed', sent: { text: 'North bed', pick: true } })
    expect(repickHeld(now as never, { askId: 'ask-b' })).toBeNull()
  })

  it('acknowledged there without choosing, says Acknowledged here, and its head no work that goes on', () => {
    const was = asking(), now = JSON.parse(JSON.stringify(ended(was)).replace('"how":"choice","pick":{"id":"bed-1","label":"South bed"}', '"how":"close","ended":true').replace('"state":"working"', '"state":"answered"')) as OrgThread
    const m = stayThere(NO_STAYS, answeredThereBetween([was], [now]), T0), done = doneOn(m, was.id)
    expect(m.stays.get(was.id)).toMatchObject({ whole: true, word: 'Acknowledged' })
    expect(done).toBe('whole acked')
    expect(headLeft(was, 'acked')).toBe('done')
    expect(headLeft(was, 'card'), 'words of his own there').toBe('wip')
    // Asked under a message of his: that message waits for nothing more either.
    const his = { ...asking(), opener: undefined, messages: [{ id: 'tm-0000000000b1', at: iso(-60), text: 'how are the bulbs', via: 'chat', req: 1, round: 'A', readsNothing: true, replies: (asking().opener as unknown as { replies: object[] }).replies.slice(1) }] } as unknown as OrgThread
    expect([headLeft(his, 'acked'), headLeft(his, [{ id: DECISION_BOX, there: true, ack: true }]), headLeft(his, 'card')]).toEqual(['done', 'done', 'wip'])
    // The words it stands with, shown by a mark alone, are read with it.
    expect(headLeft(asking(true), 'acked')).toBe('done')
    // His Acknowledge of all else on the card says the same word, so the decision keeps it.
    const all = stayAcked(stayChose(NO_STAYS, asking(true), T0, 'Acknowledged', true), asking(true), T0 + 1000)
    expect(doneOn(all, was.id)).toBe('whole acked')
  })

  it('has a minute, over no later than his press\'s, and leaves the list its last press: the card he pressed keeps the Hide all key', () => {
    const was = asking(), pressed = stayChose(NO_STAYS, { ...asking(), id: 'th-0000000000a0' }, T0, 'Chose South bed', false)
    const m = stayThere(pressed, answeredThereBetween([was], [ended(was)]), T0 + 1000)
    expect([...m.stays.keys()]).toEqual(['th-0000000000a0', was.id])
    expect([...m.presses].at(-1), 'the last press is still his').toEqual([...pressed.presses].at(-1))
    expect([endOf(m, 'th-0000000000a0'), endOf(m, was.id)]).toEqual([T0 + ACK_STAY_MS, T0 + ACK_STAY_MS])
    // His press's minute over and its card still read: this one has a whole minute, not none.
    const late = T0 + ACK_STAY_MS + 5_000
    expect(endOf(stayThere(pressed, answeredThereBetween([was], [ended(was)]), late), was.id)).toBe(late + ACK_STAY_MS)
  })

  it('is drawn as he saw it till its parts hear of its stay', () => {
    const was = asking(), now = ended(was), m = stayThere(NO_STAYS, answeredThereBetween([was], [now]), T0)
    expect(asSeenTill([now], m, NO_STAYS, [was])).toEqual([was])
    expect(anyUntold(m, NO_STAYS)).toBe(true)
    expect(asSeenTill([now], m, m, [now])).toEqual([now])
  })

  it('with words he has not read on it, its decision alone greys, and they stay his to read', () => {
    const was = asking(true), now = ended(was)
    const s = stayThere(NO_STAYS, answeredThereBetween([was], [now]), T0).stays.get(was.id)!
    expect(s.whole).toBe(false)
    expect([...s.boxes]).toEqual([DECISION_BOX])
    expect(answersDecision(s)).toBe(true)
  })

  it('is his again at once when he took that answer back and it asks him again', () => {
    const was = asking(), m = settled(stayThere(NO_STAYS, answeredThereBetween([was], [ended(was)]), T0), ended(was))
    expect(answersDecision(m.stays.get(was.id))).toBe(true)
    expect(answersDecision(settled(m, asking()).stays.get(was.id))).toBe(false)
  })

  it('takes no card that asks on, none he answered there himself, and none a press of his holds', () => {
    const was = asking(), now = ended(was)
    expect(answeredThereBetween([was], [asking()])).toEqual([])
    expect(answeredThereBetween(null, [now])).toEqual([])
    expect(answeredThereBetween([now], [{ ...now }])).toEqual([])
    const mine = JSON.parse(JSON.stringify(now).replace(/"there":\{[^}]*\}/, '"by":"human"')) as OrgThread
    expect(answeredThereBetween([was], [mine])).toEqual([])
    const held = stayChose(NO_STAYS, was, T0, 'Chose North bed', false)
    expect(stayThere(held, answeredThereBetween([was], [now]), T0)).toBe(held)
  })
})

const SHELF = 'Which wall takes the shelf?', KEPT = { undecided: true, keptOpen: iso(-10) }
type Asked = { kind: string; ask?: string }
/** A card that asks both: `first` is its older question, kept open under the newer one, which its decision box asks. */
function askingBoth(first: 'bed' | 'shelf'): OrgThread {
  const bed = { ask: ASK, askId: 'ask-b', options: BEDS }, shelf = { ask: SHELF, askId: 'ask-s', options: ['The east wall', 'The door'] }
  const [old, last] = first === 'bed' ? [bed, shelf] : [shelf, bed]
  const reply = (n: number, min: number, q: object, more: object = {}) => ({ id: `rp-0000000000c${n}`, name: 'A1', at: iso(min), filedAt: iso(min), kind: 'ask', from: 'ask', text: 'Either will do.', placed: true, n, ...q, ...more })
  const request = (n: number, min: number, r: object) => ({ id: `tm-0000000000c${n}`, at: iso(min), text: `matter ${n}`, via: 'chat', req: n, round: 'A', readsNothing: true, replies: [r] })
  return {
    id: 'th-0000000000c0', title: 'The bench', titled: true, state: 'needs', ...last, needsAt: iso(-20), options: last.options.map((label, i) => ({ id: `o-${i + 1}`, label })), reply: 'Either will do.', replyAt: iso(-20), createdAt: iso(-60), updatedAt: iso(-20),
    messages: [request(1, -50, reply(1, -40, old, KEPT)), request(2, -30, reply(2, -20, last))],
  } as unknown as OrgThread
}
const bed = (t: OrgThread) => replies(t).find((r) => r.ask === ASK)!
/** The same card as the server serves it once he picked `label` on another that asks which bed: that one over, the shelf still open. */
function bedsEnded(t: OrgThread, label = 'South bed'): OrgThread {
  const { options, ask, askId, needsAt, ...rest } = t
  const over = (r: Asked): Asked => (r.ask === ASK ? { ...r, acted: { at: iso(0), how: 'choice', pick: { id: 'o-1', label }, there: { thread: 'th-0000000000a0' } } } as Asked : r)
  const messages = (t.messages as unknown as Array<{ replies: Asked[] }>).map((m) => ({ ...m, replies: m.replies.map(over) }))
  const served = { status5: { messages: { [bed(t).id]: 'acknowledged' }, ended: { [bed(t).id]: 'replied' } } }
  return (ask === ASK ? { ...rest, ...served, state: 'answered', messages } : { ...rest, ...served, options, ask, askId, needsAt, messages }) as unknown as OrgThread
}
const replies = (t: OrgThread) => (t.messages as unknown as Array<{ replies: Array<{ id: string; name: string; at: string; ask: string; acted?: object }> }>).flatMap((m) => m.replies)
/** The same card with both questions kept open: none is its plain decision, and each is drawn with its choices. */
function bothKept(t: OrgThread): OrgThread {
  const { ask: _a, askId: _i, options: _o, needsAt: _n, ...rest } = t
  return { ...rest, state: 'answered', messages: (t.messages as unknown as Array<{ replies: object[] }>).map((m) => ({ ...m, replies: m.replies.map((r) => ({ ...r, ...KEPT })) })) } as unknown as OrgThread
}
const drawn = (m: AckStays, now: OrgThread): OrgThread => drawStays([now], m)!.find((t) => t.id === now.id)!

describe('a decision he answered on another card, on a card that asks him a second question', () => {
  it('its decision box greys with his pick, and the older question goes on asking', () => {
    const was = askingBoth('shelf'), now = bedsEnded(was), cards = answeredThereBetween([was], [now])
    expect(cards.map((c) => [c.asked.ask, !!c.beside])).toEqual([[ASK, false]])
    const s = stayThere(NO_STAYS, cards, T0).stays.get(was.id)!
    expect(answersDecision(s)).toBe(true)
    expect(s).toMatchObject({ there: true, sent: { text: 'South bed', pick: true } })
  })

  it('greys its decision alone where the other question is drawn beside it, by his pick there or on the card itself', () => {
    const was = bothKept(askingBoth('shelf')), s = stayThere(NO_STAYS, answeredThereBetween([was], [bedsEnded(was)]), T0).stays.get(was.id)!
    expect([s.whole, [...s.boxes], answersDecision(s)]).toEqual([false, [DECISION_BOX], true])
    expect(elseWaits(NO_STAYS, was.id, undefined, heldAsAsked(was), [{ id: DECISION_BOX }])).toBe(true)
  })

  it('the older question greys where it asked, his pick on it, and the decision box goes on asking', () => {
    const was = askingBoth('bed'), now = bedsEnded(was), cards = answeredThereBetween([was], [now])
    expect(cards.map((c) => [c.asked.ask, !!c.beside])).toEqual([[ASK, true]])
    const m = settled(stayThere(NO_STAYS, cards, T0), now), s = m.stays.get(was.id)!, row = drawn(m, now)
    expect([s.whole, answersDecision(s)]).toEqual([false, false])
    expect([row.state, row.ask]).toEqual(['needs', SHELF])
    const [bed] = replies(row)
    expect(bed!.acted).toBeUndefined()
    expect(gaveHere(askedAs(row, bed as never)!)?.acted?.pick?.label).toBe('South bed')
    const b = { messages: [row.messages[0]!] }
    expect(eachOf({ ...row, status5: { messages: {} } } as never, b as never, { asks: true, askOf: questionNameOf(bed as never), text: 'Either will do.', at: bed!.at } as never)).toMatchObject({ status: 'acknowledged', ended: { pick: 'South bed' }, acks: [] })
  })

  it('stays drawn in its Request where it was, though the question left is the card\'s plain decision from then on', () => {
    const plain = askingBoth('bed'), was = bothKept(plain), now = bedsEnded(plain)
    const row = drawn(stayThere(NO_STAYS, answeredThereBetween([was], [now]), T0), now)
    const boxes = { open: row.messages.map((m) => ({ key: m.id, kind: 'exchange', messages: [m], text: '', at: m.at, ack: null })), earlier: [], decision: { key: 'decision', kind: 'decision', messages: [], at: iso(-20), ack: null } }
    expect(withQuestionAtHome(boxes as never, row).open[0]).toMatchObject({ more: [{ text: 'Either will do.', asks: true }] })
    expect(withQuestionAtHome(boxes as never, now)).toBe(boxes)
    // Beside a plain decision it is drawn as well (kept-question.ts besideBox), and stays.
    expect(withQuestionAtHome(boxes as never, plain).open[0]).toMatchObject({ more: [{ text: 'Either will do.', asks: true }] })
    expect(withQuestionAtHome(boxes as never, drawn(stayThere(NO_STAYS, answeredThereBetween([plain], [now]), T0), now)).open[0]).toMatchObject({ more: [{ text: 'Either will do.', asks: true }] })
  })

  it('the greyed one says the pick that stands, and asks him again once he took it back', () => {
    const was = askingBoth('bed'), now = bedsEnded(was), m = stayThere(NO_STAYS, answeredThereBetween([was], [now]), T0)
    expect(picksFollowed(m, [now])).toBe(m)
    const pickOn = (row: OrgThread) => gaveHere(askedAs(row, replies(row)[0] as never)!)?.acted?.pick?.label
    const other = bedsEnded(was, 'North bed')
    expect(pickOn(drawn(picksFollowed(m, [other]), other))).toBe('North bed')
    const back = picksFollowed(m, [was])
    expect(back.stays.get(was.id)!.gave).toBeUndefined()
    expect(pickOn(drawn(back, was))).toBeUndefined()
  })

  // The last question on a card, once answered, must stay drawn with its words and its choices, not leave the card.
  it.each([['its decision answered on another card', true], ['its decision answered on this one', false]])('the older question he answers here then stays where it asked, with his pick, %s', (_how, there) => {
    const was = askingBoth('shelf'), [, bedIs] = replies(was), asked = replies(was)[0]!
    const mine = (t: OrgThread, name: string, label: string): OrgThread => ({ ...t, state: 'working', messages: (t.messages as unknown as Array<{ replies: Asked[] }>).map((m) => ({ ...m, replies: m.replies.map((r) => (r.ask === name ? { ...r, acted: { at: iso(1), how: 'choice', pick: { label } } } : r)) })) }) as unknown as OrgThread
    const one = there ? bedsEnded(was) : mine(was, ASK, 'South bed')
    const held = there ? stayThere(NO_STAYS, answeredThereBetween([was], [one]), T0) : stayChose(NO_STAYS, heldAsAsked(was), T0, 'Chose South bed', true, 'South bed')
    const first = picksFollowed(settled(held, one), [one]), both = mine(one, SHELF, 'The door')
    const greyed = (m: AckStays, now: OrgThread): void => {
      const row = drawn(m, now), shelf = replies(row).find((r) => r.ask === SHELF)!
      expect(shelf.acted).toBeUndefined()
      expect(gaveHere(askedAs(row, shelf as never, (row.messages[0] as { id: string }).id))?.acted?.pick?.label).toBe('The door')
    }
    // As the page draws each read: his answer in, the stay settled by it, and the agent's next words.
    let m = picksFollowed(settled(first, both), [both])
    greyed(m, both)
    const later = { ...both, updatedAt: iso(3), by: 'task:garden', reply: 'Both are noted.', replyAt: iso(3) } as unknown as OrgThread
    m = picksFollowed(settled(m, later), [later])
    greyed(m, later)
    // Another pick there is the one it says; taken back, it asks him again.
    const other = mine(both, SHELF, 'The east wall'), row = drawn(picksFollowed(m, [other]), other)
    expect(gaveHere(askedAs(row, asked as never, (row.messages[0] as { id: string }).id))?.acted?.pick?.label).toBe('The east wall')
    expect(picksFollowed(m, [one]).stays.get(was.id)?.gave).toBeUndefined()
    expect(bedIs!.ask).toBe(ASK)
  })
})
