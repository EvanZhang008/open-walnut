/**
 * The question list (ThreadTreeDrawer) holds the keyboard from the commit that opens it.
 *
 * 2026-12-20, WebKit, tests/e2e/browser/session-threads-landing.spec.ts "three columns": an Esc
 * pressed 338 to 764 ms and 0 or 1 frames after the chord that opened the list found the focus on
 * <body>, 20 times in 20. The list gave the focus to its current row two frames after it opened (a
 * frame asked by the drawer, another by the rows), so until then its own Esc went to the panels'
 * key router: the list closed all the same, but through the router, and the focus was never given
 * back to what had it.
 *
 * Why the row waits: the row to land on may not be drawn in the commit that opens the list (the
 * current page's ancestors are unfolded and the filter set by its rule in updates made as it
 * opens, Show in tree clears the search and the filter after it), and focusing any row makes it
 * the cursor, so a row focused early would change where the focus lands. So the list itself takes
 * the focus in that commit, after it noted what had it, and the row takes it over as before.
 *
 * Checked here, with real React on a DOM and the dense fixture's tree:
 *   - the list has the focus when the commit that opens it ends, before any frame;
 *   - an Esc then is the list's own: the router's listener never hears it, the list closes, the
 *     focus goes back to what had it;
 *   - for every way the list opens, the row the focus lands on once the frames ran is the one it
 *     landed on before this change;
 *   - the row takes the focus over only while the list is open, and only from the list itself or
 *     from nowhere: an Esc before the row took it leaves the focus where it went, and a focus the
 *     reader put anywhere else meanwhile (another part of the list, a place outside it) is theirs;
 *   - every close gives the focus back by one rule, in the commit that closes the list: the
 *     list's own (Esc), the panels' key router (the chord again) and a change of session, when
 *     the list holds the focus; a close that says the focus stays (an outside press) leaves it;
 *   - frames still owed when the list is unmounted do nothing;
 *   - until the row has it, the keys a row answers are the list's own. A character goes to the
 *     list's search, as from a row, so nothing typed is lost (and the caret stays behind what was
 *     typed, however late the frame comes); the keys that act on a row (arrows,
 *     Home, End, Enter, space, Delete, Backspace, F2) do nothing, since which row is the cursor's
 *     is only sure once it has the focus. Neither the page nor the chat input hears any of them
 *     (the page's Enter and digits answer a question card, its End takes the chat to its end).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, forwardRef, useLayoutEffect } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { buildDenseSession } from '../e2e/browser/threads-fixture'

// The search box without dictation. Its text setter is kept, so a test can type into the box.
const search = vi.hoisted(() => ({ setText: null as null | ((text: string) => void) }))
vi.mock('@/components/common/BoxMic', () => ({
  MicInput: forwardRef(function MicInput(props: { value: string; setText?: (text: string) => void; 'aria-label'?: string; className?: string }, ref) {
    search.setText = props.setText ?? null
    return createElement('input', { ref, value: props.value, readOnly: true, 'aria-label': props['aria-label'], className: props.className })
  }),
}))
vi.mock('@/utils/log', () => ({ log: { info: () => {}, warn: () => {}, error: () => {}, debug: () => {} } }))

const { ThreadTreeDrawer } = await import('../../web/src/components/sessions/ThreadTreeDrawer')
const { buildThreadTree, ROOT_THREAD_KEY } = await import('../../web/src/utils/thread-tree')
const { indexMeta } = await import('../../web/src/utils/thread-meta')
const { TREE_ROW_KEYS } = await import('../../web/src/utils/thread-tree-nav')
type Props = import('../../web/src/components/sessions/thread-ui-contract').ThreadTreeDrawerProps
type Mode = Props['mode']

const NOW = Date.parse('2026-09-26T12:00:00Z')
const s = buildDenseSession(NOW)
const tree = buildThreadTree(s.rows.map((r) => ({ role: r.role, msgId: r.uuid, text: r.text })), s.threadAnchors as never)
const index = indexMeta(s.threadMeta as never)
const keyOf = (q: string): string => tree.byRow.get(s.ids.head[q]!)!.key

let doc: Document
let win: Window
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
let outside: HTMLButtonElement
let chat: HTMLTextAreaElement
/** How often a question was marked done, removed, renamed and so on. */
let acted = 0
/** Where a caret was put, in order (this DOM has none of its own). */
let carets: Array<[number, number]> = []
let active: Element | null = null
let frames: Array<(t: number) => void> = []
let session = 0

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.HTMLElement = dom.window.HTMLElement
  g.Element = dom.window.Element
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  // Frames come when the test says so.
  g.requestAnimationFrame = (cb: (t: number) => void) => { frames.push(cb); return frames.length }
  g.cancelAnimationFrame = () => {}
  doc = dom.document as unknown as Document
  win = dom.window as unknown as Window
  // The focus as a browser keeps it: only what can take it does, and the page hears it go in.
  Object.defineProperty(dom.document, 'activeElement', { get: () => (active && doc.contains(active) ? active : doc.body), configurable: true })
  const proto = dom.window.HTMLElement.prototype as unknown as { focus: () => void; getBoundingClientRect?: () => unknown; setSelectionRange?: (start: number, end: number) => void }
  proto.focus = function (this: HTMLElement) {
    const takes = this.hasAttribute('tabindex') || ['BUTTON', 'INPUT', 'TEXTAREA', 'SELECT'].includes(this.tagName)
    if (!takes || active === this) return
    active = this
    this.dispatchEvent(new dom.window.Event('focusin', { bubbles: true }))
  }
  if (!proto.getBoundingClientRect) proto.getBoundingClientRect = () => ({ top: 0, bottom: 0, left: 0, right: 0, width: 0, height: 0, x: 0, y: 0 })
  // The search puts its caret at the end a frame after a character came to it: this DOM has no caret.
  if (!proto.setSelectionRange) proto.setSelectionRange = (start, end) => { carets.push([start, end]) }
})

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  active = null
  frames = []
  session++
  host = doc.createElement('div')
  outside = doc.createElement('button')
  chat = doc.createElement('textarea')
  acted = 0
  carets = []
  doc.body.append(outside, chat, host)
  root = createRoot(host)
})
afterEach(() => {
  act(() => root?.unmount())
  root = null
  host.remove()
  outside.remove()
  chat.remove()
  vi.useRealTimers()
})

interface Drawn {
  mode: Mode; currentKey?: string; initialFilter?: Props['initialFilter']; revealNonce?: number
  setMode?: (m: Mode) => void; onOpen?: (key: string) => void
  /** Another session in the same panel. */
  sessionId?: string
  /** Called in each commit after the list's own layout effects, before anything is painted. */
  onCommit?: () => void
}
/** A parent of the list: its layout effect runs after the list's, in the same commit. */
function Parent(p: { onCommit: () => void; children?: unknown }) {
  useLayoutEffect(() => { p.onCommit() })
  return p.children as never
}
const yes = async () => true
const act1 = async () => { acted++; return true }
function draw(d: Drawn): void {
  const props: Props = {
    sessionId: d.sessionId ?? `drawer-focus-${session}`, panelRef: { current: host }, tree, index,
    meta: { list: [], index, patch: yes, stage: () => ({ settle: () => {}, rollback: () => {} }), adopt: () => {} } as never,
    pins: s.pinnedMessages as never, pinsApi: new Proxy({}, { get: () => () => false }) as never,
    live: new Map(), drafts: [], currentKey: d.currentKey ?? ROOT_THREAD_KEY, unreadKeys: new Set(), answeredAt: new Map(),
    mode: d.mode, setMode: d.setMode ?? (() => {}), revealNonce: d.revealNonce ?? 0,
    showHidden: false, setShowHidden: () => {}, hiddenCount: 0,
    actions: {
      done: act1, doneChain: act1, doneWithFollowUps: act1, reopen: act1, notYet: act1, remove: act1, restore: act1, rename: act1,
      editTakeaway: act1, markOlderDone: act1, openBelowCount: () => 0, visibleDescendantCount: () => 0, olderKeys: () => [],
    },
    onNavigate: (key) => d.onOpen?.(key), onJumpPin: (_pin, key) => d.onOpen?.(key),
    ...(d.initialFilter ? { initialFilter: d.initialFilter } : {}),
  }
  const list = createElement(ThreadTreeDrawer, props)
  act(() => root!.render(d.onCommit ? createElement(Parent, { onCommit: d.onCommit }, list) : list))
}
/** Every frame asked for, and the ones those ask for, as the browser would draw on. */
function runFrames(): number {
  let rounds = 0
  for (; frames.length > 0 && rounds < 12; rounds++) {
    const due = frames
    frames = []
    act(() => { for (const cb of due) cb(0) })
  }
  return rounds
}
const drawer = (): HTMLElement | null => host.querySelector('.thread-drawer')
const focusedRow = (): string | null => {
  const a = doc.activeElement
  return a && a !== doc.body ? a.getAttribute('data-row-id') : null
}
const rowIds = (): string[] => [...host.querySelectorAll('[data-row-id]')].map((r) => r.getAttribute('data-row-id') ?? '')
function click(el: Element): void {
  act(() => { el.dispatchEvent(new (win as unknown as { Event: typeof Event }).Event('click', { bubbles: true, cancelable: true })) })
}
function press(key: string, mods: { metaKey?: boolean; shiftKey?: boolean } = {}): Event {
  const ev = new (win as unknown as { Event: typeof Event }).Event('keydown', { bubbles: true, cancelable: true })
  Object.defineProperty(ev, 'key', { value: key })
  for (const [name, on] of Object.entries(mods)) Object.defineProperty(ev, name, { value: on })
  act(() => { doc.activeElement!.dispatchEvent(ev) })
  return ev
}
const searchBox = (): HTMLInputElement => host.querySelector('input.thread-drawer-search-input')!
const searchText = (): string => searchBox().value ?? searchBox().getAttribute('value') ?? ''

/** The keys the rows' own handler names besides Esc (the `case` labels of ThreadTreeRows' onKeyDown). */
function rowsHandlerKeys(): string[] {
  const src = readFileSync(path.join(path.dirname(new URL(import.meta.url).pathname), '../../web/src/components/sessions/ThreadTreeRows.tsx'), 'utf8')
  const open = src.indexOf('{', src.indexOf('const onKeyDown = useCallback('))
  let end = open
  for (let i = open, depth = 0; i < src.length; i++) {
    if (src[i] === '{') depth++
    else if (src[i] === '}' && --depth === 0) { end = i; break }
  }
  return [...src.slice(open, end).matchAll(/case '([^']+)':/g)].map((m) => m[1]!)
}

describe('the question list holds the keyboard from the commit that opens it', () => {
  it('the list has the focus when the commit that opens it ends, before any frame', () => {
    draw({ mode: 'closed' })
    expect(drawer(), 'closed: nothing drawn').toBeNull()
    expect(doc.activeElement).toBe(doc.body)
    draw({ mode: 'open' })
    expect(drawer(), 'open: the list is drawn').not.toBeNull()
    expect(doc.activeElement === drawer(), 'the list itself holds the focus, with no frame gone by').toBe(true)
    expect(frames.length, 'the row takes it over in a frame still to come').toBeGreaterThan(0)
  })

  it('the list takes the focus before the commit that opens it is painted: a parent\'s layout effect already finds it there', () => {
    // act() runs passive effects too before it returns, so the test above passes whichever kind of
    // effect gives the focus. A parent's layout effect runs between the two kinds.
    const commits: Array<{ drawn: boolean; focused: boolean }> = []
    const onCommit = () => { commits.push({ drawn: drawer() !== null, focused: drawer() !== null && doc.activeElement === drawer() }) }
    draw({ mode: 'closed', onCommit })
    draw({ mode: 'open', onCommit })
    const opening = commits.find((c) => c.drawn)
    expect(opening, 'a commit drew the list').toBeDefined()
    expect(opening!.focused, 'and in that same commit, before it was painted, the list had the focus').toBe(true)
  })

  it('an Esc before any frame is the list\'s own: the router never hears it, and the focus goes back to what had it', () => {
    // The panels' key router listens on the window, after the page's own handlers.
    const heard: string[] = []
    const router = (e: Event) => { heard.push((e as KeyboardEvent).key) }
    doc.addEventListener('keydown', router)
    try {
      let mode: Mode = 'closed'
      const setMode = (m: Mode) => { mode = m }
      draw({ mode, setMode })
      act(() => outside.focus())
      expect(doc.activeElement).toBe(outside)
      mode = 'open'
      draw({ mode, setMode })
      press('Escape')
      expect(heard, 'no router hop for the list\'s own Esc').toEqual([])
      expect(mode, 'the list closed itself').toBe('closed')
      // The panel draws the list closed in the same turn (its state is the mode): that commit gives
      // the focus back.
      draw({ mode, setMode })
      expect(doc.activeElement === outside, 'the focus is back on what had it before the list opened').toBe(true)
      // The list goes on closing for a moment: the frame it asked for as it opened must not bring
      // the focus into it again.
      runFrames()
      expect(doc.activeElement === outside, 'no row takes the focus into the closing list').toBe(true)
      act(() => { vi.advanceTimersByTime(400) })
      expect(drawer(), 'closed and gone').toBeNull()
      expect(doc.activeElement === outside, 'and it is still there once the list is gone').toBe(true)
    } finally {
      doc.removeEventListener('keydown', router)
    }
  })

  // Where the focus lands for each way the list opens: the same rows as before this change, read
  // once every frame ran. `first`: what the test does before it opens the list.
  const ways: Array<{ way: string; open: Drawn; lands: () => string; first?: () => void }> = [
    { way: 'the chord or the map\'s list button, on the main conversation', open: { mode: 'open' }, lands: () => 'root' },
    { way: 'the chord or the map\'s list button, on a question\'s page', open: { mode: 'open', currentKey: keyOf('Q11') }, lands: () => `t:${keyOf('Q11')}` },
    {
      way: 'a page whose parent was folded in the list: the parent is unfolded as the list opens',
      first: () => {
        draw({ mode: 'open' })
        runFrames()
        // Folds are the All list's: under Open (the rule's filter here) every row is unfolded.
        click([...host.querySelectorAll('.thread-drawer-chip')].find((c) => (c.textContent ?? '').trim().startsWith('All'))!)
        expect(rowIds()).toContain(`t:${keyOf('Q11')}`)
        click([...host.querySelectorAll('[data-row-id]')].find((r) => r.getAttribute('data-row-id') === `t:${keyOf('Q1')}`)!.querySelector('.thread-tree-disclosure')!)
        expect(rowIds(), 'the page\'s row is folded away').not.toContain(`t:${keyOf('Q11')}`)
        draw({ mode: 'closed' })
        act(() => { vi.advanceTimersByTime(400) })
        expect(drawer(), 'closed and gone').toBeNull()
        active = null
      },
      open: { mode: 'open', currentKey: keyOf('Q11') }, lands: () => `t:${keyOf('Q11')}`,
    },
    { way: 'the rail\'s "n more", which opens on Pinned', open: { mode: 'open', initialFilter: 'pinned' }, lands: () => rowIds()[0]! },
    { way: 'Show in tree', open: { mode: 'open', currentKey: keyOf('Q26'), revealNonce: 1 }, lands: () => `t:${keyOf('Q26')}` },
  ]
  for (const w of ways) {
    it(`opened by ${w.way}: the focus lands on the same row as before, once the frames ran`, () => {
      draw({ mode: 'closed' })
      w.first?.()
      draw(w.open)
      expect(runFrames(), 'the row takes the focus within a few frames').toBeLessThan(12)
      expect(rowIds().length, 'rows are drawn').toBeGreaterThan(0)
      expect(focusedRow()).toBe(w.lands())
      expect(drawer()!.contains(doc.activeElement), 'and it is inside the list').toBe(true)
    })
  }

  it('a list that was peeking and is pressed open keeps the focus where it was', () => {
    draw({ mode: 'peek' })
    act(() => outside.focus())
    draw({ mode: 'open' })
    runFrames()
    expect(doc.activeElement === outside, 'opened from a peek: nothing takes the focus').toBe(true)
  })

  it('a focus the reader put on another part of the list before its row took it stays there', () => {
    draw({ mode: 'closed' })
    draw({ mode: 'open' })
    const close = host.querySelector<HTMLElement>('.thread-drawer-close')!
    act(() => close.focus())
    runFrames()
    expect(doc.activeElement === close, 'the row does not take it away').toBe(true)
  })

  it('a focus that left the list before its row took it is not taken back: Shift+Tab to what stands before the list', () => {
    draw({ mode: 'closed' })
    act(() => chat.focus())
    draw({ mode: 'open' })
    expect(doc.activeElement === drawer()).toBe(true)
    // Shift+Tab from the list goes to the control before it in the page.
    act(() => outside.focus())
    runFrames()
    expect(doc.activeElement === outside, 'the row does not take the focus back into the list').toBe(true)
  })

  it('another panel\'s box that took the focus before the row did keeps it', () => {
    draw({ mode: 'closed' })
    act(() => outside.focus())
    draw({ mode: 'open' })
    act(() => chat.focus())
    runFrames()
    expect(doc.activeElement === chat, 'the row does not take the focus from the box').toBe(true)
  })

  it('from nowhere (<body>) the row still takes the focus', () => {
    draw({ mode: 'closed' })
    draw({ mode: 'open' })
    // What had the focus is gone from the page: the focus is on <body>.
    active = null
    expect(doc.activeElement).toBe(doc.body)
    runFrames()
    expect(focusedRow()).toBe('root')
  })

  it('unmounted with frames still owed: the frames do nothing, no error, the focus where it is', () => {
    draw({ mode: 'closed' })
    act(() => chat.focus())
    draw({ mode: 'open' })
    press('a')
    expect(frames.length, 'the row\'s frame and the search caret\'s frame are owed').toBeGreaterThan(1)
    act(() => root!.unmount())
    root = null
    expect(drawer()).toBeNull()
    act(() => outside.focus())
    expect(() => runFrames()).not.toThrow()
    expect(doc.activeElement === outside, 'no owed frame moved the focus').toBe(true)
  })
})

describe('every close of the question list gives the focus back by one rule', () => {
  const CHORD: [string, { metaKey: boolean; shiftKey: boolean }] = ['e', { metaKey: true, shiftKey: true }]
  /** The list open from the chat input; `setMode` is what the list itself calls. */
  function openFromChat(): { mode: () => Mode; redraw: (to?: Mode, sessionId?: string) => void } {
    let mode: Mode = 'closed'
    const at = (sessionId?: string): Drawn => ({ mode, setMode: (m) => { mode = m }, ...(sessionId ? { sessionId } : {}) })
    draw(at())
    act(() => chat.focus())
    mode = 'open'
    draw(at())
    return { mode: () => mode, redraw: (to, sessionId) => { if (to) mode = to; draw(at(sessionId)) } }
  }
  /** The list leaves (160 ms) with its owed frames run: where the focus is at the end. */
  function untilGone(): Element | null {
    runFrames()
    act(() => { vi.advanceTimersByTime(400) })
    expect(drawer(), 'closed and gone').toBeNull()
    return doc.activeElement
  }

  it('the chord again while the list itself holds the focus: the router closes the list, the focus goes back to what had it', () => {
    const list = openFromChat()
    expect(doc.activeElement === drawer(), 'no frame ran: the list itself holds the focus').toBe(true)
    // The chord is not the list's key: it goes on to the panels' key router, which sets the mode.
    const heard: string[] = []
    const router = (e: Event) => { heard.push((e as KeyboardEvent).key) }
    doc.addEventListener('keydown', router)
    try { press(...CHORD) } finally { doc.removeEventListener('keydown', router) }
    expect(heard, 'the router heard the chord').toEqual(['e'])
    expect(list.mode(), 'the list did not close itself').toBe('open')
    list.redraw('closed')
    expect(doc.activeElement === chat, 'the focus is back in the chat input, in the commit that closed the list').toBe(true)
    expect(untilGone() === chat, 'and it is still there once the list is gone').toBe(true)
  })

  it('the chord again with the focus on a row: the same', () => {
    const list = openFromChat()
    runFrames()
    expect(focusedRow()).toBe('root')
    press(...CHORD)
    expect(list.mode(), 'the row let the chord go on to the router').toBe('open')
    list.redraw('closed')
    expect(doc.activeElement === chat).toBe(true)
    expect(untilGone() === chat).toBe(true)
  })

  it('a change of session closes the list: the focus goes back to what had it', () => {
    const list = openFromChat()
    runFrames()
    expect(focusedRow()).toBe('root')
    // The panel shows another session: first drawn with the list still open, then closed by the panel.
    list.redraw(undefined, 'drawer-focus-another-session')
    list.redraw('closed', 'drawer-focus-another-session')
    expect(doc.activeElement === chat).toBe(true)
    expect(untilGone() === chat).toBe(true)
  })

  it('a close from outside the list leaves a focus that is not in the list where it is', () => {
    const list = openFromChat()
    runFrames()
    act(() => outside.focus())
    list.redraw('closed')
    expect(doc.activeElement === outside, 'not moved to what opened the list').toBe(true)
    expect(untilGone() === outside).toBe(true)
  })

  it('a press outside the list closes it and says the focus stays: nothing is given back', () => {
    const list = openFromChat()
    runFrames()
    expect(focusedRow()).toBe('root')
    // The press itself moves the focus in a browser; here it only closes the list.
    act(() => { outside.dispatchEvent(new (win as unknown as { Event: typeof Event }).Event('pointerdown', { bubbles: true })) })
    expect(list.mode(), 'the press closed the list').toBe('closed')
    list.redraw()
    expect(doc.activeElement === chat, 'the focus was not given to what opened the list').toBe(false)
  })
})

describe('until its row has the focus, the keys a row answers are the list\'s own', () => {
  interface Read {
    /** For each key: was it pressed on the list itself, and did the list take it. */
    onList: boolean[]; taken: boolean[]
    page: string[]; chatHeard: string[]; opened: string[]; acted: number; mode: Mode; search: string
    rowsBefore: string[]; rows: string[]; focus: Element | null
  }
  /** The list opened from the chat input on Q11's page, and `keys` pressed before any frame. */
  function pressBeforeAnyFrame(...keys: Array<string | [string, { metaKey?: boolean; shiftKey?: boolean }]>): Read {
    const page: string[] = []
    const chatHeard: string[] = []
    const opened: string[] = []
    const onPage = (e: Event) => { page.push((e as KeyboardEvent).key) }
    const onChat = (e: Event) => { chatHeard.push((e as KeyboardEvent).key) }
    // The page's own handlers (a question card's keys, the chat's End) listen where the router does.
    doc.addEventListener('keydown', onPage)
    chat.addEventListener('keydown', onChat)
    try {
      let mode: Mode = 'closed'
      const at = (): Drawn => ({ mode, currentKey: keyOf('Q11'), setMode: (m) => { mode = m }, onOpen: (key) => { opened.push(key) } })
      draw(at())
      act(() => chat.focus())
      mode = 'open'
      draw(at())
      const rowsBefore = rowIds()
      const actedBefore = acted
      const onList: boolean[] = []
      const events = keys.map((k) => {
        onList.push(doc.activeElement === drawer())
        return typeof k === 'string' ? press(k) : press(k[0], k[1])
      })
      return {
        onList, taken: events.map((e) => e.defaultPrevented),
        page, chatHeard, opened, acted: acted - actedBefore, mode, search: searchText(), rowsBefore, rows: rowIds(), focus: doc.activeElement,
      }
    } finally {
      doc.removeEventListener('keydown', onPage)
      chat.removeEventListener('keydown', onChat)
    }
  }
  /** What holds for every key a row answers, whatever the list does with it. */
  function expectTheListsOwn(r: Read, keys: number): void {
    expect(r.onList, 'pressed on the list: the focus left the chat input in the commit that opened it').toEqual(Array(keys).fill(true))
    expect(r.chatHeard, 'the chat input never hears it').toEqual([])
    expect(r.page, 'the page never hears it').toEqual([])
    expect(r.taken, 'the browser does nothing with it either').toEqual(Array(keys).fill(true))
    expect(r.opened, 'no question is opened').toEqual([])
    expect(r.acted, 'none is marked done, removed or renamed').toBe(0)
    expect(r.mode, 'the list stays open').toBe('open')
  }

  it('the keys named in the list\'s key set are the ones the rows\' own handler names', () => {
    expect(rowsHandlerKeys().sort()).toEqual([...TREE_ROW_KEYS].sort())
  })

  for (const key of TREE_ROW_KEYS) {
    it(`${JSON.stringify(key)} before any frame does nothing: no row is opened, moved to, marked or removed`, () => {
      const r = pressBeforeAnyFrame(key)
      expectTheListsOwn(r, 1)
      expect(r.search, 'nothing is typed').toBe('')
      expect(r.rows, 'no row is folded or gone').toEqual(r.rowsBefore)
      expect(r.focus === drawer(), 'the focus stays on the list until its row takes it').toBe(true)
      runFrames()
      expect(focusedRow(), 'and the row it lands on is the page\'s, as with no key pressed').toBe(`t:${keyOf('Q11')}`)
    })
  }

  it('an ArrowDown and an Enter behind it, both before any frame, open no question', () => {
    const r = pressBeforeAnyFrame('ArrowDown', 'Enter')
    expectTheListsOwn(r, 2)
    runFrames()
    expect(focusedRow()).toBe(`t:${keyOf('Q11')}`)
  })

  for (const ch of ['a', 'Z', '7', '/']) {
    it(`the character ${JSON.stringify(ch)} before any frame goes to the list's search, as from a row, and the search keeps the focus`, () => {
      const r = pressBeforeAnyFrame(ch)
      expectTheListsOwn(r, 1)
      expect(r.search, 'typed into the list\'s search').toBe(ch)
      expect(r.focus === searchBox(), 'the search has the focus').toBe(true)
      runFrames()
      expect(doc.activeElement === searchBox(), 'no row takes it from the search: the next key is the search\'s too').toBe(true)
    })
  }

  it('more typed into the search before the frame: the caret goes behind all of it, never back in front of the last character', () => {
    const r = pressBeforeAnyFrame('a')
    expect(r.search).toBe('a')
    // The next character is the search's own: it has the focus.
    act(() => search.setText!('ab'))
    expect(searchText()).toBe('ab')
    runFrames()
    expect(carets[carets.length - 1], 'the caret is behind the b').toEqual([2, 2])
  })

  it('a key no row answers goes on to the page as from any part of the list: Tab, PageDown, the list\'s chord', () => {
    const r = pressBeforeAnyFrame('Tab', 'PageDown', ['e', { metaKey: true, shiftKey: true }])
    expect(r.onList).toEqual([true, true, true])
    expect(r.page).toEqual(['Tab', 'PageDown', 'e'])
    expect(r.taken).toEqual([false, false, false])
    expect(r.chatHeard, 'never the chat input').toEqual([])
  })

  it('once the row has the focus the same keys are the row\'s: a character goes to the search, Enter opens the cursor\'s row', () => {
    const opened: string[] = []
    const page: string[] = []
    const onPage = (e: Event) => { page.push((e as KeyboardEvent).key) }
    doc.addEventListener('keydown', onPage)
    try {
      draw({ mode: 'closed' })
      draw({ mode: 'open', currentKey: keyOf('Q11'), onOpen: (key) => { opened.push(key) } })
      runFrames()
      expect(focusedRow()).toBe(`t:${keyOf('Q11')}`)
      press('ArrowUp')
      runFrames()
      const above = focusedRow()
      expect(above, 'the cursor moved up a row').not.toBe(`t:${keyOf('Q11')}`)
      press('Enter')
      expect(opened.map((k) => `t:${k}`), 'Enter opened that row').toEqual([above])
      press('a')
      expect(searchText()).toBe('a')
      expect(page, 'and the page heard none of the three').toEqual([])
    } finally {
      doc.removeEventListener('keydown', onPage)
    }
  })
})
