/**
 * Guard: the replies Compact may combine ARE the page's open boxes that carry an Acknowledge
 * (experiment threads_compact, src/core/org/thread-compact.ts compactParts). The server names a part
 * by what the page's Acknowledge sends for that box; if the two rules ever drifted apart, a combined
 * reply's "Acknowledge n replies" would read a reply the card never drew, or leave one unread for good.
 *
 * Over the generated threads of the results group's guard (thread-shapes.ts, shared, never
 * copied): for every card, the parts are exactly the open boxes with an Acknowledge, as the page's
 * model builds them (web/src/components/org/thread-card-boxes-model.ts), in the same order, each
 * named `{ id, at }` as that box's Acknowledge; the decision box is never one of them; a closed card
 * has none. And both sides build the boxes from ONE file: the web model re-exports the core one.
 * Invented garden data.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { cardView, setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } from '../../src/core/org/thread-view'
import { setReplyIsCard } from '../../src/core/org/reply-is-card-switch'
import { setReplyTag } from '../../src/core/org/reply-card-switch'
import { setOneMatter } from '../../src/core/org/one-matter-switch'
import { boxesOfCard, type CardBoxes } from '../../web/src/components/org/thread-card-boxes-model'
import { boxesAckAll } from '../../web/src/components/org/thread-card-ack'
import * as coreBoxes from '../../src/core/org/thread-card-boxes'
import * as webBoxes from '../../web/src/components/org/thread-card-boxes-model'
import { COMPACT_HOLD_MIN, compactDrawn, compactHolds, compactParts, liveParts, type CompactThread } from '../../src/core/org/thread-compact'
import { MOMENT, NOW, shapes, type T } from './thread-shapes'

const ROOT = path.resolve(__dirname, '../..')

beforeAll(() => { setReplyIsCard(true); setReplyTag(true); setOneMatter(true); setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => MOMENT) })
afterAll(() => { setReplyIsCard(false); setReplyTag(false); setOneMatter(false); setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })

/** The card's boxes as the page builds them: a card that waits on his decision has its decision box. */
const pageBoxes = (t: T): CardBoxes => boxesOfCard(t as never, cardView(t, new Set(), { reply: true }), new Set(), t.state === 'needs', NOW)
const acksOf = (b: CardBoxes) => b.open.flatMap((x) => (x.ack ? [{ id: x.ack.id, at: x.ack.at }] : []))
const parts = (t: T) => compactParts(t as unknown as CompactThread, new Set(), NOW)

describe('the parts of a compact are the page\'s open boxes with an Acknowledge', () => {
  const all = shapes()

  it('over every generated card: exactly those boxes, in their order, each named as its Acknowledge', () => {
    const loose: string[] = []
    let withParts = 0
    let several = 0
    for (const { name, t } of all) {
      const want = acksOf(pageBoxes(t))
      const got = parts(t).map(({ id, at }) => ({ id, at }))
      if (JSON.stringify(got) !== JSON.stringify(want)) loose.push(`${name}: parts ${JSON.stringify(got)}, boxes ${JSON.stringify(want)}`)
      if (got.length) withParts++
      if (got.length >= 2) several++
    }
    expect(loose).toEqual([])
    // The set holds cards worth the check: many with a part, and many with two or more to combine.
    expect(withParts).toBeGreaterThan(200)
    expect(several).toBeGreaterThan(50)
  })

  it('each part carries the words and the kind of its box', () => {
    for (const { name, t } of all) {
      const boxes = pageBoxes(t).open.filter((b) => !!b.ack)
      const got = parts(t)
      expect(got.map((p) => p.kind), name).toEqual(boxes.map((b) => b.kind))
      expect(got.map((p) => p.text), name).toEqual(boxes.map((b) => (b.text ?? '').trim()))
      for (const p of got) expect(p.text, `${name}: a part with no words`).not.toBe('')
    }
  })

  it('the decision box is never a part, and a card waiting on his decision still gives its other unread replies', () => {
    let decisions = 0
    let beside = 0
    for (const { name, t } of all) {
      if (t.state !== 'needs') continue
      const b = pageBoxes(t)
      if (!b.decision) continue
      decisions++
      // The decision box carries no Acknowledge, and nothing it draws is among the parts.
      expect(b.decision.ack, name).toBeNull()
      const got = parts(t)
      if (b.decision.text) expect(got.some((p) => p.text === b.decision!.text && p.id === b.decision!.ackId), name).toBe(false)
      if (got.length) beside++
    }
    expect(decisions).toBeGreaterThan(50)
    expect(beside).toBeGreaterThan(10)
  })

  it('a closed card has no part, whatever it holds', () => {
    for (const { name, t } of all) {
      const closed = { ...t, closed: { how: 'acked', at: '2026-12-09T11:30:00.000Z', by: 'human' } } as unknown as T
      expect(parts(closed), name).toEqual([])
    }
  })

  it('what "Acknowledge n replies" sends for a card is the parts of its compact: one press reads exactly them', () => {
    let checked = 0
    for (const { name, t } of all) {
      if (t.state === 'needs') continue
      const all2 = boxesAckAll(t, pageBoxes(t))
      const got = parts(t).map(({ id, at }) => ({ id, at }))
      if (!all2) { expect(got.length, name).toBeLessThan(2); continue }
      checked++
      expect(all2.patch.ack_answers, name).toEqual(got)
      // A record of those parts holds, and is drawn with the switch on only.
      const withRecord = { ...t, compact: { text: 'Combined.', parts: got, at: '2026-12-09T11:40:00.000Z', by: 'agent' } } as unknown as CompactThread
      expect(liveParts(withRecord, new Set(), NOW), name).toEqual(got)
      expect(compactHolds(withRecord, new Set(), NOW), name).toBe(got.length >= COMPACT_HOLD_MIN)
      expect(compactDrawn(withRecord, new Set(), NOW, false), name).toBeNull()
      expect(compactDrawn(withRecord, new Set(), NOW, true)?.parts, name).toEqual(got)
    }
    expect(checked).toBeGreaterThan(50)
  })
})

describe('one rule for the boxes, read by the page and the server', () => {
  it('the web model re-exports the core builder: the same functions, not a copy', () => {
    expect(webBoxes.boxesOfCard).toBe(coreBoxes.boxesOfCard)
    expect(webBoxes.cardBoxesOf).toBe(coreBoxes.cardBoxesOf)
    expect(webBoxes.boxesWithDecision).toBe(coreBoxes.boxesWithDecision)
    const web = fs.readFileSync(path.join(ROOT, 'web/src/components/org/thread-card-boxes-model.ts'), 'utf8')
    expect(web).toMatch(/export \* from '\.\.\/\.\.\/\.\.\/\.\.\/src\/core\/org\/thread-card-boxes'/)
    // The builder is defined once: the web file declares none of its own.
    expect(web).not.toMatch(/export function (?:cardBoxesOf|boxesOfCard|historyOf|boxesWithDecision)\b/)
  })

  it('the rules read the boxes through that builder, never a second derivation of what is unread', () => {
    const src = fs.readFileSync(path.join(ROOT, 'src/core/org/thread-compact.ts'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '')
    expect(src).toMatch(/boxesOfCard\(t, /)
    // One rule says which open boxes are parts (partsOfBoxes), for the boxes the server works out and the ones the page hands in.
    expect(src).toMatch(/boxes \? partsOfBoxes\(t, boxes\.open\) : \[\]/)
    expect(src).toMatch(/open\.flatMap\(\(b\) => \(b\.ack && !b\.live && !b\.part && b\.kind !== 'decision' \?/)
    expect(src.match(/\.flatMap\(\(b\) =>/g)).toHaveLength(1)
    // No read mark and no answer is read here directly: only the boxes say what is unread.
    expect(src).not.toMatch(/\breadAt\b|\bunreadReplyOf\(|\bexchangesOf\(/)
  })
})
