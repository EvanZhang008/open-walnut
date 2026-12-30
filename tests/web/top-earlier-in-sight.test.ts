/**
 * What a decision above a chat said before, opened under its line, starts in sight by the least scroll of the box it is in
 * (web/src/components/actions/top-give-way.ts earlierInSight; 2026-12-29: at 1280 x 700 and on a phone it opened all below the end
 * of that box, and the press seemed to do nothing). Boxes with made-up places; the page itself: tests/e2e/browser/top-card-half.spec.ts.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { earlierInSight } from '../../web/src/components/actions/top-give-way'
import { waitsWords } from '../../web/src/components/org/WaitsKey'

afterEach(() => vi.unstubAllGlobals())

/** The words' block from `top` to `bottom`, the letter's first paragraph at `text` px and `tall`, in a card that may scroll instead (`card`: its end). */
function put(o: { top: number; bottom: number; text: number; tall?: number; card?: number }) {
  const { document } = parseHTML('<html><body><div id="root"><div id="card"><div id="words"><div class="org-thread-versions-words"><p>Dear members</p></div></div></div></div></body></html>')
  const el = (id: string) => document.getElementById(id) as unknown as HTMLElement
  const place = (x: Element, top: number, bottom: number, scrolls: boolean) => Object.assign(x, { getBoundingClientRect: () => ({ top, bottom, height: bottom - top }), scrollHeight: scrolls ? 1000 : bottom - top, clientHeight: bottom - top, scrollTop: 0, scrolls })
  const inCard = o.card !== undefined
  place(el('root'), 0, 900, false)
  place(el('card'), 0, o.card ?? 900, inCard)
  place(el('words'), o.top, o.bottom, !inCard)
  place(document.querySelector('p')!, o.text, o.text + (o.tall ?? 200), false)
  vi.stubGlobal('getComputedStyle', (x: { scrolls?: boolean }) => ({ overflowY: x.scrolls ? 'auto' : 'visible', lineHeight: '20px', fontSize: '14px' }))
  return { root: el('root'), words: el('words'), card: el('card') }
}
const NONE = () => Infinity

describe('the earlier words of a decision, opened', () => {
  it('in sight already: nothing moves', () => {
    const { root, words } = put({ top: 100, bottom: 200, text: 150 })
    earlierInSight(root, NONE)
    expect(words.scrollTop).toBe(0)
  })
  it('with its first line whole nothing moves for the second', () => {
    const { root, words } = put({ top: 100, bottom: 200, text: 175 })
    earlierInSight(root, NONE)
    expect(words.scrollTop).toBe(0)
  })
  it('below the end of their block: two lines come up, and no more', () => {
    const { root, words } = put({ top: 100, bottom: 200, text: 205 })
    earlierInSight(root, NONE)
    expect(words.scrollTop).toBe(45)
  })
  it('one short line asks for that line alone', () => {
    const { root, words } = put({ top: 100, bottom: 200, text: 205, tall: 20 })
    earlierInSight(root, NONE)
    expect(words.scrollTop).toBe(25)
  })
  it('a block lower than two lines starts at the first of them', () => {
    const { root, words } = put({ top: 100, bottom: 130, text: 140 })
    earlierInSight(root, NONE)
    expect(words.scrollTop).toBe(40)
  })
  it('where the card itself scrolls, they come over what is held at its end', () => {
    const { root, words, card } = put({ top: 100, bottom: 700, text: 260, card: 300 })
    earlierInSight(root, () => 240)
    expect([words.scrollTop, card.scrollTop]).toEqual([0, 60])
  })
})

describe('what the bar says waits on him', () => {
  it('counts what is not in sight, and says where beside a count of what waits elsewhere', () => {
    expect([waitsWords(1), waitsWords(2), waitsWords(1, true)]).toEqual(['1 more waits on you', '2 more wait on you', '1 more on this card'])
  })
})
