/**
 * A scroll the page makes of one box has only the keepers of that box, and of the boxes around it,
 * keep in their next commit (web/src/hooks/useScrollAnchor.ts, web/src/utils/programmatic-scroll.ts).
 *
 * The mark of such a scroll was counted page-wide, so one keeper putting its own row back made every
 * other keeper on the page keep in its next commit, and that keep's first read laid the whole page
 * out inside the commit. On Home (2026-12-19, CI, tests/e2e/browser/home-task-push-reads.ts): the home
 * list put the row it held back after a push renamed a row above it; the keeper of a pinned tier's
 * list, drawn inside the home list by a child component (so its layout effect runs first), saw that
 * mark in the next push's commit and read its scroll there, `scrollTop div.todo-pinned-list-scroll`,
 * a list that cannot even scroll in that view.
 *
 * Mounted for real (linkedom + the web app's own React), as Home mounts them: the keeper of the box
 * around in the owner, the keeper of the box inside in a child component, both with the same rows
 * selector. Every layout read is counted, named by its box or its row.
 *
 * What a keeper holds is a row's place in its own box (the row's top less the box's top) and its own
 * box's scroll, so a scroll of the box around it changes neither: the last case checks that with a
 * list inside that scrolls and holds a row (a tier's own view, Recent with a height set).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const ROWS = '.row'
const ROW = 300
/** Each box's view height by its name; a box with none does not scroll (it is as tall as its rows). */
const VIEW = new Map<string, number>()
/** Each row's height by its key, each box's scroll by its name, the layout reads counted. */
const H = new Map<string, number>()
const S = new Map<string, number>()
const reads: string[] = []

let win: Window & typeof globalThis

const nameOf = (el: Element) => el.getAttribute('data-box')
const isBox = (el: Element) => el.hasAttribute('data-box')
/** A box's own height in the box around it: its view, or all of its rows when it does not scroll. */
const heightOf = (el: Element): number => (isBox(el) ? VIEW.get(nameOf(el)!) ?? totalOf(el) : el.matches(ROWS) ? H.get(el.getAttribute('data-k')!) ?? ROW : 0)
const totalOf = (box: Element): number => Array.from(box.children).reduce((n, c) => n + heightOf(c), 0)
const maxOf = (box: Element) => (VIEW.has(nameOf(box)!) ? Math.max(0, totalOf(box) - VIEW.get(nameOf(box)!)!) : 0)
const scrollOf = (box: Element) => S.get(nameOf(box)!) ?? 0
/** Where an element's top is in the window: its place in the box around it, less that box's scroll. */
const topOf = (el: Element): number => {
  const around = el.parentElement?.closest('[data-box]')
  if (!around) return 0
  let top = topOf(around) - scrollOf(around)
  for (const c of Array.from(around.children)) { if (c === el || c.contains(el)) break; top += heightOf(c) }
  return top
}

/** The DOM's order of two nodes (what linkedom's own gets wrong across depths). */
function position(a: Node, b: Node): number {
  if (a === b) return 0
  const chain = (n: Node) => { const c: Node[] = []; for (let x: Node | null = n; x; x = x.parentNode) c.unshift(x); return c }
  const ca = chain(a)
  const cb = chain(b)
  if (ca[0] !== cb[0]) return 1 | 32 | 4
  let i = 0
  while (i < ca.length && i < cb.length && ca[i] === cb[i]) i++
  if (i === ca.length) return 4 | 16
  if (i === cb.length) return 2 | 8
  const kids = Array.from(ca[i - 1]!.childNodes)
  return kids.indexOf(ca[i] as ChildNode) < kids.indexOf(cb[i] as ChildNode) ? 4 : 2
}

// The document, then the app's modules, while the file is collected: a cold import inside a
// beforeAll races the hook's limit on a loaded host (before-all-cold-import-ratchet.test.ts).
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  win = dom.window as unknown as Window & typeof globalThis
  for (const k of ['Node', 'Element', 'HTMLElement', 'Event', 'MutationObserver']) g[k] = (dom.window as unknown as Record<string, unknown>)[k]
  for (const [k, v] of [['DOCUMENT_POSITION_DISCONNECTED', 1], ['DOCUMENT_POSITION_PRECEDING', 2], ['DOCUMENT_POSITION_FOLLOWING', 4], ['DOCUMENT_POSITION_CONTAINS', 8], ['DOCUMENT_POSITION_CONTAINED_BY', 16]] as const) {
    if ((g.Node as Record<string, unknown>)[k] === undefined) Object.defineProperty(g.Node, k, { value: v })
  }
  ;(g.Node as { prototype: { compareDocumentPosition: (o: Node) => number } }).prototype.compareDocumentPosition = function (this: Node, other: Node) { return position(this, other) }
  const who = (el: Element) => nameOf(el) ?? el.getAttribute('data-k') ?? el.tagName
  const count = (what: string, el: Element) => { reads.push(`${what} ${who(el)}`) }
  g.getComputedStyle = (el: Element) => { count('getComputedStyle', el); return { paddingTop: '0px', paddingBottom: '0px', scrollPaddingTop: '0px', translate: 'none', overflowY: 'auto', position: 'static' } }
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = () => 0
  g.cancelAnimationFrame = () => {}
  const proto = (dom.window as unknown as { HTMLElement: { prototype: object } }).HTMLElement.prototype
  Object.defineProperty(proto, 'scrollTop', {
    configurable: true,
    get(this: HTMLElement) { count('scrollTop', this); return isBox(this) ? scrollOf(this) : 0 },
    // A write is counted too: it lays the page out as a read does (to clamp it).
    set(this: HTMLElement, v: number) { count('scrollTop=', this); if (isBox(this)) S.set(nameOf(this)!, Math.max(0, Math.min(maxOf(this), v))) },
  })
  Object.defineProperty(proto, 'scrollHeight', { configurable: true, get(this: HTMLElement) { count('scrollHeight', this); return isBox(this) ? Math.max(heightOf(this), totalOf(this)) : 0 } })
  Object.defineProperty(proto, 'clientHeight', { configurable: true, get(this: HTMLElement) { count('clientHeight', this); return isBox(this) ? heightOf(this) : 0 } })
  for (const k of ['offsetTop', 'offsetHeight', 'offsetWidth', 'clientWidth', 'scrollLeft']) {
    Object.defineProperty(proto, k, { configurable: true, get(this: HTMLElement) { count(k, this); return k === 'offsetHeight' ? heightOf(this) : 0 } })
  }
  Object.assign(proto, {
    getBoundingClientRect(this: HTMLElement) {
      count('getBoundingClientRect', this)
      const top = topOf(this)
      const height = heightOf(this)
      return { top, bottom: top + height, left: 0, right: 400, width: 400, height, x: 0, y: top }
    },
    getClientRects(this: HTMLElement) { count('getClientRects', this); return this.isConnected ? [{}] : [] },
  })
}
const { useScrollAnchor } = await import('../../web/src/hooks/useScrollAnchor')
const { markProgrammaticScroll } = await import('../../web/src/utils/programmatic-scroll')
const { SCROLL_INPUT_MS } = await import('../../web/src/hooks/scroll-anchor-changes')

/** The page's clock, moved on by hand: a scroll is past once SCROLL_INPUT_MS have gone by. */
const clock = { skew: 0 }
const real = performance.now.bind(performance)
vi.spyOn(performance, 'now').mockImplementation(() => real() + clock.skew)

let mounted: { unmount: () => void } | null = null
afterEach(async () => {
  await act(async () => { mounted?.unmount() })
  mounted = null
  while (document.body.firstChild) document.body.firstChild.remove()
})

/** What one commit draws: each list's row keys in order, and what each row shows (a row drawn anew). */
interface Draw { inside: string[]; around: string[]; beside: string[]; shows: Record<string, string> }

/**
 * Home's shape: the box around (900 px of view, its keeper in the owner) holds the list inside (its
 * keeper in a child component, its rows the first rows of the box around) and then 30 rows of its own;
 * a third box beside them has its own keeper in another child. `insideView`: the list inside scrolls
 * in a view of that height (none: it is as tall as its rows, as a tier is in the stacked view).
 */
async function page(opts: { insideView?: number; insideRows?: number } = {}) {
  H.clear(); S.clear(); VIEW.clear()
  VIEW.set('around', 900)
  VIEW.set('beside', 900)
  if (opts.insideView) VIEW.set('inside', opts.insideView)
  const draw: Draw = {
    inside: Array.from({ length: opts.insideRows ?? 3 }, (_, i) => `i${i}`),
    around: Array.from({ length: 30 }, (_, i) => `a${i}`),
    beside: Array.from({ length: 30 }, (_, i) => `b${i}`),
    shows: {},
  }
  const rowsOf = (keys: string[], shows: Record<string, string>) => keys.map((k) => createElement('div', { key: k, className: 'row', 'data-k': k, 'data-shows': shows[k] ?? '' }, createElement('span', null, k)))
  function Inside(props: { name: string; keys: string[]; shows: Record<string, string> }) {
    const ref = useRef<HTMLElement | null>(null)
    useScrollAnchor(ref, ROWS)
    return createElement('div', { ref, 'data-box': props.name }, ...rowsOf(props.keys, props.shows))
  }
  // `n`: a new render of the owner each commit, its child components drawn again with it.
  function Owner(props: { draw: Draw; n: number }) {
    const ref = useRef<HTMLElement | null>(null)
    useScrollAnchor(ref, ROWS)
    return createElement('div', null,
      createElement('div', { ref, 'data-box': 'around' },
        createElement(Inside, { key: 'inside', name: 'inside', keys: props.draw.inside, shows: props.draw.shows }),
        ...rowsOf(props.draw.around, props.draw.shows)),
      createElement(Inside, { name: 'beside', keys: props.draw.beside, shows: props.draw.shows }))
  }
  const host = document.createElement('div')
  document.body.appendChild(host)
  const root = createRoot(host)
  mounted = root
  let n = 0
  const render = () => act(async () => { root.render(createElement(Owner, { draw: { inside: [...draw.inside], around: [...draw.around], beside: [...draw.beside], shows: { ...draw.shows } }, n: n++ })) })
  await render()
  const box = (name: string) => host.querySelector(`[data-box="${name}"]`) as HTMLElement
  const row = (k: string) => host.querySelector(`[data-k="${k}"]`) as HTMLElement
  /** A row's top in its own box's view. */
  const placeOf = (k: string) => topOf(row(k)) - topOf(row(k).parentElement!.closest('[data-box]')!)
  /** His own scroll of a box to `at`, with its event; past by the next commit. */
  const scrollTo = (name: string, at: number) => { S.set(name, at); box(name).dispatchEvent(new win.Event('scroll')); clock.skew += SCROLL_INPUT_MS }
  /** One commit of the owner, `change` making what it draws; the layout reads made in it. */
  const commit = async (change: (d: Draw) => void = () => {}) => {
    change(draw)
    reads.length = 0
    await render()
    return [...reads]
  }
  const of = (name: string, all: string[]) => all.filter((r) => r.endsWith(` ${name}`))
  return { box, row, placeOf, scrollTo, commit, of }
}

describe('the keeper of the box around puts its row back: a scroll the page made of that box', () => {
  it('the keeper of a list inside it, which holds nothing, reads nothing in the next commit', async () => {
    const p = await page()
    // The home list scrolled, a row of its own held at the top of its view (the tier's 3 rows above).
    p.scrollTo('around', 3 * ROW + 10 * ROW)
    expect(await p.commit(), 'a commit that changed nothing: no keeper reads').toEqual([])
    // A push renames a row above the one held, which grows: its keeper puts the row back.
    const first = await p.commit((d) => { d.shows.a3 = 'renamed'; H.set('a3', ROW + 200) })
    expect(S.get('around'), 'the box around moved by what grew').toBe(13 * ROW + 200)
    expect(p.placeOf('a10'), 'the row held where it was').toBe(0)
    expect(p.of('inside', first), 'the list inside read nothing in that commit').toEqual([])
    // The correction's own scroll event, a frame later.
    p.box('around').dispatchEvent(new win.Event('scroll'))
    // The next push, a row below the one held: nothing can have moved any row held.
    expect(await p.commit((d) => { d.shows.a20 = 'renamed' }), 'the next commit: no keeper reads, the list inside included').toEqual([])
    // And one above it again: the box around reads, as it owes; the list inside still does not.
    const again = await p.commit((d) => { d.shows.a3 = 'renamed twice'; H.set('a3', ROW) })
    expect(S.get('around')).toBe(13 * ROW)
    expect(again.length, 'the box around kept').toBeGreaterThan(0)
    expect(p.of('inside', again), 'the list inside read nothing').toEqual([])
    expect(again[0], 'the first read of that commit is the box around\'s own, of a row it holds by').toMatch(/^getClientRects a\d+$/)
  })

  it('the keeper of a box beside it reads nothing in the next commit', async () => {
    const p = await page()
    p.scrollTo('around', 13 * ROW)
    p.scrollTo('beside', 5 * ROW)
    await p.commit((d) => { d.shows.a3 = 'renamed'; H.set('a3', ROW + 200) })
    expect(S.get('around')).toBe(13 * ROW + 200)
    p.box('around').dispatchEvent(new win.Event('scroll'))
    expect(await p.commit((d) => { d.shows.a20 = 'renamed'; d.shows.b20 = 'renamed' }), 'rows below the ones held in both boxes').toEqual([])
    expect(p.placeOf('b5'), 'the row the box beside holds, where it was').toBe(0)
  })
})

describe('a scroll the page made that can move a row a keeper holds still has it keep in its next commit', () => {
  it('of its own box', async () => {
    const p = await page()
    p.scrollTo('around', 13 * ROW)
    markProgrammaticScroll(p.box('around'))
    const made = await p.commit()
    expect(p.of('around', made).length + made.filter((r) => /^getClientRects a\d+$/.test(r)).length, 'the box around kept').toBeGreaterThan(0)
    expect(p.of('inside', made), 'the list inside read nothing').toEqual([])
    expect(p.of('beside', made), 'the box beside read nothing').toEqual([])
  })

  it('of a box inside it: a row it holds may be one of that box\'s', async () => {
    const p = await page({ insideView: 600, insideRows: 20 })
    p.scrollTo('around', 100)
    markProgrammaticScroll(p.box('inside'))
    const made = await p.commit()
    expect(made.filter((r) => r === 'scrollTop inside' || r.startsWith('getClientRects i')).length, 'the list inside kept').toBeGreaterThan(0)
    expect(made.filter((r) => r.endsWith(' around')).length, 'the box around kept').toBeGreaterThan(0)
    expect(p.of('beside', made), 'the box beside read nothing').toEqual([])
  })

  it('of every box around a row (a scrollIntoView of it), marked with the row: the list it is in and the box around that', async () => {
    const p = await page()
    markProgrammaticScroll(p.row('i1'))
    const made = await p.commit()
    for (const name of ['around', 'inside']) expect(p.of(name, made), `${name} kept`).toContain(`scrollTop ${name}`)
    expect(p.of('beside', made), 'the box beside read nothing').toEqual([])
  })
})

describe('a list inside that scrolls and holds a row, the box around it scrolled by the page', () => {
  it('skips that commit, and a row then added above the row it holds moves its scroll by that row\'s height, no more and no less', async () => {
    const p = await page({ insideView: 600, insideRows: 20 })
    p.scrollTo('inside', 5 * ROW)
    expect(await p.commit(), 'the row held: a commit that changed nothing reads nothing').toEqual([])
    expect(p.placeOf('i5')).toBe(0)
    // The page scrolls the box around (a located task brought into view): the list inside and its
    // rows move in the window together, the row's place in its own box unchanged.
    const before = topOf(p.row('i5'))
    markProgrammaticScroll(p.box('around'))
    S.set('around', 120)
    expect(topOf(p.row('i5')), 'the row moved in the window with its box').toBe(before - 120)
    expect(p.placeOf('i5'), 'and not in its box').toBe(0)
    // The box around keeps (its own scroll moved), and reads rows of the list inside as rows of its
    // own. A keep of the list inside reads its own box (its edge, its scroll): none is made.
    const skipped = await p.commit()
    expect(p.of('around', skipped).length, 'the box around kept').toBeGreaterThan(0)
    expect(p.of('inside', skipped), 'the list inside did not keep: nothing of its box read').toEqual([])
    p.box('around').dispatchEvent(new win.Event('scroll'))
    clock.skew += SCROLL_INPUT_MS
    // A row lands above the row it holds.
    await p.commit((d) => { d.inside.unshift('new') })
    expect(S.get('inside'), 'its scroll moved by the new row\'s height exactly').toBe(5 * ROW + ROW)
    expect(p.placeOf('i5'), 'the row held where it was in its box').toBe(0)
    expect(S.get('around'), 'the box around left where the page put it').toBe(120)
    // And one of another height, after the box around is scrolled again.
    markProgrammaticScroll(p.box('around'))
    S.set('around', 40)
    H.set('taller', ROW + 77)
    await p.commit((d) => { d.inside.splice(2, 0, 'taller') })
    expect(S.get('inside')).toBe(6 * ROW + ROW + 77)
    expect(p.placeOf('i5')).toBe(0)
    expect(S.get('around')).toBe(40)
  })
})
