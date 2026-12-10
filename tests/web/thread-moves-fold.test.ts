/**
 * Many finished closes in one read fold to one line (web/src/components/org/thread-moves.ts foldMoves;
 * threads_node_closes_finished, 2026-12-10 review: twenty closes in one read drew twenty "Moved to Done"
 * lines in For your information, all gone a few seconds later). More than three cards its node closed
 * as finished, from one group to one other, are one "N moved to Done" line; three or fewer keep theirs.
 */
import { describe, expect, it } from 'vitest'
import type { ThreadGroup } from '../../src/core/org/thread-groups.js'
import { cardsOf, foldMoves, MOVES_FOLD_OVER, placesOf, shownGroups, stepMoves, type PlacedCard } from '../../web/src/components/org/thread-moves'

const empty = (): Record<ThreadGroup, PlacedCard[]> => ({ needs: [], read: [], working: [], waiting: [], known: [], finished: [], done: [], archived: [] })
const card = (i: number, finished = true): PlacedCard => ({ id: `th-${i}`, title: `Bed ${i}`, ...(finished ? { closed: { how: 'acked', by: 'task:lead', at: '2026-12-10T09:00:00.000Z', why: `Bed ${i} is mulched.` } } : {}) })

/** The lines on show after `n` cards left For your information for Done in one read. */
function linesAfter(n: number, finished = true) {
  const before = empty()
  before.read = Array.from({ length: n }, (_, i) => ({ ...card(i), closed: undefined }))
  const after = empty()
  after.finished = Array.from({ length: n }, (_, i) => card(i, finished))
  const shown = shownGroups(new Set<ThreadGroup>())
  return stepMoves({ places: placesOf(before), shown, epoch: 0 }, { places: placesOf(after), shown, epoch: 0 }, [])
}

describe('many finished closes at once draw one line', () => {
  it('folds above three, and keeps a line each for one or three', () => {
    expect(MOVES_FOLD_OVER).toBe(3)
    for (const n of [1, 3]) {
      const lines = linesAfter(n)
      expect(lines, String(n)).toHaveLength(n)
      expect(lines.every((m) => !m.ids && m.to === 'finished'), String(n)).toBe(true)
    }
    for (const n of [4, 20]) {
      const lines = linesAfter(n)
      expect(lines, String(n)).toHaveLength(1)
      expect(lines[0]!.ids, String(n)).toHaveLength(n)
      expect(lines[0]).toMatchObject({ from: 'read', to: 'finished', index: 0 })
      expect(cardsOf(lines[0]!)[0]).toBe('th-0')
    }
  })

  it('folds Walnut\'s closes of a completed task\'s threads the same way (threads_complete_task_closes)', () => {
    const before = empty(); before.read = Array.from({ length: 5 }, (_, i) => ({ ...card(i), closed: undefined }))
    const after = empty(); after.finished = Array.from({ length: 5 }, (_, i) => ({ ...card(i), closed: { how: 'acked', by: 'agent', at: '2026-12-10T09:00:00.000Z', settled: 'complete', why: 'Its task was completed 2026-12-07.' } as PlacedCard['closed'] }))
    const shown = shownGroups(new Set<ThreadGroup>())
    const lines = stepMoves({ places: placesOf(before), shown, epoch: 0 }, { places: placesOf(after), shown, epoch: 0 }, [])
    expect(lines).toHaveLength(1)
    expect(lines[0]!.ids).toHaveLength(5)
  })

  it('folds only the node\'s finished closes: other moves keep a line each, as before', () => {
    expect(linesAfter(20, false)).toHaveLength(20)
  })

  it('a folded line stays while its cards stay away, and goes when they are all back', () => {
    const shown = shownGroups(new Set<ThreadGroup>())
    const before = empty(); before.read = Array.from({ length: 5 }, (_, i) => ({ ...card(i), closed: undefined }))
    const after = empty(); after.finished = Array.from({ length: 5 }, (_, i) => card(i))
    const a = { places: placesOf(before), shown, epoch: 0 }
    const b = { places: placesOf(after), shown, epoch: 0 }
    const lines = stepMoves(a, b, [])
    expect(stepMoves(b, { ...b }, lines)).toEqual(lines)
    expect(stepMoves(b, { places: placesOf(before), shown, epoch: 0 }, lines).filter((m) => m.ids)).toEqual([])
  })

  it('foldMoves keeps a move of another pair of groups apart', () => {
    const after = empty(); after.finished = Array.from({ length: 4 }, (_, i) => card(i)); after.done = [card(9)]
    const places = placesOf(after)
    const found = [...after.finished.map((c, index) => ({ id: c.id, title: c.title, from: 'read' as const, to: 'finished' as const, index })), { id: 'th-9', title: 'Bed 9', from: 'needs' as const, to: 'done' as const, index: 0 }]
    const lines = foldMoves(found, places)
    expect(lines.map((m) => cardsOf(m).length).sort()).toEqual([1, 4])
  })
})
