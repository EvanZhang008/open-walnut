/**
 * Which card and Request the bar over lighter cards names (web/src/components/org/light-where.ts): the one at the bar, once its own
 * name has left the top. The browser walk is tests/e2e/browser/thread-light-where.spec.ts.
 */
import { parseHTML } from 'linkedom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const { waitsByRequest, whereIn } = await import('../../web/src/components/org/light-where')
const { hasNews, nextNews } = await import('../../web/src/components/org/thread-light-news')
const { columnOf } = await import('../../web/src/components/org/light-bar-land')
type Box = [top: number, bottom: number]
/** One card in a list whose bar ends at 100 in a view of 1000 px; every box is where the case puts it. */
function page(at: { card: Box; head: Box; request: Box; title: Box; bar?: string }) {
  const { document } = parseHTML(`<!doctype html><html><body><div id="list"><div id="bar" data-thread-list-bar ${at.bar ?? ''}></div>
    <div class="org-thread thread-light" id="card" data-thread-id="th-1"><div class="thread-light-name" id="head"><span data-testid="org-thread-title">Raised beds</span></div>
      <div class="org-thread-box is-request" id="request"><div class="org-request-title" id="title"><h4><span class="org-request-name">Request 2</span> <span data-testid="org-request-asks">Order the soil</span></h4></div><p id="words" data-needs-him="">It is ordered.</p><p data-needs-him="" id="second">It came.</p></div>
      <div class="org-thread-box" data-kind="decision" id="asks"></div></div></div></body></html>`)
  const boxes: Record<string, Box> = { list: [-400, 3000], bar: [60, 100], card: at.card, request: at.request }
  const put = (el: Element | null, box: Box) => { if (el) (el as HTMLElement).getBoundingClientRect = () => ({ top: box[0], bottom: box[1], left: 0, right: 800, width: 800, height: box[1] - box[0] }) as DOMRect }
  for (const [id, box] of Object.entries(boxes)) put(document.getElementById(id), box)
  put(document.querySelector('[data-testid="org-thread-title"]'), at.head)
  put(document.querySelector('[data-testid="org-request-asks"]'), at.title)
  // A hit test in the middle of a frame has the browser bring its whole paint tree up to date.
  Object.assign(document, { elementFromPoint: () => { throw new Error('a hit test') } })
  Object.assign(document.getElementById('list')!, { clientTop: 0 })
  vi.stubGlobal('document', document)
  return document.getElementById('list') as unknown as HTMLElement
}
const says = (root: HTMLElement) => { const w = whereIn(root); return w && [w.name, w.request] }
beforeEach(() => { vi.stubGlobal('window', { innerHeight: 1000 }); vi.stubGlobal('innerHeight', 1000); vi.stubGlobal('getComputedStyle', () => ({ paddingTop: '0', overflowY: 'visible', overflow: 'visible', scrollPaddingTop: '0' })); vi.stubGlobal('Node', { DOCUMENT_POSITION_FOLLOWING: 4 }) })
afterEach(() => { vi.unstubAllGlobals() })

describe('whereIn', () => {
  const deep = { card: [-300, 900], head: [-290, -270], request: [-200, 700], title: [-190, -170] } satisfies Parameters<typeof page>[0]
  it('names the thread and the Request once both names have left', () => expect(says(page(deep))).toEqual(['Raised beds', 'Request 2 Order the soil']))
  it('names the thread alone while the Request says its own', () => expect(says(page({ ...deep, request: [102, 700], title: [104, 124] }))).toEqual(['Raised beds', null]))
  it('says nothing while the head is in sight', () => expect(says(page({ ...deep, head: [90, 110] }))).toBeNull())
  it('nor for the end of a card he has left', () => expect(says(page({ ...deep, card: [-900, 250] }))).toBeNull())
  it('says nothing between two cards', () => expect(says(page({ ...deep, card: [-900, 130] }))).toBeNull())
  it('names the card he reads in a long list, wherever he was last, and looks at a few of them', () => {
    const root = page(deep), one = root.querySelector('.org-thread')!
    let looked = 0, y = 0
    const cards = Array.from({ length: 200 }, (_, i) => {
      const x = one.cloneNode(true) as HTMLElement, at = (el: Element, top: number, bottom: number) => { (el as HTMLElement).getBoundingClientRect = () => { looked++; return { top: top - y, bottom: bottom - y, left: 0, right: 800, width: 800, height: bottom - top } as DOMRect } }
      const from = 100 + i * 500
      x.dataset.threadId = `th-${i}`
      at(x, from, from + 490); at(x.querySelector('.is-request')!, from + 40, from + 480)
      at(x.querySelector('[data-testid="org-thread-title"]')!, from + 5, from + 25); at(x.querySelector('[data-testid="org-request-asks"]')!, from + 45, from + 65)
      return x
    })
    one.replaceWith(...cards)
    const column = columnOf(root), names = (to: number) => { y = to; looked = 0; const w = whereIn(root, () => column); return [w?.thread, looked < 30] }
    for (const i of [0, 1, 2, 150, 149, 3, 199, 0]) expect(names(i * 500 + 100)).toEqual([`th-${i}`, true])
    y = 700
    expect(whereIn(root, () => column)).toEqual(whereIn(root))
  })
  it('counts from under its own line in a narrow row', () => expect(says(page({ ...deep, head: [108, 128], bar: 'data-bar-line="28"' }))).toEqual(['Raised beds', 'Request 2 Order the soil']))
  it('lists what waits, Request by Request', () => {
    page(deep)
    const card = document.getElementById('card')!
    // Their order down the card is the browser walk's to see: linkedom compares places by depth alone.
    expect(waitsByRequest(card).map((w) => [w.request?.id ?? null, w.count, w.first.id]).sort()).toEqual([[null, { decide: 1, read: 0 }, 'asks'], ['request', { decide: 0, read: 2 }, 'words']])
  })
})

describe('nextNews: what the one key "New" of the bar goes to', () => {
  const LINE = 100
  /** A list with a card per entry: its key at `seat`, and the first new answer drawn at `drawn` px (null: it is not drawn yet). */
  function list(cards: Array<{ seat: number; drawn: number | null; copy?: boolean }>) {
    const { document } = parseHTML(`<!doctype html><html><body><div id="list">${cards.map((c) => `<div${c.copy ? ' data-copy' : ''}><span class="seat"><button></button></span><p></p></div>`).join('')}</div><div id="other"></div></body></html>`)
    const pressed: number[] = [], stop = [...document.querySelectorAll('.seat')].map((seat, i) => {
      const top = (y: number) => () => ({ top: y }) as DOMRect, words = seat.nextElementSibling as unknown as HTMLElement
      Object.assign(seat, { getBoundingClientRect: top(cards[i]!.seat) }); Object.assign(words, { getBoundingClientRect: top(cards[i]!.drawn ?? 0) })
      Object.assign(seat.querySelector('button')!, { click: () => pressed.push(i) })
      return hasNews(seat as unknown as HTMLElement, () => (cards[i]!.drawn === null ? null : words))
    })
    const el = (id: string) => document.getElementById(id) as unknown as HTMLElement
    return { root: el('list'), other: el('other'), pressed, end: () => stop.forEach((f) => f()) }
  }
  const goes = (cards: Parameters<typeof list>[0]) => { const l = list(cards), to = nextNews(l.root, LINE); to?.show(); l.end(); return to && [l.pressed[0], to.up ? 'up' : 'down'] }
  it('the next one down the page', () => expect(goes([{ seat: -900, drawn: -500 }, { seat: 2000, drawn: 2400 }, { seat: 900, drawn: 1400 }])).toEqual([2, 'down']))
  it('with none further down, the first of those above, and says so', () => expect(goes([{ seat: -400, drawn: -300 }, { seat: -900, drawn: -500 }])).toEqual([1, 'up']))
  it('one not drawn yet is on a card he has in sight: never above', () => expect(goes([{ seat: -400, drawn: null }])).toEqual([0, 'down']))
  it('none of a picture of a card, nor of another list', () => {
    expect(goes([{ seat: 200, drawn: 300, copy: true }])).toBeNull()
    const l = list([{ seat: 200, drawn: 300 }])
    expect(nextNews(l.other, LINE)).toBeNull()
    l.end()
    expect(nextNews(l.root, LINE)).toBeNull()
  })
})
