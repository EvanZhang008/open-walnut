/**
 * While his press on a card's decision holds the card greyed whole and drawn live (ack-stay-draw.ts
 * drawnLive, greyedLive), nothing is drawn above the box he pressed in that was not drawn there at his
 * press (web/src/components/org/thread-box-held-above.ts). 2026-12-12, thread-decision-card.spec.ts in
 * file order: the session's live words were filed on an earlier exchange of his, behind Earlier at his
 * press; that exchange came out as a box above the decision box and pushed it 226.5 px down at the
 * turn's start. Invented garden data.
 */
import { describe, expect, it, vi } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

import { DECISION_BOX, NO_STAYS, stayAcked, stayChose, stayLastBox } from '../../web/src/components/org/ack-stay'
import { REPLIED_WORD } from '../../web/src/components/org/stay-words'
import { BELOW_KEY, heldAboveOf, holdAbove, newPartOf, pressAboveOf, type HeldAbove } from '../../web/src/components/org/thread-box-held-above'
import { blankComments } from '../helpers/source-literals'
import type { OrgThread } from '../../web/src/api/org-threads'
import type { CardBox } from '../../web/src/components/org/thread-card-boxes-model'

type M = OrgThread['messages'][number]
type Box = CardBox<M>

const at = (min: number) => new Date(Date.UTC(2026, 11, 12, 9, min)).toISOString()
const T0 = Date.UTC(2026, 11, 12, 10, 0)
/** A fresh row per case: the held pictures are kept per row object (a module WeakMap), so no case reads another's. */
const rowOf = () => ({ id: 'th-00000000ab01', title: 'The bean rows', titled: true, state: 'needs', createdAt: at(0), updatedAt: at(10), messages: [] }) as unknown as OrgThread
const msg = (id: string, text: string, min: number): M => ({ id, text, at: at(min), via: 'chat' }) as unknown as M
const decision: Box = { key: DECISION_BOX, ackId: DECISION_BOX, kind: 'decision', messages: [], at: at(10), ack: null }
/** An earlier exchange of his (read: behind Earlier at his press), the live words filed on it. */
const beansLive: Box = { key: 'tm-00000ab011', ackId: 'tm-00000ab011', kind: 'answer', messages: [msg('tm-00000ab011', 'How deep for the beans?', 2)], at: at(3), asked: at(2), ack: null, live: true } as Box
/** The same follow-ups of his, still waiting, below the decision box at his press. */
const beansWaiting: Box = { ...beansLive, kind: 'waiting', at: at(2), live: undefined }
/** A question of his still waiting, open above the decision at his press. */
const rowsWaiting: Box = { key: 'tm-00000ab021', ackId: 'tm-00000ab021', kind: 'waiting', messages: [msg('tm-00000ab021', 'Which rows first?', 4)], at: at(4), asked: at(4), ack: null }
const rowsAnswered: Box = { ...rowsWaiting, kind: 'answer', text: 'The south rows.', at: at(12), ack: { id: 'tm-00000ab021', at: at(12) } }

const chose = () => { const row = rowOf(); return stayChose(NO_STAYS, row, T0, REPLIED_WORD, false).stays.get(row.id)! }
/** The card drawn through his press and what follows, as BoxesGround draws it: the held picture kept from render to render. */
function walk(stays: ReadonlyArray<ReturnType<typeof chose> | undefined>, frames: Box[][]): string[][] {
  let held: HeldAbove<M> | null = null
  let last: Box[] | null = null
  return frames.map((drawn, k) => {
    held = pressAboveOf(held, stays[k], drawn, last)
    last = holdAbove(drawn, held)
    return last.map((b) => b.key)
  })
}

/** Each of his messages and each Acknowledge drawn once: the ids of his bubbles and of the boxes' acks, counted. */
const onceEach = (drawn: readonly Box[]) => {
  const ids = drawn.flatMap((b) => [...b.messages.map((m) => `message ${m.id}`), ...(b.ack ? [`ack ${b.ackId}`] : [])])
  return ids.filter((id, k) => ids.indexOf(id) !== k)
}

describe('a card his press on its decision holds: nothing new above the box he pressed in', () => {
  it('the live words filed on an exchange that was behind Earlier at his press are drawn below the decision box, never above it', () => {
    const s = chose()
    const [press, start] = walk([s, s], [[decision], [beansLive, decision]])
    expect(press).toEqual([DECISION_BOX])
    expect(start, 'the decision box first, as at his press; the live words under it').toEqual([DECISION_BOX, beansLive.key])
  })

  // The probe of 2026-12-12 (file order): the decision box first at his press, his follow-ups waiting
  // below it; the press files his reply, the row no longer holds the task's ask, the decision box takes a
  // later time and goes under the follow-ups in the same drawing that starts the stay (201 px).
  it('the decision box moved under a box by the press itself: drawn first, as he saw it before his press, through the live words', () => {
    const s = chose()
    const [press, first, start] = walk([undefined, s, s], [[decision, beansWaiting], [beansWaiting, decision], [beansLive, decision]])
    expect(press).toEqual([DECISION_BOX, beansWaiting.key])
    expect(first, 'the drawing that starts the stay').toEqual([DECISION_BOX, beansWaiting.key])
    expect(start, 'the turn\'s start').toEqual([DECISION_BOX, beansLive.key])
  })

  it('the card drawn anew in the stay (another branch, its boxes mounted again) keeps the picture of his press', () => {
    const s = chose()
    // His press: the first drawing with the stay, the one before it as he saw it.
    expect(heldAboveOf(s, [beansWaiting, decision], [decision, beansWaiting])?.above).toEqual([])
    // Mounted again, nothing drawn before it, the decision box moved under the follow-ups: the same picture.
    const again = [beansLive, decision]
    expect(holdAbove(again, heldAboveOf(s, again, null)).map((b) => b.key)).toEqual([DECISION_BOX, beansLive.key])
  })

  // Review 1 of 3c3355a975, F4: a first drawing with no decision box kept an empty picture, and that switched the hold off for the stay.
  it('a drawing with no decision box keeps nothing: the next one that draws it is read', () => {
    const s = chose()
    expect(heldAboveOf(s, [beansLive], null)).toBeNull()
    expect(heldAboveOf(s, [rowsWaiting, decision], null)?.above.map((b) => b.key)).toEqual([rowsWaiting.key])
  })

  // Review 1 of 3c3355a975, F1: the box was drawn as at his press above AND whole again below.
  it('an answer that arrives on a box above it is drawn below it as its new words alone: each of his messages, field and Acknowledge once', () => {
    const s = chose()
    let held: HeldAbove<M> | null = pressAboveOf(null, s, [rowsWaiting, decision])
    held = pressAboveOf(held, s, [rowsAnswered, decision])
    const drawn = holdAbove([rowsAnswered, decision], held)
    expect(drawn.map((b) => b.key)).toEqual([rowsWaiting.key, DECISION_BOX, BELOW_KEY(rowsWaiting.key)])
    // Above: the box as at his press (no words come into it, so its height is the same).
    expect(drawn[0]).toBe(rowsWaiting)
    // Below: the answer alone, a part with none of his bubbles, no Acknowledge (so no second data-ack-id) and no field (`part`).
    expect(drawn[2]).toMatchObject({ text: 'The south rows.', messages: [], ack: null, part: true })
    expect(onceEach(drawn), 'drawn twice').toEqual([])
    expect(drawn.filter((b) => !b.part).map((b) => b.key), 'one box per key his Acknowledge or field could reach').toEqual([rowsWaiting.key, DECISION_BOX])
  })

  // Review 1 of 3c3355a975, F2: a box above took its words from the stream, so it grew under the hold.
  it('a box above that was not live at his press is drawn from its picture: the live words are its new part below', () => {
    const s = chose()
    const writing: Box = { ...rowsWaiting, kind: 'answer', at: at(12), live: true }
    const drawn = holdAbove([writing, decision], pressAboveOf(null, s, [rowsWaiting, decision]))
    expect(drawn[0], 'above: no live words attached').toBe(rowsWaiting)
    expect(drawn.slice(1).map((b) => b.key)).toEqual([DECISION_BOX, BELOW_KEY(rowsWaiting.key)])
    expect(drawn[2]).toMatchObject({ live: true, messages: [], ack: null, part: true })
    expect(onceEach(drawn)).toEqual([])
  })

  it('a box above whose foot or marks changed is drawn from its picture, nothing below', () => {
    const s = chose()
    const marked: Box = { ...rowsWaiting, waits: false, unread: true }
    const drawn = holdAbove([marked, decision], pressAboveOf(null, s, [rowsWaiting, decision]))
    expect(drawn.map((b) => b.key)).toEqual([rowsWaiting.key, DECISION_BOX])
    expect(drawn[0], 'its picture: the height of his press').toBe(rowsWaiting)
  })

  it('a box live at his press keeps streaming where it is: drawn as it is now, nothing below', () => {
    const s = chose()
    const grown: Box = { ...beansLive }
    const drawn = holdAbove([grown, decision], pressAboveOf(null, s, [beansLive, decision]))
    expect(drawn.map((b) => b.key)).toEqual([beansLive.key, DECISION_BOX])
    expect(drawn[0]).toBe(grown)
  })

  // Review 1 of 3c3355a975, F3: a box the card draws no more (behind Earlier now, the compact card's old newest box) was still drawn.
  it('a box of his press the card no longer draws is not drawn', () => {
    const s = chose()
    const drawn = holdAbove([decision, beansLive], pressAboveOf(null, s, [rowsWaiting, decision]))
    expect(drawn.map((b) => b.key)).toEqual([DECISION_BOX, beansLive.key])
  })

  it('nothing new: no part', () => {
    expect(newPartOf(rowsWaiting, rowsWaiting)).toBeNull()
    expect(newPartOf(rowsAnswered, rowsAnswered)).toBeNull()
  })

  it('once the card lets go, it is drawn in its stored order', () => {
    const s = chose()
    const [, start, released] = walk([s, s, undefined], [[decision], [beansLive, decision], [beansLive, decision]])
    expect(start).toEqual([DECISION_BOX, beansLive.key])
    expect(released, 'no stay: the boxes in time order').toEqual([beansLive.key, DECISION_BOX])
  })

  it('a new press (a stay with another row) reads the card anew, as it was on his screen then', () => {
    const s = chose()
    const again = { ...s, row: { ...s.row, updatedAt: at(20) } as OrgThread }
    const [, , next, after] = walk([s, s, again, again], [[decision], [beansLive, decision], [beansLive, decision], [rowsWaiting, beansLive, decision]])
    expect(next, 'what he saw at the second press').toEqual([DECISION_BOX, beansLive.key])
    expect(after, 'a box drawn anew above it goes below, in the card\'s order').toEqual([DECISION_BOX, rowsWaiting.key, beansLive.key])
  })

  // 2026-12-12 review: with threads_choice_reads_box off a second reply that says the decision's words is
  // a box of the decision's kind too. The box he pressed in is the card's own decision box, by its key.
  it('a second box of the decision\'s kind is not the box he pressed in: the card\'s own decision box keeps its place', () => {
    const s = chose()
    const second: Box = { ...rowsAnswered, key: 'tm-00000ab031', ackId: 'tm-00000ab031', kind: 'decision', ack: null }
    // At his press: the second one, a waiting box, then the decision he pressed in. His press moves the decision first.
    const held = pressAboveOf(null, s, [decision, second, beansWaiting], [second, beansWaiting, decision], DECISION_BOX)
    expect(held?.key).toBe(DECISION_BOX)
    expect(held?.above.map((b) => b.key)).toEqual([second.key, beansWaiting.key])
    expect(holdAbove([decision, second, beansWaiting], held).map((b) => b.key), 'as he saw it at his press').toEqual([second.key, beansWaiting.key, DECISION_BOX])
    // With no key known it falls back to the kind (the first such box), as before.
    expect(pressAboveOf(null, chose(), [second, beansWaiting, decision])?.key).toBe(second.key)
  })

  // Rebase onto 57a67b0d9d: here every card greyed whole is drawn live (drawStays greyedLive), a box press
  // of his still out (`pending`) included, so its hold stays on while that press is out.
  it('a card greyed whole by his choice with a box press of his still out keeps the decision box first', () => {
    const row = rowOf()
    const chosen = stayChose(NO_STAYS, row, T0, REPLIED_WORD, false)
    const s = stayLastBox(chosen, row, rowsWaiting.key, T0 + 1000).stays.get(row.id)!
    expect(s.whole && !!s.pending, 'greyed whole, the box press out').toBe(true)
    const [press, start] = walk([s, s], [[decision], [beansLive, decision]])
    expect(press).toEqual([DECISION_BOX])
    expect(start, 'the live words under the decision box, as with no press out').toEqual([DECISION_BOX, beansLive.key])
  })

  it('a card acknowledged whole, no box pressed, is unchanged', () => {
    const row = rowOf()
    const s = stayAcked(NO_STAYS, row, T0).stays.get(row.id)!
    const drawn = [beansLive, decision]
    expect(pressAboveOf(null, s, [decision])).toBeNull()
    expect(holdAbove(drawn, pressAboveOf(null, s, drawn))).toBe(drawn)
  })
})

/** Every web/src source file once, comments blanked. */
function sources(): Map<string, string> {
  const out = new Map<string, string>()
  const walkDir = (d: string) => { for (const e of fs.readdirSync(d, { withFileTypes: true })) { const p = path.join(d, e.name); if (e.isDirectory()) walkDir(p); else if (/\.tsx?$/.test(e.name)) out.set(p, blankComments(fs.readFileSync(p, 'utf8'))) } }
  walkDir('web/src')
  return out
}

/**
 * The surfaces that draw a card's boxes outside a Threads list, so with no hold, each with its reason
 * (review 1 of 3c3355a975, F3). A site is found by its file and a word from its line's start to the tag's end.
 */
const NOT_HELD: ReadonlyArray<{ file: string; site: RegExp; why: string }> = [
  { file: 'web/src/components/org/TopThread.tsx', site: /compact: \{ onShowAll/, why: 'the card above a chat, not a Threads list: compact under its bar, its newest box alone by design, the others counted in its line (a box kept from his press would be a second one); or the same card floating from the row of the cards mode (TopThreadRow.tsx), one thread at a time' },
  { file: 'web/src/components/org/ThreadAskCard.tsx', site: /<ThreadItem/, why: 'a task\'s Needs you drawn as its thread\'s card among asks, not a Threads list: his input there does not let a card go' },
  { file: 'web/src/components/org/ThreadRefCard.tsx', site: /<ThreadItem/, why: 'a thread a reply names, drawn in the chat\'s flow, not a Threads list: his input there does not let a card go' },
  { file: 'web/src/components/org/ThreadTimeList.tsx', site: /<ThreadCardBoxes/, why: 'one conversation of the Time view: given that one box, so no box can come in above another; the list holds the items\' own order (thread-time-model.ts placed)' },
  { file: 'web/src/components/org/PoppedThreadCard.tsx', site: /<ThreadCardBoxes/, why: 'a thread of a task below popped into this list, drawn by its own card, never with the list\'s inList' },
]

describe('every surface that orders a card\'s boxes holds them under his press, or says why not', () => {
  const src = sources()
  it('each boxesInTimeOrder result is drawn through holdAbove, whose hold is on only in a Threads list and never compact', () => {
    const calls = [...src].filter(([f]) => !f.endsWith('thread-card-boxes-model.ts')).flatMap(([f, s]) => {
      const all = s.match(/\bboxesInTimeOrder\(/g)?.length ?? 0
      const named = [...s.matchAll(/const (\w+) = boxesInTimeOrder\(/g)].map((m) => m[1]!)
      expect(named.length, `${f}: every boxesInTimeOrder call is named, so its drawing can be followed`).toBe(all)
      return named.map((v) => ({ f, s, v }))
    })
    expect(calls.length, 'the boxes are ordered somewhere').toBeGreaterThan(0)
    for (const { f, s, v } of calls) {
      expect(new RegExp(`\\bholdAbove\\(${v}, holds && !compact \\? heldAboveOf\\(`).test(s), `${f}: ${v} is drawn without the hold of a Threads list (holdAbove(${v}, holds && !compact ? heldAboveOf(...) : null))`).toBe(true)
    }
    expect(/\bholds: inList\b/.test(src.get('web/src/components/org/OrgThreads.tsx') ?? ''), 'the Threads list card passes its inList fact to its boxes').toBe(true)
  })

  it('each site that draws a card or its boxes is in a Threads list (inList, or the list card\'s own box props) or listed with its reason', () => {
    const left = new Set(NOT_HELD)
    for (const [f, s] of src) {
      for (const m of s.matchAll(/<(ThreadItem|ThreadCardBoxes)\b/g)) {
        const site = s.slice(s.lastIndexOf('\n', m.index) + 1, s.indexOf('/>', m.index) + 2)
        if (/\binList\b|\{\.\.\.(boxProps|box)\}/.test(site)) continue
        const why = NOT_HELD.find((n) => n.file === f && n.site.test(site))
        expect(why, `${f}: ${site.slice(0, 80)} draws a card's boxes with no hold and no reason in NOT_HELD`).toBeTruthy()
        left.delete(why!)
      }
    }
    expect([...left].map((n) => n.file), 'NOT_HELD names a site that is gone').toEqual([])
  })
})
