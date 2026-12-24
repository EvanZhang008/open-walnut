/** What was drawn whole stays whole (web/src/components/org/drawn-open.ts; 2026-12-23, the user: "this page must be static"). */
import { describe, expect, it } from 'vitest'
import { cardFolds, firstDrawn } from '../../web/src/components/org/drawn-open'
import { noteReleased } from '../../web/src/components/org/ack-stay-release'

const box = (key: string) => ({ key, ackId: `ack-${key}` })
const quiet = (...keys: string[]) => (b: { key: string }) => keys.includes(b.key)

describe('a card and its messages stay as the page first drew them', () => {
  it('a message read later stays whole; one read before is a line; one that joins read is whole', () => {
    expect([...firstDrawn('th-a', { open: [box('b')], earlier: [box('a')] }, quiet('a'), () => ['a']).lines]).toEqual(['a'])
    const later = firstDrawn('th-a', { open: [], earlier: [box('a'), box('b'), box('mine')] }, quiet('a', 'b', 'mine'), () => ['a', 'b', 'mine'])
    expect([[...later.lines], [...later.past]]).toEqual([['a'], ['a']])
  })
  it('a line with news is drawn whole, and stays so once read', () => {
    firstDrawn('th-b', { open: [], earlier: [box('a')] }, quiet('a'), () => [])
    expect(firstDrawn('th-b', { open: [box('a')], earlier: [] }, quiet(), () => []).lines.size).toBe(0)
    expect(firstDrawn('th-b', { open: [], earlier: [box('a')] }, quiet('a'), () => []).lines.size).toBe(0)
  })
  it('his Clear all folds: of a card, or of one message of it', () => {
    for (const [id, release] of [['th-c', () => noteReleased(['th-c'])], ['th-d', () => noteReleased([], [['th-d', 'ack-a']])]] as const) {
      firstDrawn(id, { open: [box('a')], earlier: [] }, quiet(), () => [])
      release()
      expect([...firstDrawn(id, { open: [], earlier: [box('a')] }, quiet('a'), () => ['a']).lines], id).toEqual(['a'])
    }
  })
  it('his own fold, opened again, draws its messages anew: what he read meanwhile is behind Load earlier', () => {
    cardFolds('th-f', false, false)
    firstDrawn('th-f', { open: [box('a')], earlier: [] }, quiet(), () => [])
    expect(firstDrawn('th-f', { open: [], earlier: [box('a')] }, quiet('a'), () => ['a']).past.size, 'in front of him it stays').toBe(0)
    cardFolds('th-f', true, true)
    cardFolds('th-f', false, true)
    expect([...firstDrawn('th-f', { open: [], earlier: [box('a')] }, quiet('a'), () => ['a']).past]).toEqual(['a'])
  })
  it('a card folds by its word only until it is drawn open; his own fold and Clear all still fold it', () => {
    expect(cardFolds('th-e', true, false)).toBe(true)
    expect(cardFolds('th-e', false, false)).toBe(false)
    expect(cardFolds('th-e', true, false), 'its word turned: it stays open').toBe(false)
    expect(cardFolds('th-e', true, true), 'his own fold').toBe(true)
    expect(cardFolds('th-e', false, true)).toBe(false)
    noteReleased(['th-e'])
    expect(cardFolds('th-e', true, false), 'Clear all').toBe(true)
  })
})
