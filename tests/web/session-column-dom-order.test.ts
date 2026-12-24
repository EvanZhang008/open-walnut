/**
 * A column of Home's strip is never taken out of the document while it stays open
 * (web/src/pages/sessionColumns.ts columnDomOrder; MainPage lists the columns in that order and
 * places each by its flex `order`).
 *
 * 2026-12-24: two chats side by side changed sides on a click in the task list, and the Threads
 * list in the column that moved went from its middle to its top; the chat's own transcript does
 * the same. Nothing was unmounted: React moves a keyed child that falls behind an earlier one by
 * taking its element out of the document and putting it back, and a scroll box that left the
 * document starts at its top again, so no place memory runs. The class is every change of the
 * strip's order (a click on an open task, a pin, the address on Back and Forward, a restore), so
 * the guard is on the order React is given: for any sequence of strip changes, React has no column
 * to move. The walk in a browser is tests/e2e/browser/thread-place-kept-swap.spec.ts.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import * as columns from '../../web/src/pages/sessionColumns'
import type { SessionSlot } from '../../web/src/pages/sessionColumns'

const { columnDomOrder, columnKey } = columns

/**
 * The children React takes out and puts back when a keyed list goes from `before` to `after`
 * (react-reconciler placeChild: a child that stays is moved when its old index is lower than the
 * highest old index placed before it).
 */
function movedByReact(before: readonly string[], after: readonly string[]): string[] {
  const moved: string[] = []
  let lastPlaced = 0
  for (const key of after) {
    const old = before.indexOf(key)
    if (old === -1) continue
    if (old < lastPlaced) moved.push(key)
    else lastPlaced = old
  }
  return moved
}

describe('movedByReact (the model of React\'s keyed move the guard stands on)', () => {
  it('two columns changing sides: the one that goes right is taken out', () => {
    expect(movedByReact(['list', 'chat'], ['chat', 'list'])).toEqual(['list'])
    expect(movedByReact(['a', 'b', 'c'], ['a', 'b', 'c'])).toEqual([])
    expect(movedByReact(['a', 'b'], ['new', 'a', 'b'])).toEqual([])
  })
})

describe('columnDomOrder', () => {
  it('a change of sides changes nothing in the document', () => {
    const before = columnDomOrder([], ['list', 'chat'])
    expect(before).toEqual(['list', 'chat'])
    expect(columnDomOrder(before, ['chat', 'list'])).toBe(before)
    expect(columnDomOrder(before, ['list', 'chat'])).toBe(before)
  })

  it('a column that opens goes in beside its neighbour on screen', () => {
    expect(columnDomOrder(['a', 'b'], ['new', 'a', 'b'])).toEqual(['new', 'a', 'b'])
    expect(columnDomOrder(['a', 'b'], ['a', 'new', 'b'])).toEqual(['a', 'new', 'b'])
    expect(columnDomOrder(['a', 'b'], ['a', 'b', 'new'])).toEqual(['a', 'b', 'new'])
    // After a change of sides ('b' stands left of 'a' on screen): still beside its neighbour.
    expect(columnDomOrder(['a', 'b'], ['b', 'new', 'a'])).toEqual(['a', 'b', 'new'])
    expect(columnDomOrder(['a', 'b'], ['new', 'b', 'a'])).toEqual(['a', 'new', 'b'])
    expect(columnDomOrder(['a'], ['x', 'y', 'a'])).toEqual(['x', 'y', 'a'])
  })

  it('a column that closes leaves the others where they are', () => {
    expect(columnDomOrder(['a', 'b', 'c'], ['c', 'a'])).toEqual(['a', 'c'])
    expect(columnDomOrder(['a', 'b'], [])).toEqual([])
  })

  it('an open session whose task is clicked again moves with its column\'s key', () => {
    // A column that began as a draft or a launch carries a key of its own (replaceSessionColumn).
    const strip = columns.replaceSessionColumn([{ id: 'pending:1', locked: false }, { id: 'b', locked: false }], 'pending:1', 'a')
    const key = columnKey(strip[0])
    expect(key).toMatch(/^col:/)
    const moved = columns.addSessionColumn(columns.addSessionColumn(strip, 'b', false, 4), 'a', false, 4)
    expect(moved.map((c) => c.id)).toEqual(['a', 'b'])
    expect(columnKey(moved[0])).toBe(key)
    expect(columnKey(columns.forceAddSessionColumn(columns.forceAddSessionColumn(strip, 'b'), 'a')[0])).toBe(key)
  })

  it('a strip never changed reads left to right in the document', () => {
    let dom: readonly string[] = []
    let strip: SessionSlot[] = []
    for (const id of ['a', 'b', 'c', 'd']) {
      strip = columns.addSessionColumn(strip, id, false, 6)
      dom = columnDomOrder(dom, strip.map(columnKey))
      expect(dom).toEqual(strip.map(columnKey))
    }
  })

  it('React has no column to move, whatever changes the strip and in whatever order', () => {
    // A fixed pseudo-random walk over every way the strip's order changes.
    let seed = 20261224
    const rand = (n: number) => { seed = (seed * 1103515245 + 12345) & 0x7fffffff; return seed % n }
    const ids = ['a', 'b', 'c', 'd', 'e', 'f', 'draft:1', 'pending:1']
    const steps: Array<(s: SessionSlot[]) => SessionSlot[]> = [
      (s) => columns.addSessionColumn(s, ids[rand(ids.length)], false, 4),
      (s) => columns.forceAddSessionColumn(s, ids[rand(ids.length)]),
      (s) => (s.length ? columns.toggleLockSlot(s, s[rand(s.length)].id) : s),
      (s) => (s.length ? columns.removeSessionColumn(s, s[rand(s.length)].id) : s),
      // The address on Back and Forward: bare ids in the order it names them.
      (s) => columns.keepColumnKeys(s, columns.mergeUrlColumns([...s].reverse().filter((c) => !c.id.includes(':')).map((c) => c.id), s)),
      (s) => (s.length ? columns.replaceSessionColumn(s, s[rand(s.length)].id, `swapped-${rand(1000)}`) : s),
      (s) => columns.trimUnlockedToMax(s, 3),
    ]
    let strip: SessionSlot[] = []
    let dom: readonly string[] = []
    let sidesChanged = 0
    for (let i = 0; i < 4000; i++) {
      const step = rand(steps.length)
      const next = columns.settleColumnKeys(steps[step](strip))
      const shown = next.map(columnKey)
      // A session that stays keeps its column (a new key builds the column again, scroll boxes and all).
      // Steps 4 and 5 are the address (bare ids, their keys given back by keepColumnKeys) and an id swapped in place.
      if (step !== 4 && step !== 5) for (const c of next) {
        const was = strip.find((b) => b.id === c.id)
        if (was?.key) expect(columnKey(c), `step ${i}: ${c.id} kept its column`).toBe(was.key)
      }
      expect(new Set(shown).size, 'one key per column').toBe(shown.length)
      if (movedByReact(strip.map(columnKey), shown).length) sidesChanged++
      const order = columnDomOrder(dom, shown)
      expect([...order].sort(), 'every column on screen is in the document once').toEqual([...shown].sort())
      expect(movedByReact(dom, order), `step ${i}: a column taken out of the document`).toEqual([])
      strip = next
      dom = order
    }
    expect(sidesChanged, 'the walk changes sides, which listed in screen order makes React move a column').toBeGreaterThan(100)
  })
})

describe('MainPage lists the strip\'s columns in their document order and places them by layout', () => {
  const src = fs.readFileSync(path.resolve(import.meta.dirname, '../../web/src/pages/MainPage.tsx'), 'utf8')
  const strip = src.slice(src.indexOf('className={`main-page-sessions-area'), src.indexOf('{homeRowEmpty && ('))

  it('the columns are mapped from columnDomOrder\'s answer, never from the strip in screen order', () => {
    expect(src).toMatch(/const columnDom = columnDomOrder\(columnDomRef\.current, shownColumnKeys\);/)
    expect(strip).toMatch(/\{columnDom\.map\(\(colKey\) => \{/)
    expect(strip, 'a list in screen order makes React move a column that changes sides').not.toMatch(/sessionColumns\.map\(/)
  })

  it('every column and every divider stands by its flex order', () => {
    expect(strip).toMatch(/const colOrder = colIdx \* 2;/)
    expect(strip).toMatch(/style=\{\{ \.\.\.colStyle, order: colOrder \}\}/)
    expect(strip).toMatch(/data-phone-parked="true" style=\{\{ order: colOrder \}\}/)
    expect(strip).toMatch(/key=\{`split:\$\{boundary\}`\} className="session-col-resize-handle" style=\{\{ order: boundary \* 2 \+ 1 \}\}/)
  })

  it('the strip is a flex row, where `order` places a child', () => {
    const css = fs.readFileSync(path.resolve(import.meta.dirname, '../../web/src/styles/globals.css'), 'utf8')
    const rule = css.slice(css.indexOf('\n.main-page-sessions-area {'), css.indexOf('\n.main-page-sessions-area.collapsed {'))
    expect(rule).toMatch(/display: flex;/)
    expect(rule).toMatch(/reading-flow: flex-visual;/)
  })
})
