/**
 * A toast that moves while the pointer is away from the stack answers the click that comes for it.
 *
 * useShiftClickGuard (web/src/components/common/useShiftClickGuard.ts) drops a pointer click on a
 * row that just moved, so a second click meant for a toast that left never answers the one that
 * slid into its place. It held every row that moved, wherever the pointer was. Two Undo toasts
 * from two columns closed back to back: mod+z took the newer one down, the older one moved down
 * into its place with the pointer nowhere near, and the person's click on its Undo inside the
 * guard's moment was dropped: the Undo did nothing, silently (2026-12-18, keyboard-triage.spec.ts
 * "two Undos, the older by its button", red about one run in three).
 *
 * The class: a row the pointer was not on (nor just pressed in the list) is never held, whether it
 * moved or appeared, and a pointer moving elsewhere on the page holds nothing; a row that moves or
 * appears under the pointer still is, a pointer that rests still where the stack arrived included.
 *
 * Counting a pointer that moved anywhere on the page as on its way to the list held the cards the
 * bell's Errors view filled in just after the pointer moved to its rail, and the first click on
 * Fix with agent was dropped (2026-12-19, notification-fix-button.spec.ts).
 *
 * The real hook runs without a DOM (the root vitest is `environment: 'node'`): React's two hooks
 * it uses are stand-ins, and the root, its rows and the observers are small fakes whose layout
 * offsets the test sets.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { SHIFT_GUARD_MS, useShiftClickGuard } from '../../web/src/components/common/useShiftClickGuard'

// The frontend's React lives in web/node_modules (see use-project-actions.test.ts for why the path matters).
vi.mock('../../web/node_modules/react', () => ({
  useRef: <T,>(current: T) => ({ current }),
  useCallback: <T,>(fn: T) => fn,
}))

const SELECTOR = '.notification-toast'

interface FakeRow {
  offsetTop: number
  offsetHeight: number
  offsetParent: null
  attrs: Set<string>
  setAttribute: (name: string) => void
  removeAttribute: (name: string) => void
  closest: (sel: string) => FakeRow | null
}

function row(top: number, height = 60): FakeRow {
  const r: FakeRow = {
    offsetTop: top,
    offsetHeight: height,
    offsetParent: null,
    attrs: new Set(),
    setAttribute: (name) => { r.attrs.add(name) },
    removeAttribute: (name) => { r.attrs.delete(name) },
    closest: (sel) => (sel === SELECTOR ? r : null),
  }
  return r
}

/** Every MutationObserver the guard made: a change to the stack calls them as the browser would. */
let observers: Array<() => void> = []
/** The page's own listeners (a pointer moving anywhere on it). */
let pageListeners = new Map<string, () => void>()
const fakeWindow = {
  setTimeout: (fn: () => void, ms: number) => setTimeout(fn, ms),
  clearTimeout: (h: ReturnType<typeof setTimeout>) => clearTimeout(h),
  addEventListener: (type: string, fn: () => void) => { pageListeners.set(type, fn) },
  removeEventListener: (type: string) => { pageListeners.delete(type) },
}

function stack(rows: FakeRow[]) {
  const listeners = new Map<string, () => void>()
  const root = {
    rows,
    querySelectorAll: () => root.rows,
    addEventListener: (type: string, fn: () => void) => { listeners.set(type, fn) },
    removeEventListener: (type: string) => { listeners.delete(type) },
  }
  const guard = useShiftClickGuard(SELECTOR)
  guard.ref(root as unknown as HTMLElement)
  return {
    root,
    /** The stack changed (a toast left, came, or moved): the guard reads it again. */
    changed: () => { for (const read of observers) read() },
    pointer: (type: 'pointermove' | 'pointerover' | 'pointerdown' | 'pointerleave') => listeners.get(type)?.(),
    /** The pointer moves somewhere on the page, away from the stack. */
    pageMove: () => pageListeners.get('pointermove')?.(),
    /** A pointer click on `r`: true when the guard let it through. */
    click: (r: FakeRow) => {
      let dropped = false
      guard.onClickCapture({ detail: 1, target: r, preventDefault: () => { dropped = true }, stopPropagation: () => {} } as never)
      return !dropped
    },
  }
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
  observers = []
  pageListeners = new Map()
  vi.stubGlobal('window', fakeWindow)
  vi.stubGlobal('MutationObserver', class { constructor(cb: () => void) { observers.push(cb) } observe() {} disconnect() {} })
})
afterEach(() => {
  vi.useRealTimers()
  vi.unstubAllGlobals()
})

describe('a toast that moved answers a click that comes from elsewhere', () => {
  it('the older Undo toast that moved down while the pointer was away takes the click at once', () => {
    // Bottom-anchored stack: B's toast above C's. mod+z takes C's down; B moves down into its place.
    const older = row(0)
    const newer = row(70)
    const s = stack([older, newer])
    vi.advanceTimersByTime(1000)
    s.root.rows = [older]
    older.offsetTop = 70
    s.changed()
    expect(older.attrs.has('data-settling'), 'a toast that moved with the pointer away is not held').toBe(false)
    // The pointer comes from elsewhere and clicks its Undo straight away.
    s.pointer('pointermove')
    expect(s.click(older), 'the click on the older toast\'s Undo is not dropped').toBe(true)
  })

  it('a toast that appears while the pointer is away takes the click at once', () => {
    const first = row(0)
    const s = stack([first])
    vi.advanceTimersByTime(1000)
    const fresh = row(70)
    s.root.rows = [first, fresh]
    s.changed()
    s.pointer('pointermove')
    expect(s.click(fresh)).toBe(true)
  })

  it('a toast that slides under a resting pointer still ignores the click meant for the one that left', () => {
    const upper = row(0)
    const lower = row(70)
    const s = stack([upper, lower])
    vi.advanceTimersByTime(1000)
    // The pointer is on the lower toast and clicks it; it leaves and the upper one slides down under the pointer.
    s.pointer('pointermove')
    s.pointer('pointerdown')
    expect(s.click(lower)).toBe(true)
    vi.advanceTimersByTime(SHIFT_GUARD_MS + 50)
    s.root.rows = [upper]
    upper.offsetTop = 70
    s.changed()
    expect(upper.attrs.has('data-settling'), 'the row that slid under the pointer is marked').toBe(true)
    expect(s.click(upper), 'the second click meant for the toast that left is dropped').toBe(false)
    // Once it sat still for the guard's moment, it answers.
    vi.advanceTimersByTime(SHIFT_GUARD_MS)
    expect(upper.attrs.has('data-settling')).toBe(false)
    expect(s.click(upper)).toBe(true)
  })

  it('a toast that slides under a pointer resting still where the stack arrived is held', () => {
    const upper = row(0)
    const lower = row(70)
    const s = stack([upper, lower])
    vi.advanceTimersByTime(1000)
    // The pointer never moved: the stack came under it, which brings only a pointerover.
    s.pointer('pointerover')
    vi.advanceTimersByTime(1000)
    s.root.rows = [upper]
    upper.offsetTop = 70
    s.changed()
    expect(upper.attrs.has('data-settling'), 'the row that slid under the still pointer is marked').toBe(true)
    expect(s.click(upper)).toBe(false)
  })

  it('a toast that moves while the pointer moves elsewhere on the page takes the click at once', () => {
    const upper = row(0)
    const lower = row(70)
    const s = stack([upper, lower])
    vi.advanceTimersByTime(1000)
    s.pageMove()
    vi.advanceTimersByTime(20)
    s.root.rows = [upper]
    upper.offsetTop = 70
    s.changed()
    expect(upper.attrs.has('data-settling'), 'a pointer moving elsewhere holds nothing').toBe(false)
    s.pointer('pointermove')
    expect(s.click(upper)).toBe(true)
  })

  it('a list that fills in just after the pointer moved elsewhere answers the first click on it', () => {
    // The bell's Errors view: the pointer moves to the rail and picks Errors (outside this list),
    // the list's cards come in a moment later, and the person clicks Fix with agent on one.
    const s = stack([])
    vi.advanceTimersByTime(1000)
    s.pageMove()
    vi.advanceTimersByTime(20)
    const card = row(0, 120)
    s.root.rows = [card]
    s.changed()
    expect(card.attrs.has('data-settling'), 'a card the person\'s own action brought is not held').toBe(false)
    s.pointer('pointermove')
    expect(s.click(card), 'the first click on the new card is answered').toBe(true)
  })

  it('a toast that moved just after a press in the stack is held, even once the pointer left', () => {
    const upper = row(0)
    const lower = row(70)
    const s = stack([upper, lower])
    vi.advanceTimersByTime(1000)
    s.pointer('pointerdown')
    s.pointer('pointerleave')
    s.root.rows = [upper]
    upper.offsetTop = 70
    s.changed()
    expect(s.click(upper)).toBe(false)
  })
})
