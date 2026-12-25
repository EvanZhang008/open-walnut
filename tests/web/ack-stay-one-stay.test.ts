/**
 * A card his press holds is ONE stay till his Clear all (the user, 2026-12-23: "what I clicked is clicked,
 * grey it out"; web/src/components/org/ack-stay*.ts). Every later press of his is recorded on that stay,
 * news from its node never moves it, a held card is drawn live only while it needs him, and the words he
 * sent are drawn. Before: his question greyed the card "Replied", the node's answer ended the grey and
 * pinned the card live in Needs you with no word while the server had it in Waiting, and his next words
 * were no press at all. Invented garden data.
 */
import { describe, expect, it } from 'vitest'
import { NO_STAYS, cardGreyed, placeOnly, pressWordsOn, stayAcked, stayChose, stayFollowedCard, type AckStays } from '../../web/src/components/org/ack-stay'
import { clearPast, drawStays, greyedCount, heldIds, hisActSince, settleStays, stayedIn } from '../../web/src/components/org/ack-stay-draw'
import { REPLIED_WORD } from '../../web/src/components/org/stay-words'
import { heldBy, pageSweep } from '../../web/src/components/org/thread-sweep-page-model'
import { drawnGroups, groupThreads } from '../../src/core/org/thread-groups'
import { listedForHim } from '../../src/core/org/thread-view'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-23T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
/** A decision waiting on him: one big pot or three small ones. */
const ASKS = {
  id: 'th-pots00000001', title: 'basil pots', state: 'needs', createdAt: iso(-60), updatedAt: iso(-10), needsAt: iso(-10), reply: 'One big pot or three small ones?', ask: 'Which pots?',
  options: [{ id: 'o-big', label: 'One big pot' }, { id: 'o-small', label: 'Three small pots' }], messages: [],
} as unknown as OrgThread
const QUESTION = 'Does the big pot fit on the sill?'
const ASKED = { id: 'tm-pots00000011', at: iso(1), text: QUESTION, via: 'follow-up' }
/** His question filed, the node working on it. */
const WORKING = { ...ASKS, state: 'working', updatedAt: iso(1), messages: [ASKED] } as unknown as OrgThread
/** The node answered it: unread, his again. */
const ANSWERED = { ...ASKS, state: 'answered', updatedAt: iso(3), messages: [{ ...ASKED, answer: { text: 'It fits: the sill is 24 cm deep.', at: iso(3) } }] } as unknown as OrgThread
/** The answer read on another surface: the node waits for his decision no more than before, the server has it in Waiting. */
const READ = { ...ANSWERED, state: 'pending', updatedAt: iso(4), messages: [{ ...ASKED, readAt: iso(4), answer: { text: 'It fits: the sill is 24 cm deep.', at: iso(3) } }] } as unknown as OrgThread
const NEXT = { id: 'tm-pots00000012', at: iso(6), text: 'And does it drain well?', via: 'follow-up' }
const listed = (rows: OrgThread[]) => new Set(listedForHim(rows, T0 + 5 * 60_000).map((t) => t.id))
/** The read of a list that holds every press; `needs`: the ids the server has in one of his groups. */
const read = (m: AckStays, row: OrgThread, needs: boolean) => settleStays(m, [row], listed([row]), true, undefined, () => needs)
const replied = () => stayChose(NO_STAYS, ASKS, T0, REPLIED_WORD, false, QUESTION)

describe('news from its node on a card his press holds', () => {
  it('his own words filed are no news: still greyed "Replied"', () => {
    const m = read(replied(), WORKING, false)
    expect(cardGreyed(m, ASKS.id)).toBe(true)
    expect(m.stays.get(ASKS.id)!.word).toBe(REPLIED_WORD)
  })

  it('needs him again: drawn live in its kept place', () => {
    const m = read(read(replied(), WORKING, false), ANSWERED, true)
    expect(placeOnly(m.stays.get(ASKS.id)!), 'its place alone held').toBe(true)
    expect(heldIds(m), 'still held where it was drawn').toEqual([ASKS.id])
    expect(drawStays([ANSWERED], m)![0], 'drawn live').toBe(ANSWERED)
  })

  it('the decision he answered is greyed on it all the while: his Clear all names it till it is cleared or taken back', () => {
    const live = read(read(replied(), WORKING, false), ANSWERED, true)
    expect(greyedCount(live), 'news on it').toBe(1)
    const read2 = read(live, READ, false)
    expect(greyedCount(read(read2, { ...ANSWERED, updatedAt: iso(9), messages: [...ANSWERED.messages, { ...NEXT, answer: { text: 'It drains.', at: iso(9) } }] } as unknown as OrgThread, true)), 'and news after that').toBe(1)
    expect(clearPast(live, new Set()).next).toBe(NO_STAYS)
    // An Acknowledge answers no decision: with news the card is live, nothing on it grey.
    const acked = read(stayAcked(NO_STAYS, ANSWERED, T0), { ...ANSWERED, updatedAt: iso(9), messages: [...ANSWERED.messages, { ...NEXT, answer: { text: 'It drains.', at: iso(9) } }] } as unknown as OrgThread, true)
    expect(placeOnly(acked.stays.get(ASKS.id)!)).toBe(true)
    expect(greyedCount(acked)).toBe(0)
  })

  it('does not need him: stays greyed in place, the new words drawn on it', () => {
    const m = read(read(replied(), WORKING, false), ANSWERED, false)
    expect(cardGreyed(m, ASKS.id), 'still greyed').toBe(true)
    expect(m.stays.get(ASKS.id)!.word).toBe(REPLIED_WORD)
    const drawn = drawStays([ANSWERED], m)![0]!
    expect(drawn.messages.some((x) => x.answer?.text.includes('It fits')), 'the answer is readable').toBe(true)
    expect(drawn.state, 'in the group it was drawn in').toBe('needs')
    expect(read(m, ANSWERED, false), 'the same read again changes nothing').toBe(m)
  })

  it('a held card drawn live that needs him no more greys again where it stands, saying his last act', () => {
    const live = read(read(replied(), WORKING, false), ANSWERED, true)
    const m = read(live, READ, false)
    const s = m.stays.get(ASKS.id)!
    expect(s.whole && !placeOnly(s), 'greyed, not live').toBe(true)
    expect(s.word).toBe(REPLIED_WORD)
    expect(greyedCount(m), 'his Clear all names it').toBe(1)
  })

  it('the class: no held card is drawn live while the server has it in none of his groups', () => {
    for (const needs of [[true, false], [false, true], [true, true, false], [false, false]]) {
      let m = read(replied(), WORKING, false)
      for (const [i, n] of needs.entries()) {
        m = read(m, [ANSWERED, READ, { ...READ, updatedAt: iso(9) } as OrgThread][i]!, n)
        const s = m.stays.get(ASKS.id)
        expect(s, 'never released by news').toBeDefined()
        if (s && placeOnly(s) && s.news) expect(n, `drawn live after news only while it needs him (${needs.join(',')} at ${i})`).toBe(true)
      }
    }
  })
})

describe('his later presses on a card a stay holds', () => {
  const live = () => read(read(replied(), WORKING, false), ANSWERED, true)

  it('his words from the card field over a place held after news: one stay, greyed, "Replied"', () => {
    const m = stayChose(live(), ANSWERED, T0 + 6 * 60_000, REPLIED_WORD, false, NEXT.text)
    expect(heldIds(m)).toEqual([ASKS.id])
    expect(cardGreyed(m, ASKS.id)).toBe(true)
    expect(m.stays.get(ASKS.id)!.word).toBe(REPLIED_WORD)
  })

  it('the words of an earlier press that the thread holds are that press no more: a new message of his is seen', () => {
    const s = live().stays.get(ASKS.id)!
    expect(s.pressWords, 'his question is filed: not owed').toBeUndefined()
    expect(hisActSince(s, { ...ANSWERED, messages: [...ANSWERED.messages, NEXT] } as OrgThread)).toBe(true)
  })

  it('his words from elsewhere (the chat) are one more press on the stay of a list that holds every press: greyed "Replied" where it stands', () => {
    const after = { ...READ, state: 'working', updatedAt: iso(6), messages: [...READ.messages, NEXT] } as unknown as OrgThread
    const m = read(live(), after, false)
    expect(cardGreyed(m, ASKS.id), 'kept and greyed').toBe(true)
    expect(m.stays.get(ASKS.id)!.word).toBe(REPLIED_WORD)
    expect(settleStays(live(), [after], listed([after]), false).stays.has(ASKS.id), 'a list that does not hold every press lets it go, as before').toBe(false)
  })

  it('words sent while something else on the card is still his are told to its stay and do not end it', () => {
    const m = pressWordsOn(live(), ASKS.id, NEXT.text)
    const after = { ...ANSWERED, updatedAt: iso(6), messages: [...ANSWERED.messages, NEXT] } as unknown as OrgThread
    expect(hisActSince(m.stays.get(ASKS.id)!, after)).toBe(false)
    expect(pressWordsOn(NO_STAYS, ASKS.id, NEXT.text), 'no stay: nothing held').toBe(NO_STAYS)
  })

  it('his words from a box\'s own field are drawn on the card they grey, as the thread files them', () => {
    const after = { ...READ, state: 'working', updatedAt: iso(6), messages: [...READ.messages, NEXT] } as unknown as OrgThread
    const m = stayFollowedCard(NO_STAYS, READ, T0 + 6 * 60_000, NEXT.text)
    expect(drawStays([after], m)![0]!.messages.some((x) => x.id === NEXT.id), 'drawn').toBe(true)
    expect(m.stays.get(READ.id)!.word).toBe(REPLIED_WORD)
    // From the card's own field the field's note says them (thread-sending.tsx): the row waits for the stay's end.
    const held = stayChose(NO_STAYS, READ, T0 + 6 * 60_000, REPLIED_WORD, false, NEXT.text)
    expect(drawStays([after], held)![0]!.messages.some((x) => x.id === NEXT.id)).toBe(false)
  })
})

describe('only his Clear all lets the held cards go, and a greyed card is not counted', () => {
  it('Clear all releases every stay, live or greyed', () => {
    const m = read(read(replied(), WORKING, false), ANSWERED, true)
    expect(clearPast(m, new Set()).next).toBe(NO_STAYS)
  })

  it('a card greyed whole is not among the ones that need him, with the sweep on and off', () => {
    const other = { ...ASKS, id: 'th-hose00000001', title: 'garden hose' } as OrgThread
    const rows = [ASKS, other]
    const m = replied()
    const now = T0 + 5 * 60_000
    const groups = drawnGroups(groupThreads(rows, now))
    const sweep = pageSweep({ groups, rows, held: heldBy(m.stays), shown: () => true, shared: new Set() }, undefined, now)
    expect(sweep.count.needs, 'sweep on: the greyed one is not counted while the server still has it as a decision').toEqual([other.id])
    expect(groups.needs.length - stayedIn(groups.needs, m), 'sweep off: the cards of the group less the greyed').toBe(1)
  })
})

describe('where he has no Clear all key (threads_ack_clear off), a held card keeps its old ways out', () => {
  /** The read of a list that holds every press, with no key: `needs` null (useAckStay.tsx). */
  const noKey = (m: AckStays, row: OrgThread) => settleStays(m, [row], listed([row]), true, undefined, null)
  /** Every stay such a read leaves can end without Clear all: none, or only a place, which his next input lets go. */
  const endsWithoutKey = (m: AckStays) => [...m.stays.values()].every((s) => placeOnly(s))

  it('news that does not need him leaves only its place held, live: never a grey nothing would end', () => {
    const m = noKey(noKey(replied(), WORKING), ANSWERED)
    expect(endsWithoutKey(m)).toBe(true)
    expect(drawStays([ANSWERED], m)![0], 'drawn live').toBe(ANSWERED)
  })

  it('a card held for its place that needs him no more is not greyed again', () => {
    const m = noKey(noKey(noKey(replied(), WORKING), ANSWERED), READ)
    expect(endsWithoutKey(m)).toBe(true)
    expect(cardGreyed(m, ASKS.id)).toBe(false)
  })

  it('his act from elsewhere ends the stay, as before the one stay', () => {
    const placed = noKey(noKey(replied(), WORKING), ANSWERED)
    const acted = { ...READ, updatedAt: iso(6), messages: [...READ.messages, NEXT] } as unknown as OrgThread
    expect(hisActSince(placed.stays.get(ASKS.id)!, acted), 'the fixture is his act').toBe(true)
    expect(noKey(placed, acted).stays.has(ASKS.id)).toBe(false)
    // With the key the same read greys it again where it stands: the one stay.
    expect(cardGreyed(read(read(read(replied(), WORKING, false), ANSWERED, true), acted, false), ASKS.id)).toBe(true)
  })

  it('the class: after any reads with no key, every stay left can end without Clear all', () => {
    for (const rows of [[WORKING], [WORKING, ANSWERED], [WORKING, ANSWERED, READ], [ANSWERED, READ], [READ]]) {
      let m = replied()
      for (const row of rows) m = noKey(m, row)
      const greyedByNews = [...m.stays.values()].filter((s) => !placeOnly(s) && s.row !== ASKS)
      expect(greyedByNews, rows.map((r) => r.state).join(' > ')).toEqual([])
    }
  })
})
