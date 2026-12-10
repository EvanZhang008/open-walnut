/**
 * Finished closes fold by what stands, not by the read that brought them (web/src/components/org/thread-moves.ts
 * foldStanding; 2026-12-10, QA on the deployed build: closes 2 s apart, or back to back, each left its own
 * "Moved to Done" line and never folded). More than three such lines standing in one group, from one group to
 * one other, draw as one "N moved to Done" line; a sweep of fifty over a minute ends as one line. Invented
 * garden data.
 */
import { describe, expect, it } from 'vitest'
import type { ThreadGroup } from '../../src/core/org/thread-groups.js'
import { cardsOf, foldStanding, placesOf, shownGroups, stepMoves, type MoveBase, type PlacedCard, type ThreadMove } from '../../web/src/components/org/thread-moves'

const empty = (): Record<ThreadGroup, PlacedCard[]> => ({ needs: [], read: [], working: [], waiting: [], known: [], finished: [], done: [], archived: [] })
const open = (i: number): PlacedCard => ({ id: `th-${i}`, title: `Bed ${i}` })
const closedOf = (i: number, why = true): PlacedCard => ({ ...open(i), closed: { how: 'acked', by: 'task:lead', at: '2026-12-10T09:00:00.000Z', ...(why ? { why: `Bed ${i} is mulched.` } : {}) } })
const shown = shownGroups(new Set<ThreadGroup>())

/** The reads of `n` cards in For your information, its node closing one per read (`why`: as finished). */
function closeOneByOne(n: number, why = true): ThreadMove[][] {
  const out: ThreadMove[][] = []
  let lines: ThreadMove[] = []
  let was: MoveBase | null = null
  for (let k = 0; k <= n; k++) {
    const g = empty()
    for (let i = 0; i < n; i++) (i < k ? g[why ? 'finished' : 'done'] : g.read).push(i < k ? closedOf(i, why) : open(i))
    const now: MoveBase = { places: placesOf(g), shown, epoch: 0 }
    lines = stepMoves(was, now, lines)
    was = now
    out.push(lines)
  }
  return out
}

describe('finished closes fold by what stands', () => {
  it('closes one read apart: a line each up to three, then one fold that takes in each further close', () => {
    const reads = closeOneByOne(5)
    expect(reads.map((ls) => ls.length)).toEqual([0, 1, 2, 3, 1, 1])
    expect(reads[3]!.every((m) => !m.ids)).toBe(true)
    expect(reads[4]![0]!.ids).toHaveLength(4)
    const last = reads[5]![0]!
    expect(cardsOf(last).slice().sort()).toEqual(['th-0', 'th-1', 'th-2', 'th-3', 'th-4'])
    expect(last).toMatchObject({ from: 'read', to: 'finished', index: 0 })
    // The fold keeps its id as it grows: one line on screen, never a new one per close.
    expect(last.id).toBe(reads[4]![0]!.id)
  })

  it('a sweep of fifty closes over many reads ends as one line', () => {
    const reads = closeOneByOne(50)
    expect(reads.at(-1)).toHaveLength(1)
    expect(reads.at(-1)![0]!.ids).toHaveLength(50)
  })

  it('moves that are not the node\'s finished closes keep a line each', () => {
    expect(closeOneByOne(6, false).at(-1)).toHaveLength(6)
  })

  it('three standing lines, and lines of another pair of groups, stay apart', () => {
    const g = empty(); g.finished = [0, 1, 2].map((i) => closedOf(i)); g.done = [closedOf(9)]
    const places = placesOf(g)
    const lines: ThreadMove[] = [...[0, 1, 2].map((i) => ({ id: `th-${i}`, title: `Bed ${i}`, from: 'read' as const, to: 'finished' as const, index: i })), { id: 'th-9', title: 'Bed 9', from: 'needs' as const, to: 'done' as const, index: 0 }]
    const out = foldStanding(lines, places)
    expect(out.every((m) => !m.ids)).toBe(true)
    // The three of one batch say its count, so each close starts their clocks again; the other line stands alone.
    expect(out.map((m) => m.batch)).toEqual([3, 3, 3, undefined])
    expect(out[3]).toBe(lines[3])
  })

  it('lines of closes one read apart say their batch as it grows, so each new close starts every line\'s clock again', () => {
    const reads = closeOneByOne(3)
    expect(reads.map((ls) => ls.map((m) => m.batch ?? cardsOf(m).length))).toEqual([[], [1], [2, 2], [3, 3, 3]])
  })
})
