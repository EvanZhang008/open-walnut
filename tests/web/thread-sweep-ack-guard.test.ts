/**
 * Guard, the class "the sweep counts a card he cannot acknowledge, or names words the server does
 * not read" (experiment threads_sweep). The sweep's count, the page's Acknowledge and the server's
 * read must be ONE rule, so over the generated threads of tests/web/thread-shapes.ts (the ones the
 * results guard walks), on the real model functions:
 *
 *  - every card sweepCount counts offers an Acknowledge by the page's own rule (thread-card-ack.ts
 *    ackOffer), as its node's own card and as the card of a task below (PoppedThreadCard.tsx);
 *  - what is unseen on a card (thread-sweep.ts sweepUnseen) is exactly what its open boxes carry an
 *    Acknowledge for (thread-card-boxes-model.ts `ack`), each with the id and the time the box sends;
 *  - every id olderAcks returns is accepted by the server's ackAnswersOn (thread-answer-ack.ts), and
 *    the batch's read (thread-sweep-batch.ts readOlder) leaves nothing unseen on the card, its state
 *    and its close as they were;
 *  - a card with any unseen words from the moment on is named by olderAcks not at all, and a card
 *    whose unseen words are all from before it is named whole (results written before the moment:
 *    thread-shapes.ts OLD_RESULTS, so the older side is walked, not only the recent one);
 *  - a card waiting on his decision keeps its decision box whatever was read beside it.
 * Walked four times: with his choice reading its decision's box or not (threads_choice_reads_box, the
 * two branches of thread-sweep.ts decisionOwn) and with holding words acknowledged or not
 * (threads_holding_ack), each a configuration people run. Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { cardView, listedForHim, setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } from '../../src/core/org/thread-view'
import { setDoneKindRead, threadGroupWhy, type ThreadGroup } from '../../src/core/org/thread-groups'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../src/core/org/one-matter-switch'
import { ackAnswersOn } from '../../src/core/org/thread-answer-ack'
import { olderAcks, sweepCount, sweepUnseen, type SweepThread } from '../../src/core/org/thread-sweep'
import { readOlder } from '../../src/core/org/thread-sweep-batch'
import type { OrgThread } from '../../src/core/org/threads-model'
import { boxesOfCard, readByCard, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'
import { ackOffer, poppedCardAck } from '../../web/src/components/org/thread-card-ack'
import { threadBadge } from '../../web/src/components/org/thread-badge'
import { serverShows } from '../../web/src/components/org/thread-group-folds'
import { ANSWERS, MOMENT, NOW, OLD_RESULTS, shapes, type T } from './thread-shapes'

const GATES = { replyCard: true, asked: false, held: false, known: false, needs: false, choice: false, letter: false }
/** A moment after every word of the generated threads: each unseen word is older than it. */
const LATER = '2026-12-10T00:00:00.000Z'
/** A moment between the old words (2026-11-30) and the rest (2026-12-09). */
const BETWEEN = '2026-12-05T00:00:00.000Z'
const AT = '2026-12-10T08:00:00.000Z'
const NO_SHARED: ReadonlySet<string> = new Set()

beforeAll(() => { setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true) })
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined); setDoneKindRead(() => ({ counts: false, group: false })) })

const sweepT = (t: T): SweepThread => t as unknown as SweepThread
/** The card as its node's own list draws it: its group, whether the server shows it, its boxes. */
function own(t: T): { group: ThreadGroup; shown: boolean; boxes: CardBoxes; offer: ReturnType<typeof ackOffer> } {
  const listed = listedForHim([t], NOW).length > 0
  const group = threadGroupWhy(t, listed, NOW).group
  const card = cardView(t, NO_SHARED, { reply: true })
  const decides = group === 'needs'
  const boxes = boxesOfCard(t as never, card, NO_SHARED, decides, NOW)
  return { group, shown: serverShows(t as never, listed), boxes, offer: ackOffer(t, card, boxes, { ...GATES, needs: decides }) }
}
const acksOf = (b: CardBoxes): string[] => [...(b.decision?.ack ? [b.decision.ack] : []), ...b.open.flatMap((x) => (x.ack ? [x.ack] : []))].map((a) => `${a.id}@${a.at}`).sort()
const unseenOf = (t: T): string[] => sweepUnseen(sweepT(t), NOW).map((u) => `${u.id}@${u.at}`).sort()

const SWITCHES = [
  { choice: true, holding: true },
  { choice: true, holding: false },
  { choice: false, holding: true },
  { choice: false, holding: false },
]

describe.each(SWITCHES)('the sweep, the card and the server read one rule (generated threads; his choice reads its box: $choice, holding words acknowledged: $holding)', ({ choice, holding }) => {
  beforeAll(() => { setChoiceReadsRead(() => choice); setHoldingAckRead(() => (holding ? MOMENT : undefined)) })
  // The shapes of the results guard, and results written before the moment (the older side).
  const all = shapes({ ...ANSWERS, ...OLD_RESULTS })

  it('every card the sweep counts offers an Acknowledge', () => {
    const loose: string[] = []
    let counted = 0
    const groups = new Set<string>()
    for (const { name, t } of all) {
      const c = own(t)
      const n = sweepCount([{ t: sweepT(t), group: c.group, shown: c.shown }], undefined, NOW)
      if (!n.recent.length) continue
      counted++
      groups.add(c.group)
      if (!c.offer) loose.push(`${name}: counted in ${c.group} with no Acknowledge`)
    }
    expect(counted).toBeGreaterThan(100)
    // Counted in the results group, and beside a decision in Needs you.
    expect([...groups]).toEqual(expect.arrayContaining(['needs', 'read']))
    expect(loose).toEqual([])
  })

  it('what is unseen on a card is exactly what its open boxes carry an Acknowledge for', () => {
    const loose: string[] = []
    let withUnseen = 0
    for (const { name, t } of all) {
      const c = own(t)
      const unseen = unseenOf(t)
      if (unseen.length) withUnseen++
      if (JSON.stringify(unseen) !== JSON.stringify(acksOf(c.boxes))) loose.push(`${name}: unseen ${unseen.join(',') || 'none'}; boxes ${acksOf(c.boxes).join(',') || 'none'}`)
    }
    expect(withUnseen).toBeGreaterThan(100)
    expect(loose).toEqual([])
  })

  it('a card of a task below that the sweep counts offers an Acknowledge, its own result or a box\'s', () => {
    const loose: string[] = []
    let counted = 0
    for (const { name, t } of all) {
      for (const carries of [undefined, 'th-000000a11009']) {
        const shape = { ...t, owner: { task_id: 'task-below', title: 'Pond' }, ...(carries ? { carries } : {}) } as T
        const listed = listedForHim([shape], NOW).length > 0
        const b = threadBadge(shape as never, listed, NOW)
        // The server shows a thread of a task below whenever it lists it (serverShows).
        const n = sweepCount([{ t: sweepT(shape), group: b.group, shown: listed }], undefined, NOW)
        if (!n.recent.length) continue
        counted++
        const card = cardView(shape, NO_SHARED, { reply: true })
        const decides = b.group === 'needs'
        const boxes = boxesOfCard(shape as never, card, NO_SHARED, decides, NOW)
        const popped = { group: b.group, ...(b.stands ? { stands: b.stands } : {}) }
        if (!ackOffer(shape, card, poppedCardAck(shape, b.group, b.stands) ? readByCard(boxes) : boxes, { ...GATES, needs: decides }, { popped })) loose.push(`${name}${carries ? ' carries' : ''}: counted in ${b.group} with no Acknowledge`)
      }
    }
    expect(counted).toBeGreaterThan(50)
    expect(loose).toEqual([])
  })

  it('every id olderAcks names is one the server reads, and the batch leaves nothing unseen, no state moved, nothing closed', () => {
    const loose: string[] = []
    let named = 0
    for (const { name, t } of all) {
      const acks = olderAcks(sweepT(t), LATER, NOW)
      if (!acks.length) {
        if (unseenOf(t).length) loose.push(`${name}: unseen words older than the moment, none named`)
        continue
      }
      named++
      const read = ackAnswersOn(t, acks, AT, NO_SHARED)
      if (!read.ok) { loose.push(`${name}: refused ${read.code}`); continue }
      if (read.skipped.length) loose.push(`${name}: skipped ${read.skipped.map((s) => `${s.id} ${s.code}`).join(', ')}`)
      const after = readOlder(t as unknown as OrgThread, acks, AT, NO_SHARED) as unknown as T
      if (unseenOf(after).length) loose.push(`${name}: still unseen after the batch: ${unseenOf(after).join(',')}`)
      if (after.state !== t.state || after.closed !== t.closed) loose.push(`${name}: state or close moved`)
      if (olderAcks(sweepT(after), LATER, NOW).length) loose.push(`${name}: named again after the batch`)
    }
    expect(named).toBeGreaterThan(100)
    expect(loose).toEqual([])
  })

  it('a card with any unseen words from the moment on is not named at all', () => {
    let older = 0
    let recent = 0
    for (const { name, t } of all) {
      const unseen = sweepUnseen(sweepT(t), NOW)
      if (!unseen.length) continue
      const allOlder = unseen.every((u) => u.seen < BETWEEN)
      const acks = olderAcks(sweepT(t), BETWEEN, NOW)
      if (allOlder) { older++; expect(acks.map((a) => a.id).sort(), name).toEqual(unseen.map((u) => u.id).sort()) }
      else { recent++; expect(acks, name).toEqual([]) }
      // The count splits the same way.
      const c = own(t)
      const n = sweepCount([{ t: sweepT(t), group: c.group, shown: true }], BETWEEN, NOW)
      expect(n.older.length === 1, name).toBe(allOlder)
    }
    expect(recent).toBeGreaterThan(100)
    // The older side is reached: results written before the moment, unread, with nothing newer unseen
    // beside them. (Holding words from before the recorded moment of threads_holding_ack read as read,
    // heldBeforeSwitch, so they are never the older side.)
    expect(older).toBeGreaterThanOrEqual(10)
  })

  it('the older side: a batch at the moment between reads every card named whole and leaves the recent ones as they were', () => {
    let read = 0
    for (const { name, t } of all) {
      const acks = olderAcks(sweepT(t), BETWEEN, NOW)
      const after = acks.length ? readOlder(t as unknown as OrgThread, acks, AT, NO_SHARED) as unknown as T : t
      if (!acks.length) { expect(after, name).toBe(t); continue }
      read++
      expect(unseenOf(after), name).toEqual([])
      expect({ state: after.state, closed: after.closed }, name).toEqual({ state: t.state, closed: t.closed })
      // Counted as older before, counted nowhere as older after.
      const c = own(t)
      expect(sweepCount([{ t: sweepT(t), group: c.group, shown: true }], BETWEEN, NOW).older, name).toEqual([t.id])
      const now = own(after)
      expect(sweepCount([{ t: sweepT(after), group: now.group, shown: true }], BETWEEN, NOW).older, name).toEqual([])
    }
    expect(read).toBeGreaterThanOrEqual(10)
  })

  it('a card waiting on his decision keeps its decision box, whatever the batch read beside it', () => {
    let seen = 0
    for (const { name, t } of all) {
      if (t.state !== 'needs') continue
      const before = own(t)
      if (!before.boxes.decision) continue
      const acks = olderAcks(sweepT(t), LATER, NOW)
      if (!acks.length) continue
      seen++
      const after = readOlder(t as unknown as OrgThread, acks, AT, NO_SHARED) as unknown as T
      const now = own(after)
      expect(after.state, name).toBe('needs')
      expect(now.boxes.decision, name).not.toBeNull()
      expect(now.boxes.decision!.text, name).toBe(before.boxes.decision.text)
    }
    expect(seen).toBeGreaterThan(5)
  })
})
