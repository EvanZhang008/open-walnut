/**
 * A click guard that ignores clicks on a row that just moved judges the move by where layout put
 * the row, never by its painted box.
 *
 * useShiftClickGuard (web/src/components/common/useShiftClickGuard.ts) marks a row that slid under a
 * still pointer `data-settling` and drops pointer clicks on it for a moment. It read each row with
 * getBoundingClientRect, which a transform moves: a clickable toast lifts 1px on hover
 * (`.notification-toast--clickable:hover`), the lift rounded to a whole pixel on both edges, and the
 * toast read as moved, so the next click on it (Details after Copy) was dropped; with the page clock
 * paused in notice-full-text.spec.ts it never came back (2026-12-09). Layout offsets (rowEdges) are
 * where the row is placed; a hover lift, a press or an entrance is only drawn.
 *
 * Every source that marks rows `data-settling` is a guard of this kind, so each one measures with
 * rowEdges and never with a painted box.
 */
import { describe, expect, it } from 'vitest'
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'

const WEB = path.resolve(__dirname, '..', '..', 'web', 'src')
const MARKS = /setAttribute\(\s*['"]data-settling['"]/
const PAINTED = /getBoundingClientRect|getClientRects|checkVisibility/

function sources(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const file = path.join(dir, name)
    if (statSync(file).isDirectory()) return sources(file)
    return /\.(ts|tsx)$/.test(name) ? [file] : []
  })
}

/** Why `src`, a guard that marks rows settling, would judge a move by the painted box (empty when it does not). */
export function paintedMoveReads(src: string): string[] {
  if (!MARKS.test(src)) return []
  return src.split('\n').flatMap((l, i) => (PAINTED.test(l) && !/^\s*(\/\/|\*)/.test(l) ? [`line ${i + 1}: ${l.trim()}`] : []))
}

describe('a click guard judges a row move by layout, not by its painted box', () => {
  it('finds a guard that reads the painted box, and passes one that reads offsets', () => {
    const marks = "row.setAttribute('data-settling', '');"
    expect(paintedMoveReads([marks, 'const box = row.getBoundingClientRect();'].join('\n'))).toHaveLength(1)
    expect(paintedMoveReads([marks, 'const [top, bottom] = rowEdges(row);'].join('\n'))).toEqual([])
    expect(paintedMoveReads('const box = row.getBoundingClientRect();')).toEqual([])
  })

  it('every guard that marks rows settling measures them with rowEdges', () => {
    const guards = sources(WEB).filter((f) => MARKS.test(readFileSync(f, 'utf8')))
    expect(guards.length).toBeGreaterThan(0)
    const found = guards.flatMap((f) => {
      const src = readFileSync(f, 'utf8')
      const why = paintedMoveReads(src)
      if (!/rowEdges\(/.test(src)) why.push('does not measure rows with rowEdges')
      return why.map((w) => `${path.relative(WEB, f)}: ${w}`)
    })
    expect(found, 'read a row\'s place with rowEdges (useShiftClickGuard.ts): a transform must never read as a move').toEqual([])
  })
})
