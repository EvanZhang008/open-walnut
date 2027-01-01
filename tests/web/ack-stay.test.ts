/**
 * The model of an acknowledged card that stays in its list (web/src/components/org/ack-stay.ts,
 * experiment threads_ack_stays) and the plan of their leaving together (close-motion.ts closePlan):
 * each Acknowledge gives its own card a minute and moves no other card's end, a card with news leaves
 * the set while the others keep their ends; a box acknowledged while its card stays greys in the card,
 * whose boxes end together at the last press on it, and a press on
 * the card's last box greys the card whole, one grey. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { ACK_STAY_MS, NO_STAYS, boxGreyed, cardGreyed, readByAnswer, refusePress, stayAcked, stayBoxes, stayChose } from '../../web/src/components/org/ack-stay'
import { endOf, nextEnd, overAt } from '../../web/src/components/org/ack-stay-ends'
import { drawStays, dropStay, releaseBoxes, releaseIds, settleStays, stayedIn } from '../../web/src/components/org/ack-stay-draw'
import { COVER_OPACITY, OUT_MS, REDUCED_FADE_MS, closePlan, glideMs } from '../../web/src/components/org/close-motion'
import { listedForHim } from '../../src/core/org/thread-view'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-06T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
function row(id: string, title: string): OrgThread {
  return {
    id, title, state: 'answered', createdAt: iso(-30), updatedAt: iso(-5),
    messages: [{ id: `tm-${id.slice(3)}`, at: iso(-10), text: `How is the ${title}?`, via: 'chat', answer: { text: `The ${title} is fine.`, at: iso(-5) } }],
  } as unknown as OrgThread
}
const acked = (t: OrgThread): OrgThread => ({ ...t, closed: { how: 'acked', at: iso(1), by: 'human' }, updatedAt: iso(1) })
const listed = (rows: OrgThread[]) => new Set(listedForHim(rows, T0 + 60_000).map((t) => t.id))
const BEANS = row('th-beans0000001', 'bean poles')
const SHED = row('th-shed00000001', 'shed roof')
const GATE = row('th-gate00000001', 'garden gate')

describe('its minute', () => {
  it('is one minute', () => {
    expect(ACK_STAY_MS).toBe(60_000)
  })
  it('starts at the first Acknowledge', () => {
    const m = stayAcked(NO_STAYS, BEANS, T0)
    expect(m.deadline).toBe(T0 + ACK_STAY_MS)
    expect(releaseIds(m)).toEqual([BEANS.id])
  })
  it('runs from the card\'s own last press: one on another card moves nothing of it, one on itself starts it again', () => {
    const m = stayAcked(stayAcked(NO_STAYS, BEANS, T0), SHED, T0 + 2_000)
    expect([endOf(m, BEANS.id), endOf(m, SHED.id)]).toEqual([T0 + ACK_STAY_MS, T0 + 2_000 + ACK_STAY_MS])
    expect(nextEnd(m, T0 + 3_000)).toBe(T0 + ACK_STAY_MS)
    expect(overAt(m, T0 + ACK_STAY_MS).map(([id]) => id)).toEqual([BEANS.id])
    expect(nextEnd(m, T0 + ACK_STAY_MS)).toBe(T0 + 2_000 + ACK_STAY_MS)
    expect(m.deadline, 'the list\'s last').toBe(T0 + 2_000 + ACK_STAY_MS)
    const again = stayAcked(m, BEANS, T0 + 5_000)
    expect([endOf(again, BEANS.id), endOf(again, SHED.id)]).toEqual([T0 + 5_000 + ACK_STAY_MS, T0 + 2_000 + ACK_STAY_MS])
    expect(releaseIds(m)).toEqual([BEANS.id, SHED.id])
  })
  it('keeps the row as it stood at the first click', () => {
    const m = stayAcked(stayAcked(NO_STAYS, BEANS, T0), acked(BEANS), T0 + 1_000)
    expect(m.stays.get(BEANS.id)!.row).toBe(BEANS)
  })
  it('a Clear all lets every greyed card go at once', () => {
    const m = stayAcked(stayAcked(stayAcked(NO_STAYS, BEANS, T0), SHED, T0 + 1), GATE, T0 + 2)
    expect(releaseIds(m)).toEqual([BEANS.id, SHED.id, GATE.id])
  })
})

describe('what the list draws', () => {
  it('each greyed card from its row at his click, in its place; the rows themselves with none', () => {
    const live = [acked(BEANS), SHED]
    expect(drawStays(live, NO_STAYS)).toBe(live)
    const m = stayAcked(NO_STAYS, BEANS, T0)
    expect(drawStays(live, m)).toEqual([BEANS, SHED])
    expect(drawStays(null, m)).toBeNull()
  })
  it('counts the greyed cards of a group', () => {
    const m = stayAcked(NO_STAYS, BEANS, T0)
    expect(stayedIn([BEANS, SHED, GATE], m)).toBe(1)
    expect(stayedIn([SHED], m)).toBe(0)
  })
})

describe('news on a greyed card', () => {
  const two = stayAcked(stayAcked(NO_STAYS, BEANS, T0), SHED, T0 + 1_000)
  it('his Acknowledge filed is no news: the same model, marked filed once', () => {
    const live = [acked(BEANS), acked(SHED), GATE]
    expect(listed(live).has(BEANS.id)).toBe(false)
    const filed = settleStays(two, live, listed(live))
    expect(releaseIds(filed)).toEqual([BEANS.id, SHED.id])
    expect(filed.stays.get(BEANS.id)!.filed).toBe(true)
    expect(settleStays(filed, live, listed(live))).toBe(filed)
  })
  it('a read still as at his click (its write not drawn yet) changes nothing', () => {
    const live = [BEANS, SHED]
    expect(listed(live).has(BEANS.id)).toBe(true)
    expect(settleStays(two, live, listed(live))).toBe(two)
  })
  it('a new answer takes that card out of the set; the others keep their ends', () => {
    const news: OrgThread = { ...acked(BEANS), messages: [...BEANS.messages, { id: 'tm-beans0000002', at: iso(2), text: 'And the twine?', via: 'chat', answer: { text: 'Tied twice.', at: iso(2) } }] } as OrgThread
    const live = [news, acked(SHED)]
    const after = settleStays(two, live, listed(live))
    expect(releaseIds(after)).toEqual([SHED.id])
    expect(after.deadline).toBe(two.deadline)
  })
  it('a message of his from elsewhere is news too', () => {
    const his: OrgThread = { ...acked(SHED), messages: [...SHED.messages, { id: 'tm-shed00000002', at: iso(2), text: 'Use the green sheets.', via: 'chat' }] } as OrgThread
    const live = [acked(BEANS), his]
    expect(releaseIds(settleStays(two, live, listed(live)))).toEqual([BEANS.id])
  })
  it('reopened after his Acknowledge was filed is news, whether or not it is back for him', () => {
    const filedLive = [acked(BEANS), acked(SHED)]
    const filed = settleStays(two, filedLive, listed(filedLive))
    expect(filed.stays.get(SHED.id)!.done).toBe(true)
    const quiet = { ...SHED, state: 'working' } as OrgThread
    const reopened = [acked(BEANS), quiet]
    expect(listed(reopened).has(SHED.id)).toBe(false)
    expect(releaseIds(settleStays(filed, reopened, listed(reopened)))).toEqual([BEANS.id])
  })
  it('back for him after his Acknowledge was filed is news', () => {
    const filedLive = [acked(BEANS), acked(SHED)]
    const filed = settleStays(two, filedLive, listed(filedLive))
    const reopened = [BEANS, acked(SHED)]
    expect(releaseIds(settleStays(filed, reopened, listed(reopened)))).toEqual([SHED.id])
  })
  it('a card greyed whole stays when its row leaves the list (a closed thread of a task below: ack-stay-row-left.test.ts)', () => {
    const one = stayAcked(NO_STAYS, BEANS, T0)
    expect(settleStays(one, [SHED], listed([SHED]))).toBe(one)
    expect(drawStays([SHED], one)).toEqual([SHED, BEANS])
  })
  it('a card drawn live with a greyed box leaves the set when its row is gone; the last one out leaves none', () => {
    const one = stayBoxes(NO_STAYS, BEANS, ['tm-beans0000001'], T0)
    expect(settleStays(one, [SHED], listed([SHED]))).toBe(NO_STAYS)
  })
  it('news takes its card out; the others keep their ends', () => {
    const after = dropStay(two, BEANS.id)
    expect(releaseIds(after)).toEqual([SHED.id])
    expect(after.deadline).toBe(two.deadline)
    expect(dropStay(after, SHED.id)).toBe(NO_STAYS)
    expect(dropStay(after, GATE.id)).toBe(after)
    // News on the last one pressed does not shorten the others' time either.
    expect(dropStay(two, SHED.id).deadline).toBe(two.deadline)
  })
  it('a refused write on the last press takes its end away and no other', () => {
    expect(two.deadline).toBe(T0 + 1_000 + ACK_STAY_MS)
    const after = refusePress(two, SHED.id)
    expect(releaseIds(after)).toEqual([BEANS.id])
    expect(after.deadline, 'the other card leaves when it would have without that press').toBe(T0 + ACK_STAY_MS)
  })
  it('a refused write on an earlier press keeps the end a later press set', () => {
    const after = refusePress(two, BEANS.id)
    expect(releaseIds(after)).toEqual([SHED.id])
    expect(after.deadline).toBe(T0 + 1_000 + ACK_STAY_MS)
    // Three presses, the middle one refused, then the last: back to the first press's end.
    const three = stayAcked(two, GATE, T0 + 2_000)
    const middle = refusePress(three, SHED.id)
    expect(middle.deadline).toBe(T0 + 2_000 + ACK_STAY_MS)
    expect(refusePress(middle, GATE.id).deadline).toBe(T0 + ACK_STAY_MS)
    // The only card refused: nothing greyed, no end.
    expect(refusePress(stayAcked(NO_STAYS, BEANS, T0), BEANS.id)).toBe(NO_STAYS)
  })
})

describe('their leaving together (closePlan)', () => {
  it('grey already: no grey box, no hold, one fade, then the glide of a close', () => {
    const plan = closePlan(237, 'full')!
    expect(plan).toEqual({ fadeAtMs: 0, fadeMs: OUT_MS, coverMs: OUT_MS * (1 - COVER_OPACITY), glideMs: glideMs(237), totalMs: OUT_MS * (1 - COVER_OPACITY) + glideMs(237) })
    expect(plan).not.toHaveProperty('grey')
    expect(plan).not.toHaveProperty('holdMs')
  })
  it('with Reduce Motion a fast fade where they stand and no glide; with motion off nothing plays', () => {
    expect(closePlan(237, 'reduced')).toMatchObject({ fadeAtMs: 0, fadeMs: REDUCED_FADE_MS, glideMs: 0, totalMs: REDUCED_FADE_MS })
    expect(closePlan(237, 'off')).toBeNull()
  })
})

describe('a box he acknowledges while its card stays', () => {
  // Two unread answers on one card: each box has its own Acknowledge.
  const TWO = { ...row('th-plot00000001', 'herb plot'), messages: [
    { id: 'tm-plot0000001', at: iso(-20), text: 'Is the basil up?', via: 'chat', answer: { text: 'It is up.', at: iso(-8) } },
    { id: 'tm-plot0000002', at: iso(-12), text: 'And the thyme?', via: 'chat', answer: { text: 'Not yet.', at: iso(-4) } },
  ] } as unknown as OrgThread
  it('greys that box in the card, drawn as it stood, and starts the card\'s minute', () => {
    const m = stayBoxes(NO_STAYS, TWO, ['tm-plot0000001'], T0)
    expect(boxGreyed(m, TWO.id, 'tm-plot0000001')).toBe(true)
    expect(boxGreyed(m, TWO.id, 'tm-plot0000002')).toBe(false)
    expect(cardGreyed(m, TWO.id)).toBe(false)
    expect(m.deadline).toBe(T0 + ACK_STAY_MS)
    // The list now holds box 1 read: the picture undoes that read, the card drawn as it stood.
    const read = { ...TWO, messages: TWO.messages.map((x, i) => (i === 0 ? { ...x, readAt: iso(1) } : x)), updatedAt: iso(1) } as OrgThread
    expect(drawStays([read], m)![0]).toEqual({ ...TWO, updatedAt: iso(1) })
    expect(drawStays([TWO], m)![0], 'nothing read since: the row itself').toBe(TWO)
  })
  it('is still a card for him: the head counts it, and its box alone leaves at its end', () => {
    const m = stayBoxes(stayAcked(NO_STAYS, BEANS, T0), TWO, ['tm-plot0000001'], T0 + 1_000)
    expect(stayedIn([BEANS, TWO], m)).toBe(1)
    expect(releaseIds(m)).toEqual([BEANS.id])
    expect(releaseBoxes(m)).toEqual([[TWO.id, 'tm-plot0000001']])
    expect(m.deadline, 'its own minute, the last of the list').toBe(T0 + 1_000 + ACK_STAY_MS)
  })
  it('a press on the card then greys it whole: one grey, its box no longer greyed on its own', () => {
    const box = stayBoxes(NO_STAYS, TWO, ['tm-plot0000001'], T0)
    // His press greys the card as the list draws it then (box 1's read undone in the picture).
    const read1 = { ...TWO, messages: TWO.messages.map((x, i) => (i === 0 ? { ...x, readAt: iso(1) } : x)) } as OrgThread
    const whole = stayAcked(box, drawStays([read1], box)![0]!, T0 + 30_000)
    expect(cardGreyed(whole, TWO.id)).toBe(true)
    expect(boxGreyed(whole, TWO.id, 'tm-plot0000001')).toBe(false)
    expect(drawStays([acked(TWO)], whole)![0], 'still drawn as he saw it at that press').toEqual(TWO)
    expect(releaseIds(whole)).toEqual([TWO.id])
    expect(releaseBoxes(whole)).toEqual([])
    expect(whole.deadline).toBe(T0 + 30_000 + ACK_STAY_MS)
  })
  it('a refused box press brings that box back and takes back its time', () => {
    const one = stayAcked(NO_STAYS, BEANS, T0)
    const m = stayBoxes(one, TWO, ['tm-plot0000001'], T0 + 60_000)
    const back = refusePress(m, TWO.id, ['tm-plot0000001'])
    expect(boxGreyed(back, TWO.id, 'tm-plot0000001')).toBe(false)
    expect(back.stays.has(TWO.id)).toBe(false)
    expect(back.deadline).toBe(T0 + ACK_STAY_MS)
  })
  it('a refused card press after a box press keeps the box greyed', () => {
    const box = stayBoxes(NO_STAYS, TWO, ['tm-plot0000001'], T0)
    const back = refusePress(stayAcked(box, TWO, T0 + 30_000), TWO.id)
    expect(cardGreyed(back, TWO.id)).toBe(false)
    expect(boxGreyed(back, TWO.id, 'tm-plot0000001')).toBe(true)
    expect(back.deadline).toBe(T0 + ACK_STAY_MS)
  })
  it('news on another box: the rest of the card is live, the greyed box stays greyed as it stood', () => {
    const m = stayBoxes(NO_STAYS, TWO, ['tm-plot0000001'], T0)
    const read = (t: OrgThread) => ({ ...t, messages: t.messages.map((x) => (x.id === 'tm-plot0000001' ? { ...x, readAt: iso(1) } : x)) }) as OrgThread
    const news = read({ ...TWO, messages: [...TWO.messages, { id: 'tm-plot0000003', at: iso(2), text: 'And the sage?', via: 'chat', answer: { text: 'Planted.', at: iso(2) } }] } as unknown as OrgThread)
    const after = settleStays(m, [news], listed([news]))
    expect(boxGreyed(after, TWO.id, 'tm-plot0000001')).toBe(true)
    const drawn = drawStays([news], after)![0]!
    expect(drawn.messages.map((x) => x.id), 'the new answer is drawn').toEqual(['tm-plot0000001', 'tm-plot0000002', 'tm-plot0000003'])
    expect(drawn.messages[0]!.readAt, 'the greyed box still drawn where it was').toBeUndefined()
    // A new answer to the other box's question is news there too, not on the greyed one.
    const other = read({ ...TWO, messages: TWO.messages.map((x, i) => (i === 1 ? { ...x, answer: { text: 'Up now.', at: iso(3) } } : x)) } as unknown as OrgThread)
    expect(boxGreyed(settleStays(m, [other], listed([other])), TWO.id, 'tm-plot0000001')).toBe(true)
    // His read of the box alone is no news.
    expect(settleStays(m, [TWO], listed([TWO]))).toBe(m)
  })
  it('news on the greyed box\'s own question ends its grey; the others keep theirs', () => {
    const both = stayBoxes(NO_STAYS, TWO, ['tm-plot0000001'], T0)
    const own = { ...TWO, messages: TWO.messages.map((x, i) => (i === 0 ? { ...x, answer: { text: 'It is up and flowering.', at: iso(2) } } : x)) } as unknown as OrgThread
    expect(settleStays(both, [own], listed([own]))).toBe(NO_STAYS)
    const three = { ...TWO, messages: [...TWO.messages, { id: 'tm-plot0000003', at: iso(-3), text: 'And the sage?', via: 'chat', answer: { text: 'Planted.', at: iso(-2) } }] } as unknown as OrgThread
    const two = stayBoxes(stayBoxes(NO_STAYS, three, ['tm-plot0000001'], T0), three, ['tm-plot0000003'], T0 + 1)
    const ownNews = { ...three, messages: three.messages.map((x, i) => (i === 0 ? { ...x, answer: { text: 'Flowering.', at: iso(2) } } : x)) } as unknown as OrgThread
    const after = settleStays(two, [ownNews], listed([ownNews]))
    expect(boxGreyed(after, TWO.id, 'tm-plot0000001')).toBe(false)
    expect(boxGreyed(after, TWO.id, 'tm-plot0000003')).toBe(true)
  })

  it('a box pressed with the time it showed stays greyed through news on it; its new words are not that box', () => {
    const at = { 'tm-plot0000001': TWO.messages[0]!.answer!.at }
    const m = stayBoxes(NO_STAYS, TWO, ['tm-plot0000001'], T0, false, at)
    expect(boxGreyed(m, TWO.id, 'tm-plot0000001', at['tm-plot0000001'])).toBe(true)
    // The same entry filed anew since (a later time) is live, not the box he pressed.
    expect(boxGreyed(m, TWO.id, 'tm-plot0000001', iso(2))).toBe(false)
    // Without a time asked, the press still holds.
    expect(boxGreyed(m, TWO.id, 'tm-plot0000001')).toBe(true)
    const own = { ...TWO, messages: TWO.messages.map((x, i) => (i === 0 ? { ...x, answer: { text: 'It is up and flowering.', at: iso(2) } } : x)) } as unknown as OrgThread
    const after = settleStays(m, [own], listed([own]))
    expect(after, 'news on it keeps the box greyed').not.toBe(NO_STAYS)
    expect(boxGreyed(after, TWO.id, 'tm-plot0000001', at['tm-plot0000001'])).toBe(true)
    expect(releaseBoxes(after)).toEqual([[TWO.id, 'tm-plot0000001']])
  })
  it('a box pressed without a time keeps the old rule: news on it ends its grey', () => {
    const m = stayBoxes(NO_STAYS, TWO, ['tm-plot0000001'], T0)
    const own = { ...TWO, messages: TWO.messages.map((x, i) => (i === 0 ? { ...x, answer: { text: 'It is up and flowering.', at: iso(2) } } : x)) } as unknown as OrgThread
    expect(settleStays(m, [own], listed([own]))).toBe(NO_STAYS)
  })
})

describe('what his answer on a card read says that he replied, before the server has filed it', () => {
  const ROW = { ...BEANS, state: 'needs' } as unknown as OrgThread, NEWS = 'rp-plot0000001', OLDER = 'rp-plot0000002'
  it('a card greyed whole by his answer: the message it read, not one an Acknowledge of his read before', () => {
    const m = stayChose(stayBoxes(NO_STAYS, ROW, [OLDER], T0), ROW, T0, 'Chose Pine', false)
    expect([NEWS, OLDER, undefined].map((id) => readByAnswer(m, ROW.id, id))).toEqual([true, false, false])
  })
  it('not one the card called read before he answered: its word stays as it was', () => {
    const was = { ...ROW, status5: { messages: { [NEWS]: 'read', [OLDER]: 'acknowledged' } } } as unknown as OrgThread
    expect([NEWS, OLDER].map((id) => readByAnswer(stayChose(NO_STAYS, was, T0, 'Chose Pine', false), was.id, id))).toEqual([true, false])
    // A press calls it by its number, the status list by its own id.
    expect([NEWS, OLDER].map((id) => readByAnswer(stayChose(NO_STAYS, was, T0, 'Chose Pine', false), was.id, '#12 A2', id))).toEqual([true, false])
  })
  it('a card that goes on waiting for him: what went grey with the decision, and nothing else', () => {
    const m = stayChose(NO_STAYS, ROW, T0, 'Chose Pine', true, undefined, [{ id: NEWS, at: iso(-2) }])
    expect([NEWS, OLDER].map((id) => readByAnswer(m, ROW.id, id))).toEqual([true, false])
  })
  it('never for an Acknowledge, of the card or of its question', () => {
    expect(readByAnswer(stayAcked(NO_STAYS, ROW, T0), ROW.id, NEWS)).toBe(false)
    expect(readByAnswer(stayChose(NO_STAYS, ROW, T0, 'Acknowledged', false), ROW.id, NEWS)).toBe(false)
  })
})

describe('an update beside his decision that reached the page after his press', () => {
  // It moves none of the thread's own times: only its message says it came.
  type Reply = Record<string, unknown>
  const reply = (n: number, min: number, more: Reply = {}): Reply => ({ id: `rp-fence00000${n}`, name: `A${n}`, kind: 'update', from: 'summary', placed: true, text: `Post ${n} stands.`, at: iso(min), filedAt: iso(min), ...more })
  const asks = { kind: 'ask', from: 'ask', ask: 'Oak or pine?', askId: 'ask-fence01', options: ['Oak', 'Pine'] }, read = { acted: { how: 'reply', at: iso(1), by: 'human' } }
  const fence = (replies: Reply[], more: object = {}) => ({
    id: 'th-fence0000001', title: 'garden fence', state: 'needs', ask: 'Oak or pine?', askId: 'ask-fence01', needsAt: iso(-3), createdAt: iso(-30), updatedAt: iso(-3), options: [{ id: 'o0', label: 'Oak' }, { id: 'o1', label: 'Pine' }],
    messages: [{ id: 'tm-fence000001', at: iso(-20), text: 'Is it up?', via: 'chat', req: 1, round: 'A', replies }], ...more,
  }) as unknown as OrgThread
  const DREW = fence([reply(1, -10), reply(2, -3, asks)]), SAID = { state: 'working', ask: undefined, needsAt: undefined, updatedAt: iso(1) }
  const pressed = () => stayChose(NO_STAYS, DREW, T0, 'Chose Pine', false)
  it('his press as the server has it leaves the card greyed whole', () => {
    const now = fence([reply(1, -10, read), reply(2, -3, { ...asks, ...read })], SAID)
    expect(cardGreyed(settleStays(pressed(), [now], listed([now]), true), DREW.id)).toBe(true)
  })
  it('and with the late one on it the card is live again in its place, at once', () => {
    const now = fence([reply(1, -10, read), reply(2, -3, { ...asks, ...read }), reply(3, -1)], SAID)
    const m = settleStays(pressed(), [now], listed([now]), true)
    expect(cardGreyed(m, DREW.id)).toBe(false)
    expect(m.stays.get(DREW.id), 'its place is held').toMatchObject({ place: true, news: true })
    expect(JSON.stringify(drawStays([now], m))).toContain('Post 3 stands.')
  })
  it('one that he put aside, or read already, is no news', () => {
    for (const more of [{ snoozed: { until: new Date(Date.now() + 3600_000).toISOString(), at: iso(0), by: 'human' } }, { acted: { how: 'ack', at: iso(0), by: 'human' } }]) {
      const now = fence([reply(1, -10, read), reply(2, -3, { ...asks, ...read }), reply(3, -1, more)], SAID)
      expect(cardGreyed(settleStays(pressed(), [now], listed([now]), true), DREW.id)).toBe(true)
    }
  })
})
