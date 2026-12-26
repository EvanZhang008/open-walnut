/**
 * His press on a card's last box is a box stay on every card, one box or many (experiment
 * threads_ack_stays; web/src/components/org/ack-stay.ts stayLastBox, boxPressAnswered, useAckStay.tsx
 * update). 2026-12-08 review R1, the incident's own shape: a card with ONE box, the node rewrote that
 * box after he saw it, he pressed its Acknowledge; the page guessed from its stale row that the press
 * took the card, greyed the card whole, and the next read put it back live with no word (the server
 * had read nothing). Now:
 *  - the press greys that box, the card keeping its place, while the write is out (no news ends it);
 *  - the server read it: the card greys whole, as it stood at his press;
 *  - the server read nothing (its entry filed anew since he saw it, `skipped`): the box stays greyed
 *    as he saw it, its picture where it stood (thread-box-pictures.ts), the new words a live box.
 * Invented garden data.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { NO_STAYS, boxGreyed, boxPressAnswered, cardGreyed, cardLabelBox, refusePress, stayAcked, stayBoxes, stayFollowed, stayLastBox } from '../../web/src/components/org/ack-stay'
import { drawStays, settleStays } from '../../web/src/components/org/ack-stay-draw'
import { withStayPictures } from '../../web/src/components/org/thread-box-pictures'
import { blankComments } from '../helpers/source-literals'
import type { OrgThread } from '../../web/src/api/org-threads'
import type { CardBox } from '../../web/src/components/org/thread-card-boxes-model'

const at = (min: number) => new Date(Date.UTC(2026, 11, 8, 7, min)).toISOString()
const T0 = Date.UTC(2026, 11, 8, 8, 0)
/** One box: the answer read, only the node's update unread. */
const card = (reply: string, replyAt: string): OrgThread => ({
  id: 'th-0000000ce001', title: 'The compost bins', titled: true, state: 'answered', createdAt: at(0), updatedAt: replyAt, reply, replyAt,
  messages: [{ id: 'tm-0000ce0011', at: at(2), text: 'Are the bins turned?', via: 'chat', answer: { text: 'Yes, both.', at: at(4) }, readAt: at(5) }],
} as unknown as OrgThread)
const before = card('The bins are turned.', at(10))
const after = card('The bins are turned; the left one needs a lid.', at(20))
const listed = (rows: readonly OrgThread[]) => new Set(rows.map((t) => t.id))
const seen = { description: at(10) }

describe('his press on a card\'s last box greys that box, never the card on a guess', () => {
  it('while the write is out: the box greyed, the card in its place, not greyed whole; no news ends it', () => {
    const m = stayLastBox(NO_STAYS, before, 'description', T0, seen)
    expect(cardGreyed(m, before.id)).toBe(false)
    expect(boxGreyed(m, before.id, 'description', at(10))).toBe(true)
    // The server's answer drawn first (the node's newer words): still his press, out.
    expect(settleStays(m, [after], listed([after]))).toBe(m)
    // Drawn as it stood at his press, in its place, also once the list's own row reads his press as
    // taken (useOrgThreads draws a pending write's row as the server would file it: closed).
    expect(drawStays([after], m)![0]!.state).toBe('answered')
    const closed = { ...after, closed: true, state: 'done' } as unknown as OrgThread
    expect(drawStays([closed], m)![0], 'never the guess of the list').toBe(before)
  })

  it('the server read nothing (filed anew since he saw it): the box stays greyed as he saw it, the card live, its new words a box of their own', () => {
    let m = stayLastBox(NO_STAYS, before, 'description', T0, seen)
    m = boxPressAnswered(m, before.id, false, T0 + 200)
    m = settleStays(m, [after], listed([after]))
    expect(m.stays.size, 'the stay is kept: nothing is put back with no word').toBe(1)
    expect(cardGreyed(m, before.id)).toBe(false)
    expect(boxGreyed(m, before.id, 'description', at(10)), 'the box as he saw it').toBe(true)
    expect(boxGreyed(m, before.id, 'description', at(20)), 'the node\'s new words').toBe(false)
    // The box he pressed drawn where it stood, greyed, beside the live one (thread-box-pictures.ts).
    type Box = CardBox<OrgThread['messages'][number]>
    const box = (when: string, text: string): Box => ({ key: 'description', ackId: 'description', kind: 'update', messages: [], text, at: when, ack: { id: 'description', at: when } } as Box)
    const drawn = withStayPictures([box(at(20), after.reply!)], m.stays.get(before.id), () => [box(at(10), before.reply!)])
    expect(drawn.map((b) => b.ack!.at)).toEqual([at(10), at(20)])
  })

  // 2026-12-26: the server keeps the words a node writes over as a reply of their own, so it takes this press and says the new
  // words are still his. Read as news, that answer took the greyed box off the card under his pointer.
  it('the server read what he saw and its new words are his: the box stays greyed as he saw it, and greys no more than that', () => {
    let m = stayLastBox(NO_STAYS, before, 'description', T0, seen)
    m = boxPressAnswered(m, before.id, true, T0 + 200, true)
    m = settleStays(m, [after], listed([after]), true)
    expect(cardGreyed(m, before.id)).toBe(false)
    expect(boxGreyed(m, before.id, 'description', at(10)), 'the box as he saw it').toBe(true)
    expect(boxGreyed(m, before.id, 'description', at(20)), 'the node\'s new words').toBe(false)
    expect(m.stays.get(before.id)!.row, 'its picture is of the card at his press').toBe(before)
    expect(drawStays([after], m)![0]!.reply, 'the card is live').toBe(after.reply)
    expect(settleStays(m, [after], listed([after]), true), 'the next read of the same row changes nothing').toBe(m)
    // It asks him nothing any more (its node took it on): greyed where it stands, as any card his press holds.
    const taken = { ...after, state: 'working', updatedAt: at(30) } as unknown as OrgThread
    expect(cardGreyed(settleStays(m, [taken], listed([taken]), true, undefined, () => false), before.id)).toBe(true)
  })

  it('the same where the page guessed that his press took the card: off the list, then back in it with the new words', () => {
    let m = stayBoxes(NO_STAYS, before, ['description'], T0, false, seen)
    const guessed = { ...before, closed: { at: at(12), how: 'acked' }, state: 'done' } as unknown as OrgThread
    m = settleStays(m, [guessed], new Set(), true, undefined, () => false)
    m = settleStays(m, [after], listed([after]), true)
    expect(boxGreyed(m, before.id, 'description', at(10)), 'the box as he saw it').toBe(true)
    expect(cardGreyed(m, before.id)).toBe(false)
    // Back in the list with nothing new on it (reopened, his read taken back): his again, no grey.
    let r = settleStays(stayBoxes(NO_STAYS, before, ['description'], T0, false, seen), [guessed], new Set(), true, undefined, () => false)
    r = settleStays(r, [before], listed([before]), true)
    expect(boxGreyed(r, before.id, 'description', at(10))).toBe(false)
  })

  it('the server read it: the card greys whole, as it stood at his press', () => {
    let m = stayLastBox(NO_STAYS, before, 'description', T0, seen)
    m = boxPressAnswered(m, before.id, true, T0 + 200)
    expect(cardGreyed(m, before.id)).toBe(true)
    expect(m.stays.get(before.id)!.row).toBe(before)
    expect(m.deadline).toBeGreaterThan(T0)
  })

  // 2026-12-11: a card greyed whole by its only box's Acknowledge hid its reply field and Snooze with
  // their room kept (a 36 px blank); its "Acknowledged" now stands where the key he pressed was.
  it('greyed whole by a box\'s press: that box holds the card\'s label; never while the press is out, nor for the card\'s own key, nor after its Undo', () => {
    let m = stayLastBox(NO_STAYS, before, 'description', T0, seen)
    expect(cardLabelBox(m, before.id), 'the write is out').toBeUndefined()
    m = boxPressAnswered(m, before.id, true, T0 + 200)
    expect(cardLabelBox(m, before.id)).toBe('description')
    expect(cardLabelBox(refusePress(m, before.id), before.id), 'its Undo puts the card back').toBeUndefined()
    expect(cardLabelBox(stayAcked(NO_STAYS, before, T0), before.id), 'the card\'s own Acknowledge').toBeUndefined()
    const unread = boxPressAnswered(stayLastBox(NO_STAYS, before, 'description', T0, seen), before.id, false, T0 + 200)
    expect(cardLabelBox(unread, before.id), 'the server read nothing: the box alone greyed').toBeUndefined()
  })

  it('a card with a box greyed before: drawn and greyed whole as it stood at this press, never at the first one', () => {
    // His Follow up from the first box greyed it; the card now holds his new question too (taller).
    let m = stayBoxes(NO_STAYS, before, ['tm-0000ce0011'], T0, true)
    const asked = { ...before, messages: [...before.messages, { id: 'tm-0000ce0012', at: at(12), text: 'And the lids?', via: 'chat' }] } as unknown as OrgThread
    m = stayLastBox(m, asked, 'description', T0 + 100, seen)
    expect(drawStays([{ ...asked, closed: true } as unknown as OrgThread], m)![0], 'drawn as at this press').toBe(asked)
    m = boxPressAnswered(m, asked.id, true, T0 + 300)
    expect(m.stays.get(asked.id)!.row, 'greyed whole as at this press').toBe(asked)
    // Two boxes greyed by him: the card's "Acknowledged" stands in its own row (over its Acknowledge n
    // replies key), never at this box's foot with Clear all added to the tools row (2026-12-12: 36 px).
    expect(cardLabelBox(m, asked.id), 'boxes greyed one by one: the row holds the label').toBeUndefined()
  })

  // 2026-12-08 review M1: a refused (or timed-out: the store answers both as not ok) press of the last box
  // left its hold behind, so the card was drawn at that press for five minutes, the node's news hidden.
  for (const how of ['refused', 'timed out'] as const) {
    it(`box A greyed, his press on B (the last box) ${how}: the new content drawn, A still greyed, B live`, () => {
      let m = stayBoxes(NO_STAYS, before, ['tm-0000ce0011'], T0, false, { 'tm-0000ce0011': at(4) })
      m = stayLastBox(m, before, 'description', T0 + 100, seen)
      m = refusePress(m, before.id, ['description'])
      const s = m.stays.get(before.id)!
      expect(s.pending, 'no hold of the card\'s look left').toBeUndefined()
      expect(s.kept, 'nor its place').toBeUndefined()
      expect(drawStays([after], m)![0]!.reply, 'the node\'s new words drawn').toBe(after.reply)
      expect(boxGreyed(m, before.id, 'tm-0000ce0011', at(4)), 'A still greyed').toBe(true)
      expect(boxGreyed(m, before.id, 'description', at(10)), 'B live').toBe(false)
      expect(settleStays(m, [after], listed([after])).stays.has(before.id), 'news reaches it again').toBe(true)
    })
  }

  it('a card kept in place by his Follow up keeps that, after a failed press on its last box', () => {
    let m = stayFollowed(NO_STAYS, before, 'tm-0000ce0011', T0, true)
    expect(m.stays.get(before.id)!.kept).toBe(true)
    m = refusePress(stayLastBox(m, before, 'description', T0 + 100, seen), before.id, ['description'])
    expect(m.stays.get(before.id)!.kept).toBe(true)
    expect(m.stays.get(before.id)!.pending).toBeUndefined()
  })

  it('the hook greys the card whole on its own Acknowledge only; a box\'s own press waits for the server', () => {
    const src = blankComments(fs.readFileSync('web/src/components/org/useAckStay.tsx', 'utf8'))
    expect(src).toMatch(/const whole = how === 'ack' && box === undefined;/)
    expect(src).toMatch(/last \? stayLastBox\(/)
    expect(src).toMatch(/last \? boxPressAnswered\(h\.m, threadId, !none, since, owed\) :/)
    // That press is held by its stay (`held`): the store takes the card only once the server read it.
    expect(src).toMatch(/last \? \{ \.\.\.opts, held: true, skipped:/)
  })

  it('the store: a press a stay draws leaves only on the server\'s word; any other leaves at once and comes back with the reason when nothing was read', () => {
    const src = blankComments(fs.readFileSync('web/src/components/org/useOrgThreads.ts', 'utf8'))
    expect(src).toMatch(/let mark = predicted && !opts\?\.held \? markLeft\(/)
    expect(src).toMatch(/if \(opts\?\.held && predicted && !readNone && !kept && !shut\) mark = markLeft\(/)
    expect(src).toMatch(/if \(mark && readNone\) dropLeft\(node, threadId, mark\);/)
    expect(src).toMatch(/node\.failures\.set\(threadId, failureOfPatch\(patch, CHANGED_WORDS, opts\?\.box\)\)/)
  })
})
