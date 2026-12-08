/**
 * With the experiment chat_render_window_bound off, the chat keeps the reader's place as it did
 * before the experiment: "Load earlier turns", an older page, the review column and a jump keep
 * the distance from the bottom (`pendingBottomDistance`), a growth step keeps the row under the
 * box's top edge, and no pass takes a place of its own. 2026-12-08 review: the experiment's new
 * place keeping ran with it off too (a hold taken in the pass, put back by message rows), and a
 * reopened page whose kept row was above the first window flashed one frame at the wrong place.
 * One change applies with it off too: a growth step's place taken on a box with nothing to scroll,
 * by a reader off the end, leaves the box at its top (reader-row.ts `stepFromTopOfAll`), since
 * that bug was in today's restore as well (first-open-wheel-before-rows.spec.ts).
 *
 * The node tier draws no chat, so this reads SessionChatHistory.tsx: every use of the new place
 * keeping sits behind the flag, and today's restore is there as it was.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

const SRC = fs.readFileSync(path.resolve(__dirname, '../../web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')
const count = (needle: string) => SRC.split(needle).length - 1
/** The source from `start` up to the first `end` after it. */
function block(start: string, end: string): string {
  const i = SRC.indexOf(start)
  expect(i, `found: ${start}`).toBeGreaterThanOrEqual(0)
  const j = SRC.indexOf(end, i + start.length)
  expect(j, `found after it: ${end}`).toBeGreaterThan(i)
  return SRC.slice(i, j + end.length)
}

describe('the chat with the window experiment off', () => {
  it('holds a place for a change above by its distance from the bottom, and nothing else', () => {
    const hold = block('const holdPlace = (waits = false) => {', '\n  };')
    const off = hold.indexOf('if (!windowBoundOn) { pendingBottomDistance.current = el.scrollHeight - el.scrollTop; return; }')
    expect(off, 'the experiment off writes today\'s distance and returns').toBeGreaterThanOrEqual(0)
    expect(hold.indexOf('placeIn('), 'the place by rows comes after that return').toBeGreaterThan(off)
  })

  it('puts the distance back as it did', () => {
    const restore = block('const dist = pendingBottomDistance.current;', '}, [truncationOffset, messages, jumpForensics]);')
    expect(restore).toContain('el.scrollTop = el.scrollHeight - dist;')
  })

  it('takes no place in the pass, and the place by rows is used only behind the flag', () => {
    // The pass's own place is only for a bounded pass, which the experiment off never has.
    expect(SRC).toContain('const place = bound && box && window.before !== null')
    // Every call of the place by rows: the hold above (after its return) and the bounded pass.
    expect(count('placeIn('), 'a new caller of placeIn must sit behind the flag: add it here with why').toBe(2)
    // The step and the scroll take today's place with the flag off.
    expect(SRC).toContain('...takePlace(el, windowBoundOn)')
    expect(SRC).toContain('placeAfterScroll(el, p, windowBoundOn)')
  })

  it('puts a step back by the row under the top, as it did; the rows\' way only with the flag on', () => {
    const restore = block('const held = stepPlace.current;', '}, [hiddenCount, sessionId, windowGrowth, jumpForensics]);')
    expect(restore).toContain('const taken = windowBoundOn && ')
    const off = restore.indexOf('if (!windowBoundOn) {')
    const on = restore.indexOf('} else if (!putPlaceBack(el, p)) {')
    expect(off).toBeGreaterThanOrEqual(0)
    expect(on).toBeGreaterThan(off)
    expect(restore.slice(off, on)).toContain('if (p.row?.isConnected) el.scrollTop += p.row.getBoundingClientRect().top - el.getBoundingClientRect().top - p.top;')
    expect(restore.slice(off, on)).toContain('else el.scrollTop = el.scrollHeight - p.dist;')
    expect(count('putPlaceBack('), 'putPlaceBack only in the flag-on branch').toBe(1)
    // The one exception, for both: a growth step's own place on a box with nothing to scroll.
    const top = restore.indexOf('if (held?.growth && stepFromTopOfAll(held, el.clientHeight, isAtBottom.current)) {')
    expect(top, 'the top-of-all return comes before either branch').toBeGreaterThanOrEqual(0)
    expect(top).toBeLessThan(off)
    expect(SRC).toContain('step: windowGrowth + 1, growth: true }')
  })

  it('lets go of no place on its own, and computes the live end only with the flag on', () => {
    // The release of an unused hold is set after the experiment-off return of holdPlace.
    const hold = block('const holdPlace = (waits = false) => {', '\n  };')
    expect(hold.indexOf('requestAnimationFrame(')).toBeGreaterThan(hold.indexOf('if (!windowBoundOn) {'))
    expect(SRC).toContain('const tailLive = windowBoundOn && (')
  })
})
