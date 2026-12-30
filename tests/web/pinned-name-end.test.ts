/**
 * How far down a Request's name reaches while it is pinned under its card's own (web/src/components/org/keys-below.ts nameEnd).
 * It is read off the card's name as it stands: the page tells it to the CSS a frame later, and a fit that went by what was told
 * dropped itself on the next look, so the options of a floating card went up and down without end (2026-12-30). Boxes with made-up
 * places; the page itself: tests/e2e/browser/top-card-half.spec.ts ("stands still once open").
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { nameEnd } from '../../web/src/components/org/keys-below'

afterEach(() => vi.unstubAllGlobals())

/** A card's name `head` px tall at `top`, a Request's name 36 px tall which the CSS still pins at `told`. */
function put(head: number, told: number, position = 'sticky') {
  const { document } = parseHTML('<html><body><li class="org-thread"><div class="org-thread-head"></div><div class="org-request-title"></div></li></body></html>')
  const [card, own, name] = ['.org-thread', '.org-thread-head', '.org-request-title'].map((s) => document.querySelector(s) as unknown as HTMLElement)
  Object.assign(own!, { offsetWidth: 300, offsetHeight: head, css: { position: 'sticky', top: '-6px' } })
  Object.assign(name!, { offsetWidth: 300, offsetHeight: 36, css: { position, top: `${told}px` } })
  vi.stubGlobal('getComputedStyle', (x: { css?: Record<string, string> }) => ({ getPropertyValue: () => '', ...x.css }))
  return nameEnd(card!, name!)
}

describe('a Request\'s name pinned under its card\'s own', () => {
  it('ends under the name as tall as it is now, whatever height was told before', () => {
    expect([put(92, 30), put(92, 86)]).toEqual([122, 122])
    expect([put(36, 30), put(36, 86)]).toEqual([66, 66])
  })
  it('covers nothing where it is not pinned', () => {
    expect(put(92, 86, 'static')).toBe(0)
  })
})
