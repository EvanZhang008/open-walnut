/**
 * A jump's mark is never cleared from a render's older value (2026-12-02: main's browser tests went
 * red for nine hours; a second jump in one Threads view within FOCUS_MARK_MS of the first left no
 * card marked). useFocusedThread sets the mark in one effect and drops an outdated one in another;
 * both can run in one commit, so the drop must read the state as it is when its update runs (the
 * updater form), never the `focused` of the render that scheduled it.
 *
 * The behaviour is walked in a browser by tests/e2e/browser/hidden-card-lines.spec.ts (the filed
 * line right after an id opened the same thread; one id after another) and
 * tests/e2e/browser/thread-groups-folds.spec.ts (Show twice in a row). This guard reads the source,
 * so the mistake fails in the quick tier too.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const ROOT = path.resolve(import.meta.dirname, '../..')
const FILE = 'web/src/components/org/thread-focus.ts'
const text = fs.readFileSync(path.join(ROOT, FILE), 'utf8')

/** Every call that writes the mark, with the statement it sits in. */
function writes(): string[] {
  return text.split('\n').filter((l) => /\bsetFocused\(/.test(l) && !/^\s*(\/\/|\*)/.test(l)).map((l) => l.trim())
}

describe('a jump\'s mark in thread-focus.ts', () => {
  it('the writes are found', () => {
    // The mark set for an ask and the drop for a later jump. Its time up ends the mark alone
    // (setUnmarked, below), not the ask: the card's hold at the top outlives the mark while the
    // list still draws (2026-12-11 review: the 2.4 s mark cut the hold short).
    expect(writes().length).toBeGreaterThanOrEqual(2)
  })

  it('the mark\'s time ends that ask\'s mark only, by its own number', () => {
    expect(text).toMatch(/setTimeout\(\(\) => setUnmarked\(focused\.seq\), FOCUS_MARK_MS\)/)
    expect(text).toMatch(/return focused && focused\.seq !== unmarked \? focused\.id : null;/)
  })

  it('is cleared only by its own timer or by an updater that reads the state then', () => {
    const clears = writes().filter((l) => /setFocused\(\s*null\s*\)/.test(l))
    // A bare clear is the timer's: it belongs to one mark (its effect is cleaned up with it).
    for (const l of clears) expect(l, `${FILE}: a clear outside the mark's own timer decides from a render's value`).toMatch(/setTimeout\(\(\) => setFocused\(null\)/)
    // The drop for a later destination compares inside the updater.
    const drops = writes().filter((l) => /dest\b/.test(l) && !/setFocused\(\{/.test(l))
    expect(drops.length, `${FILE}: the drop for a later jump`).toBeGreaterThan(0)
    for (const l of drops) expect(l).toMatch(/setFocused\(\(\w+\) =>/)
  })

  it('no effect decides a clear from the render\'s own mark', () => {
    expect(text).not.toMatch(/if\s*\(\s*focused\b[^\n]*\)\s*setFocused\(/)
  })
})
