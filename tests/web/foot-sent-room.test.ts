/**
 * His sentence from a card's foot comes in over the field, and the words above it go up for it as in a chat, but never so far
 * that a message he has not read leaves the top of the list (web/src/components/org/foot-sent.ts unreadInSight, roomOver). Invented data.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

const { fieldStays, keepField, replyStays, roomOver, sentFrom, underRow, unreadInSight, seesMessage } = await import('../../web/src/components/org/foot-sent')
let doc: Document
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  doc = dom.document as unknown as Document
  ;(globalThis as unknown as Record<string, unknown>).getComputedStyle = (el: Element, part?: string) => ({ height: part ? el.getAttribute('data-shade') || 'auto' : 'auto', paddingBottom: el.getAttribute('data-under') || '0px', scrollPaddingTop: '20px', overflowY: el.localName === 'ul' ? 'auto' : 'visible', position: el.hasAttribute('data-pinned') ? 'sticky' : 'static', top: el.getAttribute('data-pinned') || 'auto' })
})
afterEach(() => { doc.body.innerHTML = '' })

/** A list from 100 to 500 px, its rows pinned over its first 20, with messages at `tops`, each unread or read. */
function list(...rows: Array<[top: number, unread: boolean]>): Element {
  doc.body.innerHTML = `<ul>${rows.map(([top, unread]) => `<li class="org-request-response"${unread ? ' data-needs-him=""' : ''} data-top="${top}">${unread ? '<button data-testid="org-response-ack"></button>' : ''}</li>`).join('')}</ul>`
  const at = (el: Element, top: number, bottom: number) => { el.getBoundingClientRect = () => ({ top, bottom }) as DOMRect }
  at(doc.querySelector('ul')!, 100, 500)
  for (const li of Array.from(doc.querySelectorAll('li'))) at(li, Number(li.getAttribute('data-top')), 999)
  return doc.querySelector('ul')!
}

const roomOverUnread = (list: Element) => roomOver(list as HTMLElement, unreadInSight(list as HTMLElement))
describe('how far the list goes up for a sentence of his', () => {
  it.each([
    ['nothing unread: as far as it needs', [[130, false]], Infinity],
    ['one unread near the top: only what keeps it in sight', [[150, true], [300, true]], 30],
    ['one partly over the top already: no limit of its own', [[90, true], [300, true]], 180],
    ['one below what the list shows', [[520, true]], Infinity],
  ] as const)('%s', (_name, rows, room) => {
    expect(roomOverUnread(list(...rows.map(([a, b]) => [a, b] as [number, boolean])))).toBe(room)
  })
  it('what his press reads, and what it pushes into sight, change nothing: those he had in sight at his press count', () => {
    const ul = list([60, true], [150, true]) as HTMLElement, had = unreadInSight(ul)
    ul.querySelectorAll('button').forEach((x) => { x.remove() })
    const [over, seen] = Array.from(ul.children)
    over!.getBoundingClientRect = () => ({ top: 125, bottom: 999 }) as DOMRect
    seen!.getBoundingClientRect = () => ({ top: 215, bottom: 999 }) as DOMRect
    expect(roomOver(ul, had)).toBe(95)
  })
  // 2026-12-26, at 390 px: the list's bar was no scroll-padding there, so the names' heights alone were 36 px short, two lines of an unread answer.
  it('the names are pinned below the list\'s bar: where they end is read from the pin, bar and all', () => {
    const ul = list([260, true]) as HTMLElement
    ul.insertAdjacentHTML('beforeend', '<article class="org-thread"><header class="org-thread-head" data-pinned="36px"></header></article>')
    const card = ul.querySelector('article')!, head = card.querySelector('header')!
    Object.defineProperty(head, 'offsetHeight', { value: 89 }); Object.defineProperty(head, 'offsetWidth', { value: 300 })
    card.append(ul.querySelector('li')!)
    expect(roomOverUnread(ul)).toBe(260 - (100 + 36 + 89))
  })
  // "Acknowledge all 2" stands at a Request's foot and reads the two messages in it: the Request, name and all, was taken for one message he had not
  // read, and at 2504 px the field he typed in under it came down 52 px though both messages had room to spare.
  it('a Request whose foot has the key for all: the messages in it count, not the Request round them', () => {
    const ul = list([260, true], [330, true]) as HTMLElement, entry = doc.createElement('li')
    entry.setAttribute('data-testid', 'org-thread-entry')
    entry.getBoundingClientRect = () => ({ top: 160, bottom: 420 }) as DOMRect
    entry.append(...Array.from(ul.children))
    entry.insertAdjacentHTML('beforeend', '<div class="org-thread-entry-meta"><button data-testid="org-thread-entry-ack"></button></div>')
    ul.append(entry)
    expect(roomOverUnread(ul)).toBe(260 - 120)
    for (const key of Array.from(entry.querySelectorAll('[data-testid="org-response-ack"]'))) key.remove()
    expect(roomOverUnread(ul), 'its one key reads all of it: it is the message').toBe(160 - 120)
  })
  // The card's name stays pinned over its words, and a Request's title under it: what is behind them he does not see.
  it.each([
    ['one behind the card\'s pinned name: no limit of its own', [130], 40, 0, Infinity],
    ['one right under the name: only down to the name', [175], 40, 0, 15],
    ['one behind its Request\'s pinned title: no limit', [175], 40, 30, Infinity],
    ['one under that title', [210], 40, 30, 20],
  ] as const)('%s', (_name, tops, name, title, room) => {
    const ul = list(...tops.map((top) => [top, true] as [number, boolean]))
    const card = doc.createElement('article'), request = doc.createElement('section')
    card.className = 'org-thread'
    request.setAttribute('data-request', 'tm-1')
    // Pinned below the list's bar (20), the Request's title below the name.
    card.innerHTML = '<header class="org-thread-head" data-pinned="20px"></header>'
    request.innerHTML = `<div class="org-request-title" data-pinned="${20 + name}px"></div>`
    request.append(...Array.from(ul.children))
    card.append(request)
    ul.append(card)
    const tall = (el: Element, px: number) => { Object.defineProperty(el, 'offsetHeight', { value: px }); Object.defineProperty(el, 'offsetWidth', { value: 300 }) }
    tall(card.querySelector('.org-thread-head')!, name)
    tall(card.querySelector('.org-request-title')!, title)
    expect(roomOverUnread(ul as HTMLElement)).toBe(room)
  })
})

describe('how much of a Request is behind its last row, pinned at the end of the list', () => {
  /** A Request from `top` to `bottom`, its pinned last row at 450 to 496; the words before it begin at 120. */
  const request = (top: number, bottom: number, pin = true, words = '') => {
    const ul = list() as HTMLElement
    ul.innerHTML = `<section data-request="tm-1">${words}<div class="org-thread-entry-meta" data-shade="10px"${pin ? ' data-pinned' : ''}></div></section>`
    const el = ul.querySelector('section')!, row = el.querySelector('.org-thread-entry-meta')!
    Object.defineProperty(row, 'offsetHeight', { value: 46 })
    row.getBoundingClientRect = () => ({ top: 450, bottom: 496 }) as DOMRect
    el.getBoundingClientRect = () => ({ top, bottom }) as DOMRect
    return underRow(ul, el)
  }
  // At 390 px his own sentence stood behind that row: the list had stopped at a message he had not read in the Request over it.
  it.each([
    ['a sentence of his came in behind the row: all of it', [200, 560, true], 64],
    ['the row at its own place: nothing', [200, 496, true], 0],
    ['a row that is not pinned hides nothing', [200, 560, false], 0],
    ['more behind the row than he has in sight over it: the words before him stay', [200, 900, true], 0],
  ] as const)('%s', (_name, [top, bottom, pin], under) => { expect(request(top, bottom, pin)).toBe(under) })
  // The last words keep 26 px under them, and the shade over the row covers 10 of those.
  it.each([
    ['only the room under his sentence: nothing moves', 508.5, 0],
    ['as far as the shade: nothing yet', 512, 0],
    ['the shade would be on his sentence: all of it', 514, 18],
  ] as const)('%s', (_name, bottom, under) => { expect(request(200, bottom, true, '<div data-under="26px"></div><span class="org-thread-box-last"></span>')).toBe(under) })
})

describe('the end of what he sent from a Request whose last row is pinned over it', () => {
  /**
   * The words begin at 120; the row is pinned with its end at 496. At his press it is `tall`, for a field of so many lines, and `under` of the Request
   * is behind and under it; his sentence is 200 px. Gives how far the list goes up.
   */
  const sends = (tall: number, under: number): number => {
    const ul = list() as HTMLElement, REST = 46
    ul.innerHTML = '<section data-request="tm-1"><div class="org-thread-entry-meta" data-pinned></div></section>'
    const el = ul.querySelector('section')!, row = el.querySelector('div')!
    let high = tall, end = 496 + under
    ul.scrollTop = 1000
    for (const [k, v] of [['scrollHeight', 9000], ['clientHeight', 400]] as const) Object.defineProperty(ul, k, { value: v })
    Object.defineProperty(row, 'offsetHeight', { get: () => high })
    row.getBoundingClientRect = () => ({ top: 496 - high, bottom: 496 }) as DOMRect
    el.getBoundingClientRect = () => ({ top: -900, bottom: end - (ul.scrollTop - 1000) }) as DOMRect
    const at = replyStays(el)
    end += 200 - (tall - REST)
    high = REST
    keepField(at)
    return ul.scrollTop - 1000
  }
  it.each([
    ['one line, the row at its own place: by his sentence', 46, 0, 200],
    ['one line, a little of it behind the row: that comes up too', 46, 64, 264],
    // The field was all but 10 px of what he saw; one line high again it leaves 330, and 40 of what stood behind it are hidden.
    ['six lines of a field over most of the view: his sentence ends over the row', 366, 360, 200 - 320 + 360],
    ['more behind the row than he has in sight: nothing he reads goes up for it', 46, 400, 200],
  ] as const)('%s', (_name, tall, under, up) => { expect(sends(tall, under)).toBe(up) })
})

describe('the field that comes in for his next words after an answer in a decision\'s own field', () => {
  // 2026-12-29: the server had his words before his next letter, the field he sent from was drawn no more, and the next one came in 80 px lower.
  it.each([
    ['still drawn: where it stands', true, 0, 320],
    ['drawn no more: where it stood in its message', false, 0, 320],
    ['drawn no more, and he scrolled since: as far down its message', false, -50, 270],
  ] as const)('%s', (_name, drawn, scrolled, top) => {
    const ul = list([200, false])
    const at = (el: Element, y: number, shown = true) => { el.getBoundingClientRect = () => ({ top: shown ? y : 0, bottom: y + 30 }) as DOMRect; el.getClientRects = () => (shown ? [{}] : []) as never }
    const [message] = Array.from(ul.children), old = doc.createElement('textarea'), next = doc.createElement('textarea')
    message!.append(old)
    ul.append(next)
    at(message!, 200); at(old, 320); at(next, 400)
    Object.defineProperty(ul, 'scrollHeight', { value: 900 }); Object.defineProperty(ul, 'clientHeight', { value: 400 })
    const from = sentFrom(old)
    at(message!, 200 + scrolled); at(old, 320 + scrolled, drawn)
    if (!drawn) old.remove()
    expect(fieldStays(next, from)?.was?.top).toBe(top)
  })
  it('its message is drawn no more either: it stays where it comes in', () => {
    const ul = list([200, false]), old = doc.createElement('textarea'), next = doc.createElement('textarea')
    const [message] = Array.from(ul.children)
    message!.append(old)
    ul.append(next)
    const from = sentFrom(old)
    for (const el of [message!, old]) el.getClientRects = () => [] as never
    message!.remove()
    expect(fieldStays(next, from)).toBeNull()
    expect(fieldStays(next, sentFrom(null))).toBeNull()
  })
})

describe('whether he sees the message he just sent from the foot (if not, the line under the field says it)', () => {
  /** A list from 100 to 500 px, 20 of it under a bar, a card in it with its name (40) and its last rows (from 460) pinned; the Request's own last row from 430. */
  const card = (top: number, bottom: number) => {
    doc.body.innerHTML = '<ul><article class="org-thread"><header class="org-thread-head" data-pinned="20px"></header><section data-request="tm-1"><div data-message="tm-1"></div><div class="org-thread-entry-meta" data-pinned></div></section><div class="org-thread-actions" data-pinned></div></article></ul>'
    const set = (css: string, rect: { top: number; bottom: number }) => { const el = doc.querySelector(css)!; el.getBoundingClientRect = () => rect as DOMRect; Object.defineProperty(el, 'offsetHeight', { value: rect.bottom - rect.top }); Object.defineProperty(el, 'offsetWidth', { value: 300 }) }
    set('ul', { top: 100, bottom: 500 })
    Object.defineProperty(doc.querySelector('ul')!, 'scrollHeight', { value: 2000 })
    Object.defineProperty(doc.querySelector('ul')!, 'clientHeight', { value: 400 })
    set('header', { top: 120, bottom: 160 })
    set('.org-thread-actions', { top: 460, bottom: 500 })
    set('.org-thread-entry-meta', { top: 430, bottom: 460 })
    set('[data-message]', { top, bottom })
    return doc.querySelector<HTMLElement>('.org-thread')!
  }
  it.each([
    ['in the middle of what the list shows', 300, 340, true],
    ['higher up than the list shows', -400, -360, false],
    ['behind the card\'s name', 110, 150, false],
    ['half behind it, a line of it in sight', 130, 185, true],
    ['behind the rows pinned at the foot', 425, 465, false],
  ] as const)('%s', (_name, top, bottom, sees) => {
    expect(seesMessage(card(top, bottom), ['local', 'tm-1'])).toBe(sees)
  })
  it('drawn nowhere: no', () => { expect(seesMessage(card(300, 340), ['tm-2'])).toBe(false) })
})
