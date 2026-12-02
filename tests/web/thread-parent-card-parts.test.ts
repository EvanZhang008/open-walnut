/**
 * The parent card's pure parts (experiment threads_layers; 2026-12-02 review of the built UI):
 *  - a row's dot is by its kind, the same in every layout: a row waiting on him is the Needs you red
 *    even in a list that is not Needs you (it was grey in the flat layout), and a row in progress
 *    has its own card's dot (threadBadge), never the list's;
 *  - the card says its counts once, in one line: every branch by where it stands and the new ones,
 *    with the part waiting on him marked (the badge beside it said them a second time);
 *  - the dragged title stays inside the window and off the card it would go under.
 */
import { describe, expect, it } from 'vitest'
import type { OrgThread } from '../../web/src/api/org-threads'
import { GROUP_DOT, threadBadge } from '../../web/src/components/org/thread-badge'
import { branchDot } from '../../web/src/components/org/ThreadBranchRow'
import { parentRollUp } from '../../web/src/components/org/ThreadParentCard'
import { chipAt } from '../../web/src/components/org/ThreadLayerDrag'
import { NOW, threadShapes } from '../core/org/thread-shapes'

const shapes = threadShapes().filter((x) => x.listed && !x.t.closed) as Array<{ t: OrgThread; name: string }>

describe('a row dot is by its kind, never by its list', () => {
  it('waiting on him is red in every list; with a result is the To review grey; moved on is grey', () => {
    for (const { t, name } of shapes) {
      expect(branchDot({ kind: 'needs', thread: t }, NOW), name).toBe(GROUP_DOT.needs)
      expect(branchDot({ kind: 'result', thread: t }, NOW), name).toBe(GROUP_DOT.read)
      expect(branchDot({ kind: 'moved', thread: t }, NOW), name).not.toBe(GROUP_DOT.needs)
    }
  })
  it('in progress has its own card dot, so a working branch is green wherever its row is', () => {
    for (const { t, name } of shapes) expect(branchDot({ kind: 'progress', thread: t }, NOW), name).toBe(threadBadge(t, true, NOW).dot)
    expect(shapes.some(({ t }) => branchDot({ kind: 'progress', thread: t }, NOW) === GROUP_DOT.working)).toBe(true)
  })
})

describe('the parent card says its counts once', () => {
  const counts = { needs: 1, results: 3, progress: 15, moved: 1, rows: 20 }
  it('one line: the total, each standing, the new ones; the part waiting on him marked', () => {
    const parts = parentRollUp(counts, 1)
    expect(parts.map((p) => p.words)).toEqual(['20 branches:', '1 waiting on you', '3 with results', '15 in progress', '1 in other lists', '1 new'])
    expect(parts.filter((p) => p.kind === 'needs').map((p) => p.words)).toEqual(['1 waiting on you'])
    expect(parts.find((p) => p.words === '1 new')?.kind).toBe('fresh')
  })
  it('leaves out what is zero, and nothing is new with no arrival', () => {
    expect(parentRollUp({ needs: 0, results: 1, progress: 1, moved: 0, rows: 2 }).map((p) => p.words)).toEqual(['2 branches:', '1 with a result', '1 in progress'])
  })
})

describe('the dragged title stays in the window and off its target', () => {
  const view = { w: 1440, h: 900 }
  const chip = { w: 280, h: 28 }
  const inside = (at: { x: number; y: number }) => at.x >= 0 && at.y >= 0 && at.x + chip.w <= view.w && at.y + chip.h <= view.h
  it('on pickup at the right edge it slides left into the window', () => {
    const at = chipAt({ x: 1430, y: 400 }, chip, view)
    expect(inside(at)).toBe(true)
  })
  it('over a card it sits just above that card, else just below it', () => {
    const over = { top: 300, bottom: 420 }
    const above = chipAt({ x: 600, y: 340 }, chip, view, over)
    expect(above.y + chip.h).toBeLessThanOrEqual(over.top)
    const below = chipAt({ x: 600, y: 30 }, chip, view, { top: 10, bottom: 120 })
    expect(below.y).toBeGreaterThanOrEqual(120)
  })
  it('a card taller than the window: above the pointer, still inside', () => {
    const at = chipAt({ x: 600, y: 500 }, chip, view, { top: -200, bottom: 1400 })
    expect(at.y + chip.h).toBeLessThanOrEqual(500)
    expect(inside(at)).toBe(true)
  })
})
