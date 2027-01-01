/**
 * The outline's rail knows from React, not from the page, whether its chat holds a row wearing
 * the question bar (web/src/hooks/useRowPresence.ts; the class `is-over-bars` on `.session-toc`,
 * web/src/styles/thread-stack-page.css). It took the place of
 * `.session-history:has(.session-msg--threaded) .session-toc-rail`, which WebKit answered by
 * restyling the whole document for every such row entering or leaving any chat
 * (tests/web/css-has-invalidation-ratchet.test.ts, shape 4).
 *
 * What it must keep, with real React on a DOM:
 *   1. the class is on the outline exactly when such a row is in the page, which is what `:has(`
 *      said. A row inside a shut fold is not in the page: each of the timeline's three folds whose
 *      own wrapper wears no bar (SessionChatHistory.tsx: the running turn's steps, the messages
 *      received while it ran, the live tail before its first saved row), opened and shut;
 *   2. the outline is told only when the answer flips: hundreds of rows mounting tell it once;
 *   3. it listens by the time the rows of its own commit arrive, so the class is in the page
 *      before that commit is painted;
 *   4. a row the timeline draws at its top is known in the timeline's own render (drawsRow), so the
 *      class is in the very commit that brings the row: the rail's opacity is a 0.12s transition,
 *      and a class that came after the commit's layout effects, one of which had the page styled,
 *      would fade the rail in where `:has(` drew it whole. The same for an outline whose box
 *      comes into the page with a row inside a fold the reader left open (the open state outlives
 *      the chat's remount), or inside a words row of such a fold (tests/web/step-rows.test.ts:
 *      each of the two says what it draws, and says what the page shows). The box comes with the
 *      outline, or later: the outline is mounted with the chat and draws nothing until the first
 *      pin;
 *   5. the timeline looks at its rows for this only when an outline's box is drawn and a row was
 *      handed the bar, and a list whose rows did not change costs one row (useRowsDrawn);
 *   6. every row that wears the class carries the ref (one writer, read in the source), the
 *      timeline hands the outline both the rows and what it draws, and the stylesheet still has
 *      the rules of the class.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import fs from 'node:fs'
import path from 'node:path'
import { parseHTML } from 'linkedom'
import { createElement as h, act, memo, StrictMode, useLayoutEffect, type ReactNode } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const { createRowPresence, drawsRow, useRowPresence, useRowsDrawn } = await import('../../web/src/hooks/useRowPresence')
const { SessionPinnedToc, outlineDraws } = await import('../../web/src/components/sessions/SessionPinnedToc')
const { ProcessFoldRow, drawnFoldBody, openTurnFold, turnFoldKey, _clearTurnFolds } = await import('../../web/src/components/sessions/TurnFolds')
type RowPresence = ReturnType<typeof createRowPresence>
type Entries = Parameters<typeof outlineDraws>[0]

const ROOT = path.resolve(import.meta.dirname, '..', '..')
const ENTRIES = [{ key: 'pin-1', msgId: 'm1', label: 'A marked place', role: 'assistant' as const }]
const noop = () => {}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  _clearTurnFolds()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
})

/** The store, with a count of the times it told a listener. */
function counted(): { rows: RowPresence; told: () => number } {
  const store = createRowPresence()
  let told = 0
  return {
    rows: { ...store, subscribe: (onFlip) => store.subscribe(() => { told++; onFlip() }) },
    told: () => told,
  }
}

let readerDraws = 0
/** A reader of the same store, memoized as the outline is: its draws are the outline's. */
const Reader = memo(function Reader({ rows }: { rows: RowPresence }) {
  readerDraws++
  return h('i', { 'data-reader': String(useRowPresence(rows)) })
})
/** What the outline wore when a layout effect ahead of the rows' refs looked: the first moment the page can be styled. */
let seenAtLayout: boolean[] = []
function LooksAtLayout() {
  useLayoutEffect(() => { seenAtLayout.push(!!document.querySelector('.session-toc.is-over-bars')) })
  return null
}
/**
 * The chat's scroll box as SessionChatHistory draws it: the outline first, told what the timeline
 * draws (asked the way the timeline asks: useRowsDrawn, read only where the outline draws its
 * box), the rows after it. `entries` empty: the outline is mounted and draws nothing.
 */
function Chat({ rows, entries = ENTRIES, children }: { rows: RowPresence; entries?: Entries; children?: ReactNode[] }) {
  const { drawn, coming } = useRowsDrawn(rows, children ?? [], { read: outlineDraws(entries, 0), made: 1, into: (el) => drawnFoldBody(el, null) })
  return h('div', { className: 'session-history' },
    h(SessionPinnedToc, { entries, onJump: noop, canGoBack: false, onBack: noop, barRows: rows, barRowDrawn: drawn, barRowComing: coming }),
    h(Reader, { rows }),
    h(LooksAtLayout),
    children)
}
/** A question's row, as threadWrapperProps dresses it. */
const barRow = (rows: RowPresence, id: string): ReactNode =>
  h('div', { key: id, 'data-row': id, className: 'session-msg--threaded', ref: rows.ref })
const barRows = (rows: RowPresence, n: number, from = 0): ReactNode[] =>
  Array.from({ length: n }, (_, i) => barRow(rows, `r${from + i}`))

/** The outline and the reader both listen. */
const LISTENERS = 2
const toc = () => host.querySelector('.session-toc') as HTMLElement
const overBars = () => toc().classList.contains('is-over-bars')
/** What the old rule asked the page. */
const pageHasBarRow = () => !!host.querySelector('.session-history .session-msg--threaded')
const draw = (node: ReactNode) => act(async () => { root!.render(node) })
const click = (el: Element) => act(async () => { el.dispatchEvent(new window.Event('click', { bubbles: true })) })

// The three folds whose own wrapper wears no bar while the rows inside may: shut, their rows
// are not in the page (TurnFolds.tsx draws the body only when open).
const FOLDS: Array<{ name: string; wrap: (rows: RowPresence) => ReactNode }> = [
  {
    name: 'the running turn\'s steps',
    wrap: (rows) => h('div', { key: 'turn-k1', className: 'session-msg-bare', 'data-testid': 'session-step-group-row' },
      h(ProcessFoldRow, { foldId: 'k1', foldKey: turnFoldKey('k1'), testId: 'step-group-fold', findMembers: undefined, running: true, phrase: 'Ran 2 tools' }, barRows(rows, 2))),
  },
  {
    name: 'the messages received while it ran',
    wrap: (rows) => h('div', { key: 'qf-q1', className: 'session-msg-bare', 'data-testid': 'session-received-fold-row' },
      h(ProcessFoldRow, { foldId: 'q1', foldKey: 'queued:q1', testId: 'received-fold', findMembers: undefined, phrase: 'Received 2 messages' }, barRows(rows, 2))),
  },
  {
    name: 'the live tail before its first saved row',
    wrap: (rows) => h('div', { key: 'turn-t1', className: 'session-msg-bare', 'data-turn-fold-index': -1 },
      h(ProcessFoldRow, { foldId: 't1', foldKey: turnFoldKey('t1'), testId: 'turn-fold', findMembers: undefined, running: true, lead: 'Working', phrase: 'Ran 1 tool' }, barRows(rows, 2))),
  },
]

describe('the outline over the question bars', () => {
  it('wears the class exactly while a row with the bar is in the page', async () => {
    const { rows } = counted()
    await draw(h(Chat, { rows }))
    expect(overBars()).toBe(false)
    await draw(h(Chat, { rows }, barRows(rows, 3)))
    expect(overBars()).toBe(true)
    // Two of the three leave: one is still there.
    await draw(h(Chat, { rows }, barRows(rows, 1)))
    expect(overBars()).toBe(true)
    await draw(h(Chat, { rows }))
    expect(overBars()).toBe(false)
    expect(pageHasBarRow()).toBe(false)
  })

  it('follows a row that takes the bar and gives it back without leaving the page', async () => {
    const { rows, told } = counted()
    const row = (bar: boolean) => h('div', { key: 'same', 'data-row': 'same', ...(bar ? { className: 'session-msg--threaded', ref: rows.ref } : {}) })
    await draw(h(Chat, { rows }, [row(false)]))
    const el = host.querySelector('[data-row="same"]')
    expect(overBars()).toBe(false)
    await draw(h(Chat, { rows }, [row(true)]))
    expect(host.querySelector('[data-row="same"]'), 'the same element').toBe(el)
    expect(overBars()).toBe(true)
    await draw(h(Chat, { rows }, [row(false)]))
    expect(overBars()).toBe(false)
    expect(told(), 'two listeners, two flips').toBe(4)
  })

  it('is told once for hundreds of rows, and once more when the last one leaves', async () => {
    const { rows, told } = counted()
    readerDraws = 0
    await draw(h(Chat, { rows }, barRows(rows, 300)))
    // Both readers were listening when the rows of their own commit came in: each told then,
    // not catching up later.
    expect(told(), 'the outline and the reader, told as the first row came in').toBe(2)
    expect(overBars()).toBe(true)
    const afterMount = readerDraws
    expect(afterMount, 'drawn, then drawn once more with the answer').toBe(2)
    await draw(h(Chat, { rows }, barRows(rows, 500)))
    await draw(h(Chat, { rows }, barRows(rows, 40, 460)))
    await draw(h(Chat, { rows }, barRows(rows, 1, 499)))
    expect(told(), 'rows coming and going beside another tell nobody').toBe(2)
    expect(readerDraws, 'and nothing is drawn again').toBe(afterMount)
    expect(overBars()).toBe(true)
    await draw(h(Chat, { rows }))
    expect(told()).toBe(4)
    expect(readerDraws).toBe(afterMount + 1)
    expect(overBars()).toBe(false)
  })

  it('wears the class in the very commit that brings a row the timeline draws at its top', async () => {
    const { rows } = counted()
    seenAtLayout = []
    // The chat opens with its rows: before any layout effect could have the page styled.
    await draw(h(Chat, { rows }, [h('div', { key: 'plain', className: 'session-msg-bare' }), ...barRows(rows, 2)]))
    expect(seenAtLayout[0], 'at the first layout effect of the commit that mounted it').toBe(true)
    // The last such row leaves, then one comes back inside a live row's wrapper.
    await draw(h(Chat, { rows }, [h('div', { key: 'plain', className: 'session-msg-bare' })]))
    expect(overBars()).toBe(false)
    seenAtLayout = []
    await draw(h(Chat, { rows }, [h('div', { key: 'plain', className: 'session-msg-bare' }), h('div', { key: 'live:1', className: 'live-row' }, barRow(rows, 'r9'))]))
    expect(seenAtLayout[0], 'at the first layout effect of the commit that brought the row').toBe(true)
  })

  it('wears the class in the very commit that mounts it with a row inside a fold left open', async () => {
    const { rows } = counted()
    // The reader opened the fold, went to another chat and came back: the open state is the page's.
    openTurnFold(turnFoldKey('k1'))
    seenAtLayout = []
    await draw(h(Chat, { rows }, [FOLDS[0]!.wrap(rows)]))
    expect(pageHasBarRow()).toBe(true)
    expect(seenAtLayout[0], 'at the first layout effect of the commit that mounted it').toBe(true)
    // From then on the rows say: the fold shut, with no word to the timeline.
    await click(host.querySelector('.process-fold .tool-run-toggle')!)
    expect(pageHasBarRow()).toBe(false)
    expect(overBars()).toBe(false)
    // Mounted with the fold shut: no class, at no moment.
    await draw(null)
    seenAtLayout = []
    await draw(h(Chat, { rows }, [FOLDS[0]!.wrap(rows)]))
    expect(seenAtLayout).toEqual([false])
    expect(overBars()).toBe(false)
  })

  it('wears the class in the very commit that first draws its box, with a row inside a fold left open', async () => {
    const { rows } = counted()
    openTurnFold(turnFoldKey('k1'))
    // The chat is open with nothing pinned: the outline is there and draws nothing.
    await draw(h(Chat, { rows, entries: [] }))
    expect(toc(), 'no box yet').toBeNull()
    // The first pin and the row come in one commit.
    seenAtLayout = []
    await draw(h(Chat, { rows }, [FOLDS[0]!.wrap(rows)]))
    expect(pageHasBarRow()).toBe(true)
    expect(seenAtLayout[0], 'at the first layout effect of the commit that first drew the box').toBe(true)
    await click(host.querySelector('.process-fold .tool-run-toggle')!)
    expect(overBars(), 'the fold shut: the rows say').toBe(false)
    // The pin goes and comes back, the fold shut: no class, at no moment.
    await draw(h(Chat, { rows, entries: [] }, [FOLDS[0]!.wrap(rows)]))
    expect(toc()).toBeNull()
    seenAtLayout = []
    await draw(h(Chat, { rows }, [FOLDS[0]!.wrap(rows)]))
    expect(seenAtLayout).toEqual([false])
    expect(overBars()).toBe(false)
  })

  it('wears the class in the commit that first draws its box over rows that were there before it', async () => {
    const { rows } = counted()
    // Rows first (at the top, and inside a fold the reader opened), nothing pinned.
    for (const before of [barRows(rows, 2), [FOLDS[1]!.wrap(rows)]]) {
      openTurnFold('queued:q1')
      await draw(h(Chat, { rows, entries: [] }, before))
      expect(toc()).toBeNull()
      expect(pageHasBarRow()).toBe(true)
      seenAtLayout = []
      await draw(h(Chat, { rows }, before))
      expect(seenAtLayout[0], 'at the first layout effect of the commit that first drew the box').toBe(true)
      await draw(null)
    }
  })

  it('drawsRow looks through plain elements, and into a component only where it is told what that draws', () => {
    const rows = createRowPresence()
    const row = barRow(rows, 'r1')
    expect(drawsRow(row, rows)).toBe(true)
    expect(drawsRow([null, false, 'words', h('div', { key: 'a' }), [row]], rows)).toBe(true)
    // A live row's wrapper is a plain element: drawn with what it holds.
    expect(drawsRow(h('div', { className: 'live-row' }, [row]), rows)).toBe(true)
    // A fold's wrapper holds its rows in a body that is drawn only while the fold is open.
    const folds = FOLDS.map((f) => f.wrap(rows))
    expect(drawsRow(folds, rows)).toBe(false)
    expect(drawsRow(folds, rows, (el) => drawnFoldBody(el, null)), 'every fold shut').toBe(false)
    expect(drawsRow(folds, rows, (el) => drawnFoldBody(el, new Set(['queued:q1']))), 'one opened for this panel\'s reader').toBe(true)
    openTurnFold(turnFoldKey('t1'))
    expect(drawsRow(folds, rows, (el) => drawnFoldBody(el, null)), 'one opened for the page').toBe(true)
    expect(drawsRow(folds, rows), 'not looked into unless told').toBe(false)
    expect(drawsRow([h('div', { key: 'a', ref: createRowPresence().ref })], rows), 'another store\'s row').toBe(false)
    expect(drawsRow(null, rows)).toBe(false)
  })

  it('keeps count under StrictMode, which attaches every ref twice', async () => {
    const { rows } = counted()
    const strict = (children?: ReactNode) => h(StrictMode, null, h(Chat, { rows }, children))
    await draw(strict(barRows(rows, 3)))
    expect(overBars()).toBe(true)
    await draw(strict([FOLDS[0]!.wrap(rows)]))
    expect(overBars()).toBe(false)
    expect(rows.any()).toBe(false)
    await click(host.querySelector('.process-fold .tool-run-toggle')!)
    expect(overBars()).toBe(true)
    await click(host.querySelector('.process-fold .tool-run-toggle')!)
    expect(overBars()).toBe(false)
    expect(rows.any()).toBe(false)
  })

  it('lets go of every row when the chat goes', async () => {
    const { rows } = counted()
    await draw(h(Chat, { rows }, barRows(rows, 5)))
    expect(rows.any()).toBe(true)
    await draw(null)
    expect(rows.any()).toBe(false)
  })

  for (const fold of FOLDS) {
    it(`a shut fold holds no row; open it and shut it again: ${fold.name}`, async () => {
      const { rows, told } = counted()
      await draw(h(Chat, { rows }, [fold.wrap(rows)]))
      const toggle = host.querySelector('.process-fold .tool-run-toggle')!
      expect(pageHasBarRow(), 'shut: its rows are not drawn').toBe(false)
      expect(overBars()).toBe(false)
      expect(told()).toBe(0)
      for (let round = 1; round <= 2; round++) {
        await click(toggle)
        expect(pageHasBarRow(), 'open').toBe(true)
        expect(overBars()).toBe(true)
        expect(told()).toBe(LISTENERS * (round * 2 - 1))
        await click(toggle)
        expect(pageHasBarRow(), 'shut again').toBe(false)
        expect(overBars()).toBe(false)
        expect(told()).toBe(LISTENERS * round * 2)
      }
    })
  }

  it('a random walk of rows and folds never parts the class from the page', async () => {
    // A fixed seed: the same walk every run. Whole 32-bit steps (Math.imul): a product kept as a
    // double drops its low bits, and every draw would be even.
    let seed = 20261219
    const rand = (n: number) => {
      seed = (seed + 0x6d2b79f5) | 0
      let t = Math.imul(seed ^ (seed >>> 15), 1 | seed)
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
      return ((t ^ (t >>> 14)) >>> 0) % n
    }
    const { rows } = counted()
    let plain = 0
    let bars: string[] = []
    let next = 0
    const moves = [0, 0, 0, 0, 0, 0]
    let flips = 0
    let was = false
    const page = () => h(Chat, { rows }, [
      ...Array.from({ length: plain }, (_, i) => h('div', { key: `p${i}`, className: 'session-msg-bare' })),
      ...bars.map((id) => barRow(rows, id)),
      ...FOLDS.map((f) => f.wrap(rows)),
    ])
    await draw(page())
    for (let step = 0; step < 400; step++) {
      const move = rand(6)
      moves[move]!++
      if (move === 0) bars = [...bars, `w${next++}`]
      else if (move === 1 && bars.length > 0) { const gone = rand(bars.length); bars = bars.filter((_, i) => i !== gone) }
      else if (move === 2) plain = rand(4)
      else if (move === 3) bars = []
      if (move <= 3) await draw(page())
      else await click(host.querySelectorAll('.process-fold .tool-run-toggle')[rand(FOLDS.length)]!)
      expect(overBars(), `step ${step}, move ${move}`).toBe(pageHasBarRow())
      if (overBars() !== was) { flips++; was = !was }
    }
    // The walk is one that can find something: every move was made, and the answer changed often.
    expect(Math.min(...moves), `moves made: ${moves.join(' ')}`).toBeGreaterThan(20)
    expect(flips, 'times the class came or went').toBeGreaterThan(20)
  })
})

describe('the timeline looks at its rows only for an answer that is read', () => {
  /** A list that counts every look at it (its length, its rows, its methods) and says which rows were looked at. */
  function watched(list: ReactNode[]): { list: ReactNode[]; looks: () => number; rowsSeen: () => number[] } {
    let looks = 0
    const seen: number[] = []
    const proxy = new Proxy(list, {
      get(target, key, receiver) {
        looks++
        if (typeof key === 'string' && /^\d+$/.test(key)) seen.push(Number(key))
        return Reflect.get(target, key, receiver)
      },
    })
    return { list: proxy, looks: () => looks, rowsSeen: () => seen }
  }
  let answer = { drawn: false, coming: false }
  let intoAsked = 0
  /** The timeline's question, asked at each render as the timeline asks it. */
  function Asks({ rows, list, read, made }: { rows: RowPresence; list: ReactNode[]; read: boolean; made: number }) {
    answer = useRowsDrawn(rows, list, { read, made, into: (el) => { intoAsked++; return drawnFoldBody(el, null) } })
    return null
  }
  const plain = (n: number, from = 0): ReactNode[] => Array.from({ length: n }, (_, i) => h('div', { key: `p${from + i}`, className: 'session-msg-bare' }))
  const ask = async (rows: RowPresence, list: ReactNode[], read: boolean, made: number) => {
    const w = watched(list)
    intoAsked = 0
    await draw(h(Asks, { rows, list: w.list, read, made }))
    return w
  }

  it('not at all where no outline box is drawn: the split\'s left half, the question map in its corner, nothing pinned', async () => {
    const rows = createRowPresence()
    openTurnFold(turnFoldKey('k1'))
    const w = await ask(rows, [...plain(40), ...barRows(rows, 3), FOLDS[0]!.wrap(rows)], false, 5)
    expect(answer).toEqual({ drawn: false, coming: false })
    expect(w.looks(), 'looks at the list').toBe(0)
    expect(intoAsked).toBe(0)
  })

  it('not at all where no row was handed the bar: a stack page, a chat without questions', async () => {
    const rows = createRowPresence()
    const w = await ask(rows, plain(200), true, 0)
    expect(answer).toEqual({ drawn: false, coming: false })
    expect(w.looks(), 'looks at the list').toBe(0)
  })

  it('a list whose rows did not change costs the one row found before; a changed one is walked again', async () => {
    const rows = createRowPresence()
    const page = () => [...plain(50), barRow(rows, 'r1'), ...plain(10, 50)]
    const first = await ask(rows, page(), true, 1)
    expect(answer.drawn).toBe(true)
    expect(first.rowsSeen(), 'walked up to the row').toEqual(Array.from({ length: 51 }, (_, i) => i))
    // The reply goes on: the same rows, built again, a word longer.
    for (let again = 0; again < 3; again++) {
      const next = await ask(rows, [...page(), ...plain(again + 1, 60)], true, 1)
      expect(answer.drawn).toBe(true)
      expect(next.rowsSeen(), 'only the row it was found at').toEqual([50])
    }
    // Rows loaded above it: found again, by a walk.
    const moved = await ask(rows, [...plain(5, 100), ...page()], true, 1)
    expect(answer.drawn).toBe(true)
    expect(moved.rowsSeen()).toEqual([50, ...Array.from({ length: 56 }, (_, i) => i)])
    const kept = await ask(rows, [...plain(5, 100), ...page()], true, 1)
    expect(kept.rowsSeen()).toEqual([55])
    // The row gone: the whole list says no.
    const gone = await ask(rows, plain(61), true, 1)
    expect(answer).toEqual({ drawn: false, coming: false })
    expect(gone.rowsSeen().length).toBeGreaterThanOrEqual(61)
  })

  it('looks into the open folds only in the render that brings the outline\'s box', async () => {
    const rows = createRowPresence()
    openTurnFold(turnFoldKey('k1'))
    const page = () => [...plain(3), FOLDS[0]!.wrap(rows)]
    await ask(rows, page(), true, 1)
    expect(answer, 'the box comes with this render').toEqual({ drawn: false, coming: true })
    expect(intoAsked).toBeGreaterThan(0)
    await ask(rows, page(), true, 1)
    expect(answer, 'the box was there: the rows\' refs say from here on').toEqual({ drawn: false, coming: false })
    expect(intoAsked).toBe(0)
    // The box goes (the last pin removed) and comes back.
    await ask(rows, page(), false, 1)
    expect(intoAsked).toBe(0)
    await ask(rows, page(), true, 1)
    expect(answer).toEqual({ drawn: false, coming: true })
  })
})

describe('every row that wears the bar carries the ref', () => {
  const files = (dir: string): string[] => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name)
    return e.isDirectory() ? files(p) : /\.tsx?$/.test(e.name) ? [p] : []
  })
  // The class written as a class (a selector names it with its dot).
  const WRITTEN = /(?<![.\w-])session-msg--threaded(?![\w-])/g
  const writers = files(path.join(ROOT, 'web/src')).flatMap((f) => {
    const text = fs.readFileSync(f, 'utf8')
    return [...text.matchAll(WRITTEN)].map((m) => ({ file: path.relative(ROOT, f), at: m.index!, text }))
  })

  it('one place writes the class', () => {
    expect(writers.map((w) => w.file)).toEqual(['web/src/components/sessions/SessionChatHistory.tsx'])
  })

  it('and gives the row the ref in the same props', () => {
    for (const w of writers) {
      const props = w.text.slice(w.text.indexOf('{', w.text.lastIndexOf('return', w.at)), w.text.indexOf('};', w.at))
      expect(props, `${w.file}: a row with the class and no ref is in the page and unknown to the outline`).toMatch(/\bref: barRows\.ref\b/)
    }
  })

  it('and the timeline hands the outline the rows and what it draws', () => {
    const history = fs.readFileSync(path.join(ROOT, 'web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')
    // Read only where an outline's box is drawn: the corner's own three conditions.
    expect(history).toMatch(/const outlineBox = !leftHalf && !\(threadMap\.shape && mapCounts\) && outlineDraws\(tocEntries, pagePins\.other\);/)
    expect(history, 'the corner draws by the same conditions').toMatch(/\{leftHalf \? null : threadMap\.shape && mapCounts \? \(\s*<ThreadMap\b/)
    // Both rows that draw their children only while open (TurnFolds ProcessFoldRow, StepRows FoldedWordsRow).
    expect(history).toMatch(/const \{ drawn: barRowDrawn, coming: barRowComing \} = useRowsDrawn\(barRows, bodyRows, \{\s*read: outlineBox,\s*made: barRowsMade\.current,\s*into: \(el\) => drawnFoldBody\(el, readerOpened\) \?\? drawnWordsBody\(el, readerOpened\),\s*\}\);/)
    // Counted from nothing at each render, where the bar is handed: after the stack page's return, which hands none.
    expect(history).toMatch(/const barRowsMade = useRef\(0\);\s*barRowsMade\.current = 0;/)
    const writer = history.slice(history.indexOf('const threadWrapperProps = useLeanCallback('))
    expect(writer.slice(0, writer.indexOf('}, ['))).toMatch(/if \(stackMode\) \{[\s\S]*?: base;\s*\}\s*if \(!info \|\| info\.depth < 1\) return base;\s*barRowsMade\.current \+= 1;\s*return \{/)
    const outline = /<SessionPinnedToc\b[\s\S]*?\/>/.exec(history)?.[0] ?? ''
    expect(outline).toMatch(/\bbarRows=\{barRows\}/)
    // Or held above the rows drawn so far (tests/web/chat-rest-look-older-rows.test.ts).
    expect(outline).toMatch(/\bbarRowDrawn=\{barRowDrawn \|\| barRowAbove\}/)
    expect(outline).toMatch(/\bbarRowComing=\{barRowComing\}/)
  })

  it('and the stylesheet still has the rules of the class the outline wears', () => {
    // Without them the bars run through the rail again, and nothing else here would say so.
    const css = fs.readFileSync(path.join(ROOT, 'web/src/styles/thread-stack-page.css'), 'utf8').replace(/\/\*[\s\S]*?\*\//g, '')
    const rules = [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].flatMap((m) => m[1]!.split(',').map((sel) => ({ sel: sel.trim().replace(/\s+/g, ' '), body: m[2]!.replace(/\s+/g, ' ').trim() })))
    const body = (sel: string) => rules.find((r) => r.sel === sel)?.body ?? '(no such rule)'
    expect(body('.session-toc.is-over-bars .session-toc-rail')).toMatch(/opacity: 1; background: var\(--bg\);/)
    expect(body('.session-toc.is-over-bars .session-toc-rail .session-toc-tick')).toBe('opacity: 0.55;')
    expect(body('.session-history .session-toc.is-over-bars:hover .session-toc-rail')).toBe('opacity: 0;')
    expect(body('.session-history .session-toc.is-over-bars.is-open .session-toc-rail')).toBe('opacity: 0;')
    // And the outline writes that very class.
    const toc = fs.readFileSync(path.join(ROOT, 'web/src/components/sessions/SessionPinnedToc.tsx'), 'utf8')
    expect(toc).toMatch(/className=\{`session-toc\$\{barRowDrawn \|\| barRowInPage \? ' is-over-bars' : ''\}/)
  })
})
