/**
 * A question's line is drawn once and kept while its passage's marks are derived again
 * (web/src/hooks/useThreadMarks.ts leaveLayer). The derive effect runs again on every change of
 * the marks (a thread record, the answering keys, a refetch); its cleanup used to empty the live
 * layer, and the run after it drew every bar anew, several times a second while a question
 * waited. A read of the waiting line's style in between found a detached element and read ""
 * (2026-12-18, session-ask-mark-states.spec.ts), and the reuse paintLiveBars is built for
 * (a bar that only moved keeps its place in the sweep) never happened.
 */
import { describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
// linkedom is in the repo root's node_modules (a transitive dependency), as dom-setup.ts reads it.
import { parseHTML } from '../../node_modules/linkedom/esm/index.js'
import { leaveLayer } from '../../web/src/hooks/useThreadMarks'
import { paintLiveBars, WAIT_LINE_CLASS } from '../../web/src/utils/thread-live-lines'

const ROOT = path.resolve(import.meta.dirname, '..', '..')

function layers() {
  const { document } = parseHTML('<!DOCTYPE html><html><body><div id="a"></div><div id="b"></div></body></html>')
  return { a: document.getElementById('a') as unknown as HTMLElement, b: document.getElementById('b') as unknown as HTMLElement }
}

/** The bodies of the cleanups (`return () => { ... }`) in `src`. */
function cleanups(src: string): string[] {
  const out: string[] = []
  for (let at = src.indexOf('return () => {'); at >= 0; at = src.indexOf('return () => {', at + 1)) {
    let depth = 0
    let i = src.indexOf('{', at)
    const start = i
    for (; i < src.length; i++) {
      if (src[i] === '{') depth++
      else if (src[i] === '}' && --depth === 0) break
    }
    out.push(src.slice(start, i + 1))
  }
  return out
}

describe('a live line is kept while its marks are derived again', () => {
  it('drawing again into the same layer keeps the bar element', () => {
    const { a } = layers()
    const painted = { current: null as HTMLElement | null }
    leaveLayer(painted, a)
    paintLiveBars(a, [{ top: 10, left: 0, width: 100, kind: 'wait' }])
    const bar = a.firstElementChild
    expect(bar?.className).toBe(WAIT_LINE_CLASS)
    leaveLayer(painted, a)
    paintLiveBars(a, [{ top: 12, left: 0, width: 90, kind: 'wait' }])
    expect(a.firstElementChild, 'the same element, moved').toBe(bar)
    expect(a.children.length).toBe(1)
  })

  it('a layer it leaves (another layer, none, the unmount) is emptied', () => {
    const { a, b } = layers()
    const painted = { current: null as HTMLElement | null }
    leaveLayer(painted, a)
    paintLiveBars(a, [{ top: 10, left: 0, width: 100 }])
    leaveLayer(painted, b)
    expect(a.children.length).toBe(0)
    paintLiveBars(b, [{ top: 10, left: 0, width: 100 }])
    leaveLayer(painted, null)
    expect(b.children.length).toBe(0)
  })

  it('no cleanup of useThreadMarks empties the live layer itself', () => {
    const src = fs.readFileSync(path.join(ROOT, 'web/src/hooks/useThreadMarks.ts'), 'utf8')
    const found = cleanups(src).filter((c) => c.includes('paintLiveBars('))
    expect(found, 'leave the bars for the next derive to draw over (leaveLayer empties a layer the hook leaves)').toEqual([])
    expect(cleanups('useEffect(() => { return () => { if (layer) paintLiveBars(layer, []); }; })')).toHaveLength(1)
  })
})
