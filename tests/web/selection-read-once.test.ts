/**
 * A render asks the page's selection only what costs nothing until there is one
 * (2026-12-10). Every chat freezes its streaming text while the person selects in it,
 * so each render read the selection; Chromium lays the whole page out before it answers
 * `rangeCount` or `isCollapsed` when the DOM changed since the last layout, as it has in
 * every render after a commit: 3 to 5 ms on a heavy page, on every stream frame of every
 * open chat, about 1.4 s of every busy two minutes of the Org page on the user's Mac.
 * `type` answers from the selection as set. This counts what the guard reads.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { selectionIntersects } from '../../web/src/utils/selection-guard'

let reads: string[]
let ranges: Array<{ intersectsNode: (n: unknown) => boolean; collapsed: boolean }>

beforeEach(() => {
  reads = []
  ranges = []
  const selection = {
    get type() { return ranges.length === 0 ? 'None' : ranges.every((r) => r.collapsed) ? 'Caret' : 'Range' },
    get rangeCount() { reads.push('rangeCount'); return ranges.length },
    get isCollapsed() { reads.push('isCollapsed'); return ranges.every((r) => r.collapsed) },
    getRangeAt: (i: number) => { reads.push('getRangeAt'); return ranges[i] },
  }
  vi.stubGlobal('window', { getSelection: () => selection })
})
afterEach(() => { vi.unstubAllGlobals() })

const node = {} as Node

describe('the selection guard', () => {
  it('reads nothing that lays the page out while there is no selection or only a caret', () => {
    expect(selectionIntersects(node)).toBe(false)
    ranges = [{ intersectsNode: () => true, collapsed: true }]
    expect(selectionIntersects(node)).toBe(false)
    expect(reads).toEqual([])
  })

  it('reads the ranges of a real selection, and finds whether it is inside', () => {
    ranges = [{ intersectsNode: () => true, collapsed: false }]
    expect(selectionIntersects(node)).toBe(true)
    ranges = [{ intersectsNode: () => false, collapsed: false }]
    expect(selectionIntersects(node)).toBe(false)
    // A text box's selection is a Range whose document selection is collapsed: still read.
    expect(reads).toContain('isCollapsed')
  })
})
