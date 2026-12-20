/**
 * When the Threads sweep brings its card back into view (web/src/components/org/thread-sweep-pull-back.ts).
 * The box it reads and the page's marks are walked in tests/e2e/browser/thread-list-still-on-ack.spec.ts.
 */
import { describe, expect, it } from 'vitest'
import { sweepPullsBack } from '../../web/src/components/org/thread-sweep-pull-back'

describe('the sweep bringing its card back into view', () => {
  it('only when the list moved it with no scroll of his', () => {
    // Never seen on screen yet: the landing's jump still brings it.
    expect(sweepPullsBack(null, { top: 900, marks: 0 })).toBe(true)
    // Cards drawn or resized above it, the box where it stood: brought back.
    expect(sweepPullsBack({ top: 1200, marks: 3 }, { top: 1200, marks: 3 })).toBe(true)
    expect(sweepPullsBack({ top: 1200, marks: 3 }, { top: 1200.6, marks: 3 })).toBe(true)
    // The list's own keeper wrote the scroll (a marked write): still the list's doing, brought back.
    expect(sweepPullsBack({ top: 1200, marks: 3 }, { top: 1260, marks: 4 })).toBe(true)
    // A scroll nobody of the page marked (a script, a click's scroll into view, find in page, a
    // scrollbar drag, the engine clamping a shorter list): his, the card stays where it was left.
    expect(sweepPullsBack({ top: 1200, marks: 3 }, { top: 3270, marks: 3 })).toBe(false)
    expect(sweepPullsBack({ top: 1200, marks: 3 }, { top: 1180, marks: 3 })).toBe(false)
  })
})
