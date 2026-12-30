/**
 * The reader's own ways down a chat that the chat hears of by its scrolls alone
 * (web/src/components/sessions/down-by-hand.ts): its scrollbar in his hand, and a scroll key after he clicked on
 * its text, which goes to the page. A chat read 50 px over its end and loaded anew follows its end again only by
 * his own way down (follow-resume.ts `'place'`), so without these he stood at the very end and the next reply ran
 * away under him (2026-12-30). The real chat: tests/e2e/browser/place-kept-while-rows-come.spec.ts.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { followResumes, READER_DOWN_MS } from '../../web/src/components/sessions/follow-resume'
import { watchDownByHand, type DownByHand } from '../../web/src/components/sessions/down-by-hand'

beforeAll(() => {
  const dom = parseHTML('<html><body></body></html>')
  Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, Element: dom.window.Element, Event: dom.window.Event })
})

let box: HTMLElement
let row: HTMLElement
let hand: DownByHand
beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(100_000)
  document.body.innerHTML = '<div id="box"><p id="row">words <button id="in">Reply</button></p></div><textarea id="field"></textarea><button id="out">Other</button>'
  box = document.getElementById('box')!
  row = document.getElementById('row')!
  hand = watchDownByHand(box)
})
afterEach(() => { fire(document.body, 'pointerup'); hand.end(); vi.useRealTimers() })

function fire(on: Element, type: string, more: Record<string, unknown> = {}): void {
  const e = new window.Event(type, { bubbles: true })
  for (const [k, value] of Object.entries(more)) Object.defineProperty(e, k, { value })
  on.dispatchEvent(e)
}
/** He read 50 px over the end, the chat landed there, and a scroll brings it down to its end: whether it follows again. */
const follows = (): boolean => followResumes({ leftAt: 3850, highestSinceLeft: 3850 }, 3900, 0, hand.his(), 'place')

describe('a chat that landed 50 px over its end', () => {
  it('does not follow by a scroll no hand of his made', () => {
    expect(follows()).toBe(false)
  })

  it('follows once he drags its scrollbar down, however long he holds it, and by no later scroll', () => {
    fire(box, 'pointerdown')
    expect(follows()).toBe(true)
    vi.advanceTimersByTime(20_000)
    expect(follows()).toBe(true)
    fire(box, 'pointerup')
    expect(follows()).toBe(false)
  })

  it('follows by a press on the scrollbar\'s track, let go before the scroll comes', () => {
    fire(box, 'pointerdown')
    fire(box, 'pointerup')
    vi.advanceTimersByTime(READER_DOWN_MS - 100)
    expect(follows()).toBe(true)
    vi.advanceTimersByTime(200)
    expect(follows()).toBe(false)
  })

  it('does not by a press on a row or a button in it', () => {
    for (const el of [row, document.getElementById('in')!]) {
      fire(el, 'pointerdown')
      expect(follows(), el.id).toBe(false)
      fire(el, 'pointerup')
    }
  })

  it.each(['End', 'PageDown', 'ArrowDown', ' '])('follows by the key "%s" with the focus on the page', (key) => {
    fire(document.body, 'keydown', { key })
    expect(follows()).toBe(true)
    vi.advanceTimersByTime(READER_DOWN_MS + 100)
    expect(follows()).toBe(false)
  })

  it('does not by a key that goes up, by one typed in a field, nor by one the chat hears itself', () => {
    fire(document.body, 'keydown', { key: 'ArrowUp' })
    fire(document.body, 'keydown', { key: ' ', shiftKey: true })
    fire(document.getElementById('field')!, 'keydown', { key: ' ' })
    fire(document.getElementById('in')!, 'keydown', { key: ' ' })
    expect(follows()).toBe(false)
  })

  it('hears nothing once it ended', () => {
    hand.end()
    fire(document.body, 'keydown', { key: 'End' })
    fire(box, 'pointerdown')
    expect(follows()).toBe(false)
  })
})
