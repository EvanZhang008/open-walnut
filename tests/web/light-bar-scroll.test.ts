/**
 * What the lighter bar does a frame after each scroll (useLightBar.ts read): as much for 200 cards as for 20. Which answers wait
 * for him changes with what the list draws, never with a scroll, so they are found once and kept (light-bar-land.ts keepWalks);
 * a scroll reads where a few of them stand. Counted in looks at the page, never in milliseconds: a busy machine changes those.
 *
 * And what is kept is never old: whatever the list draws next, the arrows, "2 of 5" and where a press goes are as if every card
 * had been looked through again.
 *
 * Real React and the real hook on a DOM whose boxes stand as in one column: `data-h` is the height of a leaf. Invented cards.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { act, createElement } from '../../web/node_modules/react/index.js'

const dom = parseHTML('<!DOCTYPE html><html><body></body></html>'), { document } = dom
/** The looks at the page since the last reset: searches of a part of it, and places measured. */
const looks = { finds: 0, places: 0 }
const kept = new Map<string, string>(), frames = new Map<number, () => void>()
let frameId = 0
for (const [k, v] of Object.entries({
  window: dom.window, document, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement, Node: dom.window.Node, MutationObserver: dom.window.MutationObserver, CustomEvent: dom.window.CustomEvent,
  IS_REACT_ACT_ENVIRONMENT: true, ResizeObserver: undefined,
  localStorage: { get length() { return kept.size }, key: (i: number) => [...kept.keys()][i] ?? null, getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, x: string) => { kept.set(k, x) }, removeItem: (k: string) => { kept.delete(k) } },
  requestAnimationFrame: (cb: () => void) => { frames.set(++frameId, cb); return frameId }, cancelAnimationFrame: (id: number) => { frames.delete(id) },
})) vi.stubGlobal(k, v)
const styleOf = (el: Element) => ({ overflowX: 'visible', overflowY: el.id === 'box' ? 'auto' : 'visible', position: 'static', contain: 'none', willChange: 'auto', scrollPaddingTop: '0', paddingTop: '0' })
vi.stubGlobal('getComputedStyle', styleOf)
;(dom.window as unknown as { getComputedStyle: unknown }).getComputedStyle = styleOf

const VIEW = 800, BAR = 40
Object.assign(dom.window, { innerWidth: 1000, innerHeight: VIEW })
Object.assign(dom.window.Node, { DOCUMENT_POSITION_FOLLOWING: 4 })
const box = () => document.getElementById('box') as unknown as HTMLElement, list = () => document.getElementById('list') as unknown as HTMLElement
/** Where every box of the page stands before any scroll: one column under the bar. Worked out once for each thing drawn. */
let laid: Map<Element, { top: number; height: number }> | null = null
const layOut = () => {
  const at = new Map<Element, { top: number; height: number }>()
  const put = (el: Element, top: number): number => {
    if (el.hasAttribute('hidden')) return 0
    let height = Number(el.getAttribute('data-h') ?? 0)
    for (const child of Array.from(el.children)) height += put(child, top + height)
    at.set(el, { top, height })
    return height
  }
  put(list(), 0)
  return at
}
type Proto = Record<string, (...a: unknown[]) => unknown>
const proto = dom.window.HTMLElement.prototype as unknown as Proto
const find = (proto.querySelectorAll)!
/** `el` and what holds it, the page first. */
const lineage = (el: Element | null): Element[] => (el ? [...lineage(el.parentElement), el] : [])
Object.assign(proto, {
  // As the engine says it: linkedom compares the depth of two nodes of different parents, not their place.
  compareDocumentPosition(this: Element, other: Element) {
    if (this === other) return 0
    const a = lineage(this), b = lineage(other), at = a.findIndex((x, i) => x !== b[i])
    if (at < 0) return 20
    if (!b[at]) return 10
    const among = Array.from(b[at]!.parentElement?.children ?? [])
    return among.indexOf(a[at]!) < among.indexOf(b[at]!) ? 4 : 2
  },
  querySelectorAll(this: Element, ...a: unknown[]) { looks.finds += 1; return find.apply(this, a) },
  getBoundingClientRect(this: Element) {
    looks.places += 1
    const stands = this.id === 'box' ? { top: 0, height: VIEW } : this.id === 'bar' ? { top: 0, height: BAR } : (laid ??= layOut()).get(this)
    // A box that is not drawn (inside a hidden one) stands nowhere: all zero, as the engine says it.
    const top = !stands ? 0 : this.closest('#box > #list') && this.id !== 'bar' ? stands.top - box().scrollTop : stands.top, height = stands?.height ?? 0, width = stands ? 1000 : 0
    return { top, height, bottom: top + height, left: 0, right: width, width, x: 0, y: top }
  },
})
Object.defineProperties(proto, { scrollHeight: { configurable: true, get(this: Element) { return this.id === 'box' ? 1e6 : 0 } }, clientHeight: { configurable: true, get() { return 0 } }, offsetHeight: { configurable: true, get(this: Element) { return this.id === 'bar' ? BAR : 0 } } })

const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { useLightBar } = await import('../../web/src/components/org/useLightBar')
const { SIGHT } = await import('@/components/org/had-on-screen')
type Bar = ReturnType<typeof useLightBar>
type Light = NonNullable<Parameters<typeof useLightBar>[0]>
type Kind = 'read' | 'decide'

const el = (html: string): HTMLElement => { const x = document.createElement('div'); x.innerHTML = html; return x.firstElementChild as unknown as HTMLElement }
const answer = (id: string, kind: Kind, h = 120) => `<div class="org-request-response" id="${id}" data-each="${kind}" data-needs-him=""><i data-h="${h}"></i></div>`
/** A card: its head, its answers (`r`, `d`: to read, to decide), and what of it he has dealt with. */
const card = (id: string, holds = 'r', rest = 60) => el(`<div class="org-thread thread-light" data-sweep-frame="" data-thread-id="${id}"><i data-h="20"></i>${[...holds].map((x, i) => answer(`${id}-${i}`, x === 'd' ? 'decide' : 'read')).join('')}<i data-h="${rest}"></i></div>`)
const folded = (id: string) => el(`<div class="org-thread-folded" data-thread-id="${id}"><i data-h="30"></i></div>`)
const $ = (id: string) => document.getElementById(id) as unknown as HTMLElement
const cardOf = (id: string) => [...list().children].find((x) => x.getAttribute('data-thread-id') === id) as HTMLElement

let bar: Bar, root: { render: (n: unknown) => void; unmount: () => void }
/** Where the last press went: the card, and the answer of it (null: none is drawn). */
let went: { card: string; to: HTMLElement | null } | null = null
/** A press scrolls to its answer and marks it, as the sweep's jump does; false: it is only noted. */
let lands = false
const listRef = { current: null as HTMLElement | null }
const go: Light['go'] = (id, on) => {
  const to = on!.find()
  went = { card: id, to }
  if (lands && to) { box().scrollTop = to.getBoundingClientRect().top + box().scrollTop - BAR - 60; on!.landed(to) }
}
const Probe = ({ light }: { light: Light }) => { bar = useLightBar(light); return null }
const lightOf = (needs: string[], decisions: string[] = []): Light => ({ sweep: { count: { recent: [], older: [], decisions, needs }, order: needs }, rows: [], stays: new Map() as never, now: 0, root: listRef, go })
const say = (light: Light) => act(async () => { root.render(createElement(Probe, { light })) })
/** Everything waiting for a frame runs. */
const frame = () => act(async () => { const now = [...frames.values()]; frames.clear(); for (const f of now) f() })
const scroll = async (y: number) => { box().scrollTop = y; box().dispatchEvent(new dom.window.Event('scroll') as never); await frame() }
/** The page draws something else, by no render of the bar: it hears of it by itself. */
const draws = (what: () => void) => { what(); laid = null }
const show = async (cards: HTMLElement[], light: Light) => { draws(() => list().append(...cards)); await say(light); await frame() }
const next = async (kind: Kind) => { went = null; await act(async () => { bar.next(kind) }); return went as { card: string; to: HTMLElement | null } | null }

beforeEach(() => {
  document.body.innerHTML = '<div id="box"><section id="list" data-sweep-list=""><div id="bar" class="thread-list-bar" data-testid="thread-list-bar" data-thread-list-bar="" data-h="40"></div></section></div><div id="app"></div>'
  laid = null; listRef.current = list(); lands = false; frames.clear()
  box().scrollTop = 0
  SIGHT.every = 0 // each scroll here is looked at; the pace has its own test
  root = createRoot(document.getElementById('app') as never) as never
})
afterEach(async () => { await act(async () => { root.unmount() }) })

describe('a scroll does as much for many cards as for few', () => {
  /** One card in three asks him too. The looks at the page of each of 40 small scrolls, from the top and near the end, and of one from the top to the end. */
  const walk = async (n: number) => {
    const ids = Array.from({ length: n }, (_, i) => `c${i}`)
    box().scrollTop = 0
    await show(ids.map((id, i) => card(id, i % 3 ? 'r' : 'rd')), lightOf(ids, ids.filter((_, i) => i % 3 === 0)))
    const end = list().getBoundingClientRect().height - VIEW, step = async (y: number) => {
      // The bar itself draws where he is as he scrolls: that is no card of the list. (By an attribute: linkedom names the list, not the bar, as what a new child came to.)
      $('bar').setAttribute('data-kind', `${y}`)
      looks.finds = looks.places = 0
      await scroll(y)
      return { ...looks }
    }
    const some = async (from: number) => { const all = []; for (let i = 1; i <= 40; i++) all.push(await step(from + i * 25)); return all }
    const top = await some(0)
    await scroll(0)
    const jump = await step(end - 1100)
    return { top, jump, end: await some(end - 1100) }
  }
  it('searches no more of the page and measures no more places', async () => {
    const few = await walk(21)
    await act(async () => { root.unmount() })
    document.getElementById('list')!.querySelectorAll('.org-thread').forEach((x: Element) => x.remove())
    root = createRoot(document.getElementById('app') as never) as never
    const many = await walk(210)
    const sum = (all: Array<typeof looks>) => ({ finds: all.reduce((n, x) => n + x.finds, 0), places: all.reduce((n, x) => n + x.places, 0) })
    expect({ top: sum(many.top), end: sum(many.end) }).toEqual({ top: sum(few.top), end: sum(few.end) })
    expect(many.jump.finds, 'the whole list in one scroll').toBe(few.jump.finds)
    expect(many.jump.places, 'the whole list in one scroll: a few places on the way, not each card').toBeLessThan(105)
  })
})

describe('how often a scroll is looked at', () => {
  it('once at its start, then no more often than its pace, and where it ended', async () => {
    const few = ['a', 'b', 'c', 'd']
    await show(few.map((id) => card(id, 'r', 400)), lightOf(few))
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
    try {
      SIGHT.every = 100
      await scroll(1)
      for (let y = 400; y <= 1700; y += 100) await scroll(y)
      expect(bar.up.read, 'frames of a scroll are not looked at one by one').toBe(false)
      vi.advanceTimersByTime(100); await frame()
      expect(bar.up.read, 'its last place is').toBe(true)
    } finally { vi.useRealTimers() }
  })
})

describe('what is kept is what the list draws now', () => {
  const FOUR = ['a', 'b', 'c', 'd']
  it('an answer that comes while he scrolls', async () => {
    await show([card('a'), card('b', '', 900), card('c', '', 900)], lightOf(['a']))
    await scroll(600)
    expect(bar.up.read, 'the only one is over what he sees').toBe(true)
    draws(() => cardOf('c').append(el(answer('new', 'read'))))
    await say(lightOf(['a', 'c']))
    await scroll(620)
    expect(bar.up.read).toBe(false)
    expect((await next('read'))?.to).toBe($('new'))
  })
  it('one that comes on a card counted already, which no count tells', async () => {
    await show([card('a'), card('b', 'r', 900), card('c', '', 900)], lightOf(['a', 'b']))
    await scroll(700)
    expect(bar.up.read).toBe(true)
    draws(() => cardOf('b').append(el(answer('late', 'read'))))
    await scroll(720)
    expect(bar.up.read).toBe(false)
    expect((await next('read'))?.to).toBe($('late'))
  })
  it('a card he acknowledged greys, then leaves', async () => {
    await show(FOUR.map((id) => card(id, 'r', 400)), lightOf(FOUR))
    await scroll(300)
    expect((await next('read'))?.to).toBe($('b-0'))
    draws(() => cardOf('b').setAttribute('data-ack-stay', ''))
    await say(lightOf(['a', 'c', 'd']))
    await scroll(310)
    expect((await next('read'))?.to).toBe($('c-0'))
    draws(() => { cardOf('b').remove(); cardOf('c').remove() })
    await say(lightOf(['a', 'd']))
    await scroll(320)
    expect((await next('read'))?.to).toBe($('d-0'))
    draws(() => cardOf('d').remove())
    await say(lightOf(['a']))
    await scroll(330)
    expect(bar.up.read, 'the one left is over what he sees').toBe(true)
  })
  it('what stops waiting for him by its own word alone', async () => {
    await show(FOUR.map((id) => card(id, 'rr', 400)), lightOf(FOUR))
    await scroll(500)
    expect((await next('read'))?.to).toBe($('b-0'))
    draws(() => $('b-0').removeAttribute('data-needs-him'))
    expect((await next('read'))?.to, 'a press, with no frame since').toBe($('b-1'))
  })
  it('his answer opens and pushes the next one down', async () => {
    await show([card('a', '', 700), card('b'), card('c')], lightOf(['b', 'c']))
    await scroll(850)
    expect((await next('read'))?.to).toBe($('c-0'))
    // Only a height changes: nothing the bar listens for.
    draws(() => cardOf('a').lastElementChild!.setAttribute('data-h', '1200'))
    await scroll(851)
    expect((await next('read'))?.to).toBe($('b-0'))
    expect(bar.up.read).toBe(false)
  })
  it('a card folds to its line, and opens', async () => {
    await show(FOUR.map((id) => card(id, 'r', 400)), lightOf(FOUR))
    await scroll(300)
    draws(() => cardOf('b').replaceWith(folded('b')))
    await scroll(310)
    expect(await next('read')).toEqual({ card: 'b', to: null })
    draws(() => cardOf('b').replaceWith(card('b', 'r', 400)))
    await scroll(300)
    expect(await next('read')).toEqual({ card: 'b', to: $('b-0') })
  })
  it('a list with none, then one', async () => {
    await show([], lightOf([]))
    await scroll(100)
    expect([bar.up, bar.turn, await next('read'), await next('decide')]).toEqual([{ decide: false, read: false, lost: false }, null, null, null])
    draws(() => list().append(card('a', 'd')))
    await say(lightOf(['a'], ['a']))
    await scroll(0)
    expect((await next('decide'))?.to).toBe($('a-0'))
  })
  it('says which one he is at after one came before it', async () => {
    lands = true
    await show(FOUR.map((id) => card(id, 'r', 400)), lightOf(FOUR))
    await next('read'); await next('read'); await frame()
    expect(bar.turn).toEqual({ kind: 'read', n: 2 })
    // In the room the card has at its end, so the marked one stays where it is.
    draws(() => { const room = cardOf('a').lastElementChild!; room.setAttribute('data-h', '280'); room.before(el(answer('more', 'read'))) })
    await scroll(box().scrollTop + 1)
    expect(bar.turn).toEqual({ kind: 'read', n: 3 })
    expect($('b-0').hasAttribute('data-light-here')).toBe(true)
    draws(() => $('b-0').setAttribute('data-ack-stay', ''))
    await scroll(box().scrollTop + 1)
    expect($('b-0').hasAttribute('data-light-here'), 'acted on: its mark goes').toBe(false)
    expect((await next('read'))?.to, 'the one after its place').toBe($('c-0'))
  })
})

describe('the same places as a look at every one', () => {
  /** The first of `kind` down the list whose place is under the bar, each looked at: what a press goes to, and whether that is over what he sees. */
  const plain = (cards: string[], kind: Kind): { to: HTMLElement; up: boolean } | null => {
    const all = cards.flatMap((id) => {
      const live = Array.from(cardOf(id).children).filter((x) => x.hasAttribute('data-needs-him')) as HTMLElement[]
      return live.filter((x) => x.getAttribute('data-each') === kind).map((x) => ({ x, place: x === live[0] && x.getBoundingClientRect().height ? cardOf(id) : x }))
    })
    if (!all.length) return null
    const top = (x: Element) => x.getBoundingClientRect().top
    const at = box().scrollTop < 8 ? all[0]! : all.find(({ x, place }) => top(x) > BAR + 24 && top(place) > BAR + 24) ?? all[0]!
    return { to: at.x, up: top(at.place) < BAR - 4 }
  }
  it.each([1, 2, 3, 4])('over a list that changes as he scrolls, %i', async (seed) => {
    let s = seed * 7919
    const any = (n: number) => { s = (s * 48271) % 2147483647; return s % n }
    let ids = Array.from({ length: 12 }, (_, i) => `c${i}`), made = 12
    const holds = () => ['r', 'd', 'rd', 'dr', 'rrd', 'drr'][any(6)]!
    const count = () => lightOf([...ids], ids.filter((id) => cardOf(id).querySelector('[data-each="decide"]')))
    await show(ids.map((id) => card(id, holds(), 40 + any(300))), lightOf(ids))
    for (let i = 0; i < 120; i++) {
      const id = ids[any(ids.length)]!, does = any(8)
      draws(() => {
        if (does === 0 && ids.length > 4) { cardOf(id).remove(); ids = ids.filter((x) => x !== id) }
        else if (does === 1) { const more = `c${made++}`; cardOf(id).before(card(more, holds(), 40 + any(300))); ids.splice(ids.indexOf(id), 0, more) }
        else if (does === 2) cardOf(id).lastElementChild!.setAttribute('data-h', `${any(700)}`)
        // Not the last to draw of its card: a card that marks no answer is gone to whole, which is another rule.
        else if (does === 3) { const live = cardOf(id).querySelectorAll('[data-needs-him]'); if (live.length > 1) live[any(live.length)]!.removeAttribute('data-needs-him') }
        // Drawn nowhere (a part of the card he folded): never the next one under the bar.
        else if (does === 4) { const all = [...cardOf(id).querySelectorAll('[data-needs-him]')]; if (all.length > 1) all[all.length - 1]!.toggleAttribute('hidden') }
      })
      // A decision that is no longer his keeps its kind, so only what is to read is taken off by its word.
      for (const x of list().querySelectorAll('[data-each="decide"]:not([data-needs-him])')) x.setAttribute('data-needs-him', '')
      if (does < 2) await say(count())
      await scroll(any(5) ? Math.max(0, box().scrollTop + any(400) - 180) : any(4000))
      for (const kind of ['read', 'decide'] as const) {
        const is = plain(ids, kind), has = await next(kind)
        if (!is) { expect(has?.to ?? null, `step ${i}, ${kind}`).toBeNull(); continue }
        expect({ to: has?.to?.id, up: bar.up[kind] }, `step ${i}, ${kind}`).toEqual({ to: is.to.id, up: is.up })
      }
    }
  })
})
