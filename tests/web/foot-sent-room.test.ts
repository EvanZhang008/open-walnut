/**
 * His sentence from a card's foot comes in over the field, and the words above it go up for it as in a chat, but never so far
 * that a message he has not read leaves the top of the list (web/src/components/org/foot-sent.ts roomOverUnread). Invented data.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

const { roomOverUnread } = await import('../../web/src/components/org/foot-sent')
let doc: Document
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  doc = dom.document as unknown as Document
  ;(globalThis as unknown as Record<string, unknown>).getComputedStyle = (el: Element) => ({ scrollPaddingTop: '20px', position: el.hasAttribute('data-pinned') ? 'sticky' : 'static' })
})
afterEach(() => { doc.body.innerHTML = '' })

/** A list from 100 to 500 px, its rows pinned over its first 20, with messages at `tops`, each unread or read. */
function list(...rows: Array<[top: number, unread: boolean]>): Element {
  doc.body.innerHTML = `<ul>${rows.map(([top, unread]) => `<li class="org-request-response" data-top="${top}">${unread ? '<button data-testid="org-response-ack"></button>' : ''}</li>`).join('')}</ul>`
  const at = (el: Element, top: number, bottom: number) => { el.getBoundingClientRect = () => ({ top, bottom }) as DOMRect }
  at(doc.querySelector('ul')!, 100, 500)
  for (const li of Array.from(doc.querySelectorAll('li'))) at(li, Number(li.getAttribute('data-top')), 999)
  return doc.querySelector('ul')!
}

describe('how far the list goes up for a sentence of his', () => {
  it.each([
    ['nothing unread: as far as it needs', [[130, false]], Infinity],
    ['one unread near the top: only what keeps it in sight', [[150, true], [300, true]], 30],
    ['one partly over the top already: no limit of its own', [[90, true], [300, true]], 180],
    ['one below what the list shows', [[520, true]], Infinity],
  ] as const)('%s', (_name, rows, room) => {
    expect(roomOverUnread(list(...rows.map(([a, b]) => [a, b] as [number, boolean])))).toBe(room)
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
    card.innerHTML = '<header class="org-thread-head" data-pinned></header>'
    request.innerHTML = '<div class="org-request-title" data-pinned></div>'
    request.append(...Array.from(ul.children))
    card.append(request)
    ul.append(card)
    const tall = (el: Element, px: number) => { Object.defineProperty(el, 'offsetHeight', { value: px }); Object.defineProperty(el, 'offsetWidth', { value: 300 }) }
    tall(card.querySelector('.org-thread-head')!, name)
    tall(card.querySelector('.org-request-title')!, title)
    expect(roomOverUnread(ul as HTMLElement)).toBe(room)
  })
})
