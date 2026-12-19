/**
 * The rules of a Threads list's bar row (web/src/components/org/thread-list-bar-model.ts), each as a table:
 *  - barRow: the row is the list's bar with something in it, keeps its room where a key may come,
 *    and is not drawn otherwise; keyMayCome: only a list that offers Clear all and has a card;
 *  - sumClears: several lists' Clear all as one (the new Threads screen: its requests and its old
 *    cards): the count is the sum, one press runs each once, given what was pressed;
 *  - focusAfterClear: the key keeps the focus while it is still drawn; else the first card that stays
 *    in his view takes it, else the first cut by the view's top; with none in view, nowhere: never a scroll;
 *  - placeFocusAfterClear: the same on a drawn list: a greyed card, a leaving copy, a card under
 *    the bar and a card the press let go drawn folded to its line never take it;
 *  - keepFocusAfterClear: placed once no leaving copy plays, and again (once the list stands still
 *    again) when what took it leaves the page; never once he moved the focus himself, never past its moment.
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

vi.mock('../../web/src/utils/clip-ancestors', () => ({ viewOf: () => ({ left: 0, top: 100, right: 400, bottom: 700 }) }))

const { barRow, keyMayCome, clearKeyWords, sumClears, focusAfterClear, placeFocusAfterClear, keepFocusAfterClear, letGoBy, pressLetGo, barKeptAtTop, listRowOf, barFit, BAR_TIGHT_BELOW, BAR_FIT_BAND } = await import('../../web/src/components/org/thread-list-bar-model')
const { LIST_ONWARD } = await import('../../web/src/components/org/ack-stay-focus')

describe('barRow: how the row is drawn', () => {
  it.each([
    // sweep, keys, kept, drawn as
    [false, 0, false, 'none'],
    [false, 0, true, 'place'],
    [true, 0, false, 'bar'],
    [true, 0, true, 'bar'],
    [false, 1, false, 'bar'],
    [false, 1, true, 'bar'],
    [true, 2, true, 'bar'],
  ] as const)('sweep %s, %i keys, a key may come %s: %s', (sweep, keys, kept, drawn) => {
    expect(barRow(sweep, keys, kept)).toBe(drawn)
  })

  it('a key may come only in a list that offers Clear all and has a card', () => {
    expect(keyMayCome(true, true)).toBe(true)
    expect(keyMayCome(true, false)).toBe(false)
    expect(keyMayCome(false, true)).toBe(false)
    expect(keyMayCome(false, false)).toBe(false)
  })

  it('the key\'s words are the stay\'s word and the number', () => {
    expect(clearKeyWords(1)).toBe('Clear all (1)')
    expect(clearKeyWords(12)).toBe('Clear all (12)')
  })
})

describe('sumClears: one Clear all for several lists that grey', () => {
  const clear = (n: number) => ({ n, run: vi.fn() })

  it.each([
    // the lists' counts (null: no Clear all there), the sum's count (null: none)
    [[], null],
    [[null], null],
    [[null, null], null],
    [[0], null],
    [[2], 2],
    [[2, null], 2],
    [[null, 1], 1],
    [[2, 1], 3],
    [[2, 0, 1], 3],
    [[1, 1, 5], 7],
  ] as const)('%j reads %s', (counts, n) => {
    expect(sumClears(counts.map((c) => (c === null ? null : clear(c))))?.n ?? null).toBe(n)
  })

  it('one list alone is that list\'s own Clear all, the same object', () => {
    const own = clear(2)
    expect(sumClears([own, null])).toBe(own)
    expect(sumClears([undefined, own, clear(0)])).toBe(own)
  })

  it('one press runs every list\'s once, each given what was pressed; a list with nothing greyed is not run', () => {
    const [requests, old, none] = [clear(2), clear(1), clear(0)]
    const all = sumClears([requests, none, old])!
    const from = {} as HTMLElement
    all.run(from)
    expect(requests.run.mock.calls).toEqual([[from]])
    expect(old.run.mock.calls).toEqual([[from]])
    expect(none.run).not.toHaveBeenCalled()
  })
})

describe('focusAfterClear: where the focus goes after a press on the bar\'s Clear all', () => {
  const T = { takes: true, seen: true }
  const below = { takes: true, seen: false }
  const cut = { takes: true, seen: false, shown: true }
  const gone = { takes: false, seen: false }
  const greyedInView = { takes: false, seen: true }

  it.each([
    ['the key is still drawn: it keeps the focus, whatever the cards', true, [T, below], { to: 'key' }],
    ['the key is still drawn and no card is left: the key', true, [], { to: 'key' }],
    ['the key gone, the first card stays in view: that card', false, [T, T], { to: 'card', at: 0 }],
    ['the first card that stays is out of view, a later one is in view: the one in view', false, [below, T, T], { to: 'card', at: 1 }],
    ['a card that takes no focus (greyed, no head) in view is passed over', false, [greyedInView, gone, T], { to: 'card', at: 2 }],
    ['no head whole in view, a card cut by the view\'s top is: that card, the one he reads', false, [below, cut, below], { to: 'card', at: 1 }],
    ['a head whole in view wins over a card cut by the top', false, [cut, T], { to: 'card', at: 1 }],
    ['none that stays is in his view: nowhere, never a jump to one out of it (QA 2026-12-17: 1,600 px to the list\'s first card)', false, [gone, below, below], { to: 'none' }],
    ['no card takes the focus: nowhere', false, [gone, greyedInView], { to: 'none' }],
    ['no card at all: nowhere', false, [], { to: 'none' }],
  ] as const)('%s', (_name, keyStays, cards, to) => {
    expect(focusAfterClear(keyStays, cards)).toEqual(to)
  })
})

describe('placeFocusAfterClear: the rule on a drawn list', () => {
  let doc: Document
  const focused: string[] = []

  /** A card of the list at `top` (its head 20 px tall), `more`: its other attributes. */
  const cardAt = (id: string, top: number, more = '') => `<div data-testid="org-thread" data-thread-id="${id}" ${more}><button data-testid="org-thread-head" data-top="${top}" id="${id}"></button></div>`
  /** A card folded to one line at `top`: only its Show key. */
  const folded = (id: string, top: number) => `<li class="org-thread-folded" data-testid="org-thread" data-thread-id="${id}" data-top="${top}"><div data-testid="org-thread-folded"><button data-testid="org-thread-show" data-top="${top}" id="${id}-show"></button></div></li>`
  const draw = (rows: string, bar = ''): HTMLElement => {
    const dom = parseHTML(`<!doctype html><html><body><div id="list" data-testid="org-threads">${bar}${rows}</div></body></html>`)
    doc = dom.document as unknown as Document
    const proto = dom.HTMLElement.prototype as unknown as { getBoundingClientRect: (this: Element) => unknown; focus: (this: Element) => void }
    proto.getBoundingClientRect = function rect() { const top = Number(this.getAttribute('data-top') ?? 0); const height = Number(this.getAttribute('data-height') ?? 20); return { top, bottom: top + height, height, left: 0, right: 300, width: 300 } }
    proto.focus = function focus() { focused.push(this.id) }
    return doc.getElementById('list') as unknown as HTMLElement
  }
  beforeEach(() => { focused.length = 0 })

  it('the key still drawn keeps the focus: no card is read, nothing scrolls', () => {
    const list = draw(cardAt('th-bean', 200), '<div class="thread-list-bar" data-thread-list-bar data-top="100" data-height="36"><button id="key"></button></div>')
    placeFocusAfterClear(list, doc.getElementById('key') as unknown as HTMLElement, LIST_ONWARD)
    expect(focused).toEqual(['key'])
  })

  it('the key gone: the head of the first card that stays in his view, with no scroll', () => {
    const list = draw(cardAt('th-above', 40) + cardAt('th-bean', 200) + cardAt('th-pea', 400))
    placeFocusAfterClear(list, null, LIST_ONWARD)
    expect(focused).toEqual(['th-bean'])
  })

  it('a greyed card and a copy that plays a card\'s leaving never take it', () => {
    const list = draw(cardAt('th-grey', 150, 'data-ack-stay') + cardAt('th-copy', 200, 'data-copy="leaving"') + `<div data-testid="thread-leaving">${cardAt('th-left', 250)}</div>` + cardAt('th-pea', 400))
    placeFocusAfterClear(list, null, LIST_ONWARD)
    expect(focused).toEqual(['th-pea'])
  })

  it('a card whose head is under the list\'s bar is not in his view', () => {
    const bar = '<div class="thread-list-bar" data-thread-list-bar data-top="100" data-height="36"></div>'
    const list = draw(cardAt('th-under', 120) + cardAt('th-bean', 136), bar)
    placeFocusAfterClear(list, null, LIST_ONWARD)
    expect(focused).toEqual(['th-bean'])
  })

  it('no card that stays is in his view and no key in a bar: nothing is scrolled, the list itself takes the focus (never the page)', () => {
    const list = draw(cardAt('th-far', 900) + cardAt('th-farther', 1400))
    expect(placeFocusAfterClear(list, null, LIST_ONWARD)).toBe(list)
    expect(focused).toEqual(['list'])
    // Focusable by script only, out of his Tab order.
    expect(list.getAttribute('tabindex')).toBe('-1')
  })

  it('every card that stays is one the press let go, and the bar has no key (no Organize key): the list itself takes the focus', () => {
    const bar = '<div class="thread-list-bar" data-thread-list-bar data-top="100" data-height="36"><span id="count"></span></div>'
    const list = draw(folded('th-cleared', 150) + folded('th-cleared-2', 200), bar)
    expect(placeFocusAfterClear(list, null, LIST_ONWARD, new Set(['th-cleared', 'th-cleared-2']))).toBe(list)
    expect(focused).toEqual(['list'])
    expect(list.getAttribute('tabindex')).toBe('-1')
  })

  it('a list that is focusable already keeps its own tabindex', () => {
    const list = draw('')
    list.setAttribute('tabindex', '0')
    placeFocusAfterClear(list, null, LIST_ONWARD)
    expect(list.getAttribute('tabindex')).toBe('0')
    expect(focused).toEqual(['list'])
  })

  it('a card cut by the view\'s top, its head above the view: its head takes the focus, with no scroll', () => {
    const tall = `<div data-testid="org-thread" data-thread-id="th-tall" data-top="-300" data-height="600"><button data-testid="org-thread-head" data-top="-300" id="th-tall"></button></div>`
    const list = draw(tall + cardAt('th-far', 900))
    placeFocusAfterClear(list, null, LIST_ONWARD)
    expect(focused).toEqual(['th-tall'])
  })

  // Every way the Threads list draws a card, and what of it takes the focus: a new kind of card row
  // must say here what takes it (2026-12-18: a folded card drew no head, the focus stayed on the page).
  it.each([
    ['a card drawn whole: its head', `<li data-testid="org-thread" data-thread-id="th-whole" data-top="200"><button data-testid="org-thread-head" data-top="200" id="th-whole-head"></button></li>`, 'th-whole-head'],
    ['a card folded to one line: its Show key', `<li class="org-thread-folded" data-testid="org-thread" data-thread-id="th-fold" data-top="200"><div data-testid="org-thread-folded"><button data-testid="org-thread-show" data-top="200" id="th-fold-show"></button></div></li>`, 'th-fold-show'],
  ])('%s', (_name, row, takes) => {
    const list = draw(row)
    placeFocusAfterClear(list, null, LIST_ONWARD)
    expect(focused).toEqual([takes])
  })

  // A card the press let go that stays drawn folded to its line (the new Threads screen's old card his ×
  // greyed: it folds when the stay ends) is one he cleared, not one that stays (2026-12-18: its Show key
  // took the focus above the request card that stays).
  it.each([
    ['a folded card the press let go is passed over: the card that stays under it takes the focus', ['th-cleared'], 'th-bean'],
    ['a folded card the press did not let go (folded before it) still takes it on its Show key', ['th-other'], 'th-cleared-show'],
  ] as const)('%s', (_name, letGo, takes) => {
    const list = draw(folded('th-cleared', 150) + cardAt('th-bean', 200))
    placeFocusAfterClear(list, null, LIST_ONWARD, new Set(letGo))
    expect(focused).toEqual([takes])
  })

  it('what the press lets go: the cards still greyed as it finds them, by thread (letGoBy); a card folded before it is not among them', () => {
    const list = draw(cardAt('th-grey', 150, 'data-ack-stay') + cardAt('th-box', 200, 'data-ack-stay-box') + cardAt('th-live', 250) + folded('th-folded', 300))
    expect([...letGoBy(list, LIST_ONWARD)].sort()).toEqual(['th-box', 'th-grey'])
  })

  it('a greyed copy that plays a card\'s leaving is no card the press lets go, as for the focus', () => {
    const list = draw(cardAt('th-copy', 150, 'data-ack-stay data-copy="leaving"') + `<div data-testid="thread-leaving">${cardAt('th-left', 200, 'data-ack-stay')}</div>` + cardAt('th-grey', 250, 'data-ack-stay'))
    expect([...letGoBy(list, LIST_ONWARD)]).toEqual(['th-grey'])
  })

  it.each([
    ['kept at the top', 'data-thread-list-bar'],
    ['scrolling away with the cards in a short pane', 'data-scrolls-away'],
  ])('no card in his view takes it: the key left in the bar row (Organize) does, never the page; the row %s', (_name, mark) => {
    const bar = `<div class="thread-list-bar" data-testid="thread-list-bar" ${mark} data-top="100" data-height="36"><button id="organize" data-top="104" data-height="28"></button></div>`
    const list = draw(cardAt('th-far', 900), bar)
    expect(placeFocusAfterClear(list, null, LIST_ONWARD)).toBe(doc.getElementById('organize'))
    expect(focused).toEqual(['organize'])
  })

  it('a key that has left the page counts as gone', () => {
    const list = draw(cardAt('th-bean', 200), '<div class="thread-list-bar"><button id="key"></button></div>')
    const key = doc.getElementById('key') as unknown as HTMLElement
    key.remove()
    placeFocusAfterClear(list, key, LIST_ONWARD)
    expect(focused).toEqual(['th-bean'])
  })

  it('no card left: the list itself takes the focus, never the page', () => {
    placeFocusAfterClear(draw(''), null, LIST_ONWARD)
    expect(focused).toEqual(['list'])
  })
})

describe('pressLetGo: what a run of presses lets go', () => {
  it('a press while the focus rule of the one before is in force keeps what that one let go', () => {
    const first = pressLetGo(null, new Set(['th-a']), 1_000)
    expect([...pressLetGo(first, new Set(['th-b']), 2_000).ids].sort()).toEqual(['th-a', 'th-b'])
  })

  it('a press after that rule ended starts again from its own', () => {
    const first = pressLetGo(null, new Set(['th-a']), 1_000)
    expect([...pressLetGo(first, new Set(['th-b']), first.until).ids]).toEqual(['th-b'])
  })

  it('each press holds what it let go for the rule\'s moment from its own time', () => {
    const first = pressLetGo(null, new Set(['th-a']), 1_000)
    const second = pressLetGo(first, new Set(), 2_000)
    expect(second.until - 2_000).toBe(first.until - 1_000)
    expect([...second.ids]).toEqual(['th-a'])
  })
})

describe('keepFocusAfterClear: the focus while the list settles after the press', () => {
  const cardOf = (id: string, top: number) => `<div data-testid="org-thread" data-thread-id="${id}"><button data-testid="org-thread-head" data-top="${top}" id="${id}"></button></div>`
  let list: HTMLElement
  let body: HTMLElement
  let active: Element | null
  const focused: string[] = []
  const g = globalThis as Record<string, unknown>
  const kept = { document: g.document, raf: g.requestAnimationFrame, caf: g.cancelAnimationFrame }

  beforeEach(() => {
    vi.useFakeTimers()
    focused.length = 0
    const dom = parseHTML(`<!doctype html><html><body><div id="list" data-testid="org-threads">${cardOf('th-bean', 200)}${cardOf('th-pea', 300)}</div><input id="field"></body></html>`)
    const proto = dom.HTMLElement.prototype as unknown as { getBoundingClientRect: (this: Element) => unknown; focus: (this: Element) => void }
    proto.getBoundingClientRect = function rect() { const top = Number(this.getAttribute('data-top') ?? 0); return { top, bottom: top + 20, height: 20, left: 0, right: 300, width: 300 } }
    proto.focus = function focus() { focused.push(this.id); active = this }
    list = dom.document.getElementById('list') as unknown as HTMLElement
    body = dom.document.body as unknown as HTMLElement
    active = body
    // The page's focus as the rule reads it: what the last focus() took, or the page itself.
    g.document = { get activeElement() { return active }, body }
    g.requestAnimationFrame = (cb: () => void) => setTimeout(cb, 16)
    g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  })
  afterEach(() => { vi.useRealTimers(); g.document = kept.document; g.requestAnimationFrame = kept.raf; g.cancelAnimationFrame = kept.caf })

  const leaves = (id: string) => { list.querySelector(`[data-thread-id="${id}"]`)!.remove(); active = body }

  it('places the focus once the press is drawn and the list stands still, not before', () => {
    keepFocusAfterClear(list, () => null, LIST_ONWARD)
    expect(focused).toEqual([])
    vi.advanceTimersByTime(40)
    expect(focused).toEqual(['th-bean'])
  })

  it('what took it leaves the page while the list settles: placed again, on the first card that stays', () => {
    keepFocusAfterClear(list, () => null, LIST_ONWARD)
    vi.advanceTimersByTime(40)
    leaves('th-bean')
    vi.advanceTimersByTime(150)
    expect(focused).toEqual(['th-bean', 'th-pea'])
  })

  it('what took it leaves the page with a copy playing its leaving: placed again only once the copy is gone (the leave reads a focus as where he reads)', () => {
    keepFocusAfterClear(list, () => null, LIST_ONWARD)
    vi.advanceTimersByTime(40)
    leaves('th-bean')
    list.insertAdjacentHTML('afterbegin', '<div data-testid="thread-leaving" id="copy"></div>')
    vi.advanceTimersByTime(500)
    expect(focused).toEqual(['th-bean'])
    list.querySelector('#copy')!.remove()
    vi.advanceTimersByTime(150)
    expect(focused).toEqual(['th-bean', 'th-pea'])
  })

  it('a focus he moved himself ends it: nothing is pulled back, later either', () => {
    keepFocusAfterClear(list, () => null, LIST_ONWARD)
    vi.advanceTimersByTime(40)
    active = body.querySelector('#field')
    vi.advanceTimersByTime(150)
    active = body
    vi.advanceTimersByTime(1000)
    expect(focused).toEqual(['th-bean'])
  })

  it('his press on the pane\'s ground (the focus on the page, the card that took it still drawn): nothing is pulled back', () => {
    keepFocusAfterClear(list, () => null, LIST_ONWARD)
    vi.advanceTimersByTime(40)
    active = body
    vi.advanceTimersByTime(1000)
    expect(focused).toEqual(['th-bean'])
  })

  it('past its moment the focus is left where it fell', () => {
    keepFocusAfterClear(list, () => null, LIST_ONWARD)
    vi.advanceTimersByTime(4000)
    leaves('th-bean')
    vi.advanceTimersByTime(1000)
    expect(focused).toEqual(['th-bean'])
  })

  it('no card in view while a copy still plays a leaving: nothing is focused or scrolled; once the copy is gone, the card that rose into view takes it', () => {
    for (const h of Array.from(list.querySelectorAll('[data-testid="org-thread-head"]'))) h.setAttribute('data-top', '900')
    list.insertAdjacentHTML('afterbegin', '<div data-testid="thread-leaving" id="copy"></div>')
    keepFocusAfterClear(list, () => null, LIST_ONWARD)
    vi.advanceTimersByTime(1000)
    expect(focused).toEqual([])
    // The copy folded: the card below it rose into his view.
    list.querySelector('#th-bean')!.setAttribute('data-top', '200')
    list.querySelector('#copy')!.remove()
    vi.advanceTimersByTime(150)
    expect(focused).toEqual(['th-bean'])
  })

  it('while a copy plays its leaving nothing is focused (the leave reads a focus as where he reads); once the list stands still the first in view takes it', () => {
    list.insertAdjacentHTML('afterbegin', '<div data-testid="thread-leaving" id="copy"></div>')
    keepFocusAfterClear(list, () => null, LIST_ONWARD)
    vi.advanceTimersByTime(500)
    expect(focused).toEqual([])
    // The copy folded away and the card below it rose: its head is above the view now, the next card's is in it.
    list.querySelector('#th-bean')!.setAttribute('data-top', '40')
    list.querySelector('#copy')!.remove()
    vi.advanceTimersByTime(150)
    expect(focused).toEqual(['th-pea'])
  })

  it('he moves the focus himself while the copies play: nothing is placed, later either', () => {
    list.insertAdjacentHTML('afterbegin', '<div data-testid="thread-leaving" id="copy"></div>')
    keepFocusAfterClear(list, () => null, LIST_ONWARD)
    vi.advanceTimersByTime(200)
    active = body.querySelector('#field')
    list.querySelector('#copy')!.remove()
    vi.advanceTimersByTime(1000)
    expect(focused).toEqual([])
  })

  it('the key still drawn after the press (a press on its way) keeps the focus once the list stands still', () => {
    const key = body.querySelector('#field') as unknown as HTMLElement
    active = key
    keepFocusAfterClear(list, () => key, LIST_ONWARD)
    vi.advanceTimersByTime(40)
    expect(focused).toEqual(['field'])
  })

  it('a copy that stays past the moment: the rule is read once more at its end, and nothing is scrolled', () => {
    for (const h of Array.from(list.querySelectorAll('[data-testid="org-thread-head"]'))) h.setAttribute('data-top', '900')
    list.insertAdjacentHTML('afterbegin', '<div data-testid="thread-leaving" id="copy"></div>')
    keepFocusAfterClear(list, () => null, LIST_ONWARD)
    vi.advanceTimersByTime(2900)
    expect(focused).toEqual([])
    list.querySelector('#th-pea')!.setAttribute('data-top', '300')
    vi.advanceTimersByTime(300)
    expect(focused).toEqual(['th-pea'])
  })

  it('stopped before its frame: nothing is placed', () => {
    const stop = keepFocusAfterClear(list, () => null, LIST_ONWARD)
    stop()
    vi.advanceTimersByTime(500)
    expect(focused).toEqual([])
  })
})

describe('barKeptAtTop: the row is kept at the top of the list\'s view only while it takes no more than its share', () => {
  it.each([
    ['a desktop list: the row 36 px of a 700 px view', 36, 700, true],
    ['the row with the sweep\'s lines, 130 px of a 700 px view', 130, 700, true],
    ['a short pane: 130 px of the 385 px pane above the chat at 390 px', 130, 385, false],
    ['the row as tall as its share exactly', 100, 400, true],
    ['a view not laid out yet: kept, as before', 48, 0, true],
  ] as const)('%s', (_name, row, view, kept) => {
    expect(barKeptAtTop(row, view)).toBe(kept)
  })

  it.each([
    ['kept, the row grows a little past its share (a key came, the count wrapped): still kept', 125, 460, true, true],
    ['kept, the row grows past the band: let go', 140, 460, true, false],
    ['scrolling away, the row shrinks a little under its share: still scrolls away', 110, 460, false, false],
    ['scrolling away, the row shrinks past the band: kept', 90, 460, false, true],
  ] as const)('only the row changed size: %s', (_name, row, view, was, kept) => {
    expect(barKeptAtTop(row, view, was)).toBe(kept)
  })
})

describe('listRowOf: the bar row to find a key of the row in, kept at the top or not', () => {
  const list = (rows: string) => { const dom = parseHTML(`<!doctype html><html><body><div id="list">${rows}<ul></ul></div></body></html>`); return dom.document.getElementById('list') as unknown as HTMLElement }
  it.each([
    ['kept at the top (marked as the list\'s bar)', '<div class="thread-list-bar" data-testid="thread-list-bar" data-thread-list-bar id="row"></div>', 'row'],
    ['scrolling away with the cards in a short pane (not marked)', '<div class="thread-list-bar" data-testid="thread-list-bar" data-scrolls-away id="row"></div>', 'row'],
    ['only its room kept, nothing in it', '<div class="thread-list-bar" data-testid="thread-list-bar-room" id="room"></div>', null],
  ] as const)('%s', (_name, rows, id) => {
    expect(listRowOf(list(rows))?.id ?? null).toBe(id)
  })
})

describe('barFit: a narrow row with three keys draws them tight beside the count, and stacks them only with no room for both', () => {
  // The Org side bar at its default width beside the chat at 1440: a row of 356 px inside, a count key of
  // 115 px, three tight keys of 214 px.
  const side = { many: true, row: 356, count: 115, keys: 214, reserve: 0, gap: 6 }
  it.each([
    ['fewer than three keys: as always', { ...side, many: false }, 'tight', 'line'],
    ['a row wide enough: as always', { ...side, row: BAR_TIGHT_BELOW }, 'tight', 'line'],
    ['not laid out yet', { ...side, row: 0 }, 'tight', 'line'],
    ['a width that is not a number (a document that draws nothing)', { ...side, row: Number.NaN }, 'tight', 'line'],
    ['narrow, from the full keys: tight first, its keys measured tight next', { ...side, keys: 266 }, 'line', 'tight'],
    ['the side bar at 1440: the count beside the tight keys', side, 'tight', 'tight'],
    ['no room for both: the keys under the count', { ...side, row: 296 }, 'tight', 'stacked'],
    ['a count a digit longer, past the room: stacked', { ...side, count: 138 }, 'tight', 'stacked'],
  ] as const)('%s', (_name, room, was, fit) => {
    expect(barFit(room, was)).toBe(fit)
  })

  it('a Clear all that may come is counted: its coming and going changes nothing', () => {
    const clear = 54
    for (const row of [330, 340, 350, 360, 380]) {
      for (const was of ['tight', 'stacked'] as const) {
        const without = barFit({ ...side, row, keys: side.keys - clear, reserve: clear }, was)
        expect(barFit({ ...side, row, reserve: 0 }, was), `row ${row}, ${was}`).toBe(without)
      }
    }
  })

  it('a stacked row goes back to one line only with the band to spare: a count a digit shorter never flips it to and fro', () => {
    const need = side.count + side.gap + side.keys
    expect(barFit({ ...side, row: need }, 'stacked')).toBe('stacked')
    expect(barFit({ ...side, row: need + BAR_FIT_BAND - 1 }, 'stacked')).toBe('stacked')
    expect(barFit({ ...side, row: need + BAR_FIT_BAND }, 'stacked')).toBe('tight')
    expect(barFit({ ...side, row: need }, 'tight')).toBe('tight')
    // A pixel's rounding of the widths read one at a time never stacks it; two do.
    expect(barFit({ ...side, row: need - 1 }, 'tight')).toBe('tight')
    expect(barFit({ ...side, row: need - 2 }, 'tight')).toBe('stacked')
  })

  it('a row with no count: only the keys need the room', () => {
    expect(barFit({ ...side, count: 0, row: 220 }, 'tight')).toBe('tight')
  })
})
