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
  ;(globalThis as unknown as Record<string, unknown>).getComputedStyle = () => ({ scrollPaddingTop: '20px' })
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
})
