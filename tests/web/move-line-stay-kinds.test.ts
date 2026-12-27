/**
 * Every kind of stay of his, released to another group, leaves no "Moved to" line (web/src/components/
 * org/thread-moves.ts releasedBetween, ack-stay-draw.ts stayHold; 2026-12-11, measured on the deployed
 * build: Clear all on two greyed cards whose real group was another left two lines, and 6 s later every
 * card below moved up 76 px, a second move of the list). The kinds are read from the source: every
 * function of the stays model that returns a list's stays (ack-stay.ts, ack-stay-place.ts, gone-stay.ts), so a kind
 * added later fails here until it is classed. Each is run through the real path: the stays drawn over
 * the list's rows (drawStays), the groups' places read with the list's holds (placesOf with stayHold),
 * then the release (releaseAll) and the next read. A move the node made (its close as finished) keeps
 * its line, as before. Invented garden data.
 */
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import type { ThreadGroup } from '../../src/core/org/thread-groups.js'
import type { OrgThread } from '../../web/src/api/org-threads'
import * as model from '../../web/src/components/org/ack-stay'
import * as close from '../../web/src/components/org/gone-stay'
import { drawStays, releaseAll, stayHold } from '../../web/src/components/org/ack-stay-draw'
import { movesBetween, placesOf, shownGroups } from '../../web/src/components/org/thread-moves'
import type { AckStays } from '../../web/src/components/org/ack-stay'

const T0 = Date.parse('2026-12-11T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-trellis00001'
const BOX = 'tm-trellis00001'
/** The card as he pressed on it: an answer for him, in Needs you. */
const PRESSED = {
  id: ID, title: 'trellis wire', state: 'answered', createdAt: iso(-30), updatedAt: iso(-5),
  messages: [{ id: BOX, at: iso(-10), text: 'Is the trellis wire up?', via: 'chat', answer: { text: 'The trellis wire is up.', at: iso(-5) } }],
} as unknown as OrgThread
/** The card as the server files it after his press: the node's turn, in For your information (on screen too). */
const LIVE = { ...PRESSED, state: 'working', updatedAt: iso(-1) } as unknown as OrgThread
const CLOSED = { ...LIVE, state: 'answered', closed: { how: 'finished', by: 'agent', at: iso(-1), why: 'The wire is up.' } } as unknown as OrgThread

/** The list's grouping, cut to what a move needs: Needs you for an answer waiting, else For your information. */
function groups(rows: readonly OrgThread[]): Record<ThreadGroup, OrgThread[]> {
  const g: Record<ThreadGroup, OrgThread[]> = { needs: [], read: [], working: [], waiting: [], known: [], done: [], archived: [] }
  for (const t of rows) (t.state === 'answered' && !t.closed ? g.needs : g.read).push(t)
  return g
}

const S = model.NO_STAYS
const now = T0
/** Each function of the stays model: the list's stays it leaves for the card, and whether the release then leaves a line. */
const KINDS: Record<string, { stays: () => AckStays; live?: OrgThread; line: boolean; why: string }> = {
  stayAcked: { stays: () => model.stayAcked(S, PRESSED, now), line: false, why: 'his Acknowledge greys the card whole' },
  stayChose: { stays: () => model.stayChose(S, PRESSED, now, 'Chose Wire', false), line: false, why: 'his choice greys it whole' },
  staySnoozed: { stays: () => model.staySnoozed(S, PRESSED, now), line: false, why: 'his Snooze greys it whole' },
  stayFolded: { stays: () => model.stayFolded(S, PRESSED, now), line: false, why: 'his \u00d7 greys it whole till its fold' },
  stayAside: { stays: () => model.stayAside(S, PRESSED, now), line: false, why: 'he put one message aside: the place of its card alone is held, drawn live' },
  stayUnread: { stays: () => model.stayUnread(S, PRESSED, [], now), line: false, why: 'he marked one message unread: the place of its card alone is held, drawn live' },
  placeAfterUndo: { stays: () => model.placeAfterUndo(model.stayAcked(S, PRESSED, now), S, ID), line: false, why: 'his Undo took the stay away: its place alone is held, drawn live' },
  undoAtOnce: { stays: () => model.undoAtOnce(model.stayAcked(S, PRESSED, now), S, ID), line: false, why: 'his Undo ends the grey at once: its place alone is held, drawn as before his press while the write is out' },
  undoAnswered: { stays: () => model.undoAnswered(model.undoAtOnce(model.stayAcked(S, PRESSED, now), S, ID), ID, now), line: false, why: 'the server took his Undo: its place alone is held, drawn live' },
  undoRefused: { stays: () => model.undoRefused(model.undoAtOnce(model.stayAcked(S, PRESSED, now), S, ID), model.stayAcked(S, PRESSED, now), ID, now), line: false, why: 'his Undo refused: greyed whole again in its place' },
  stayApproved: { stays: () => model.stayApproved(S, PRESSED, now, 'ap-trellis01', 'Approved', true), line: false, why: 'his answer to an approval with more waiting keeps the card in its place' },
  approvalNews: { stays: () => model.approvalNews(model.stayAcked(S, PRESSED, now), LIVE), line: false, why: 'a live approval ends its grey: drawn live at once, nothing moves at the release' },
  stayBoxes: { stays: () => model.stayBoxes(S, PRESSED, [BOX], now), line: false, why: 'a box greyed, the card drawn live: nothing moves at the release' },
  stayLastBox: { stays: () => model.stayLastBox(S, PRESSED, BOX, now), line: false, why: 'his press on its last box keeps the card in its place while it is out' },
  boxPressAnswered: { stays: () => model.boxPressAnswered(model.stayLastBox(S, PRESSED, BOX, now), ID, true, now), line: false, why: 'the server read his last box: the card greys whole' },
  boxPressMoved: { stays: () => model.boxPressMoved(model.stayBoxes(S, PRESSED, [BOX], now), PRESSED, true, now), line: false, why: 'the server moved the card after his box press: it keeps its place' },
  stayFollowed: { stays: () => model.stayFollowed(S, PRESSED, BOX, now, true), line: false, why: 'his Follow up on its last box keeps the card in its place' },
  stayFollowedCard: { stays: () => model.stayFollowedCard(S, PRESSED, now, 'Tie it at dusk.'), line: false, why: 'his words sent from a box\'s own field grey the card whole' },
  pressWordsOn: { stays: () => model.pressWordsOn(model.stayAcked(S, PRESSED, now), ID, 'Tie it at dusk.'), line: false, why: 'his words sent from a card a stay already holds are that stay\'s press: still greyed whole' },
  refusePress: { stays: () => model.refusePress(model.stayAcked(S, PRESSED, now), ID), line: false, why: 'his write refused: the card is live again, nothing moves at the release' },
  pressFiled: { stays: () => model.pressFiled(model.stayAcked(S, PRESSED, now), ID, { at: iso(0), boxes: [] }), line: false, why: 'the server filed his Acknowledge: still greyed whole' },
  undoStay: { stays: () => model.undoStay(model.pressFiled(model.stayAcked(S, PRESSED, now), ID, { at: iso(0), boxes: [] }), ID, { at: iso(0), boxes: [] }), line: false, why: 'his Undo puts the card back live: nothing moves at the release' },
  undoWaits: { stays: () => model.undoWaits(model.stayAcked(S, PRESSED, now), ID, { at: iso(0), boxes: ['tm-1'] }, true), line: false, why: 'his Undo of one box is out: still greyed whole' },
  pressGone: { stays: () => model.pressGone(model.pressFiled(model.stayAcked(S, PRESSED, now), ID, { at: iso(0), boxes: [] }), ID, { at: iso(0), boxes: [] }), line: false, why: 'its Undo refused: still greyed whole' },
  refuseChoice: { stays: () => model.refuseChoice(model.stayChose(S, PRESSED, now, 'Chose Wire', false), ID, undefined, false), line: false, why: 'his choice refused: the card is live again' },
  stayGone: { stays: () => close.stayGone(S, [[PRESSED, CLOSED]], now), live: CLOSED, line: true, why: 'another task closed it, no press of his: its "Moved to" line stays' },
}

/** The functions of a stays file that return a list's stays. */
const kindsIn = (file: string) => [...readFileSync(file, 'utf8').matchAll(/export function (\w+)\([^{]*?\): AckStays \{/g)].map((m) => m[1]!)

describe('every kind of stay, released to another group, leaves no line unless the node made the move', () => {
  it('every function of the stays model is classed here', () => {
    const found = [...kindsIn('web/src/components/org/ack-stay.ts'), ...kindsIn('web/src/components/org/ack-stay-place.ts'), ...kindsIn('web/src/components/org/gone-stay.ts')]
    expect(found.length).toBeGreaterThan(10)
    for (const f of found) expect(KINDS[f], `${f} returns a list's stays: class it in KINDS`).toBeTruthy()
    for (const f of Object.keys(KINDS)) expect(found, `${f} is no longer in the stays model`).toContain(f)
  })

  for (const [kind, k] of Object.entries(KINDS)) {
    it(`${kind}: ${k.why}`, () => {
      const live = [k.live ?? LIVE]
      const m = k.stays()
      const was = placesOf(groups(drawStays(live, m) ?? []), (id) => stayHold(m, id))
      const { next } = releaseAll(m)
      const after = placesOf(groups(drawStays(live, next) ?? []), (id) => stayHold(next, id))
      expect(movesBetween(was, after, shownGroups(new Set())).map((x) => x.id)).toEqual(k.line ? [ID] : [])
      // The same move with no stay of the list: its line, so the case above did move a card.
      expect(movesBetween(placesOf(groups([PRESSED])), placesOf(groups(live)), shownGroups(new Set())).map((x) => x.id)).toEqual([ID])
    })
  }
})
