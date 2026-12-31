/**
 * The reader's own ways down a chat that the chat hears of by its scrolls alone
 * (web/src/components/sessions/down-by-hand.ts): a drag of its scrollbar, and a scroll key after a click on
 * its text, which goes to the page. A chat read just over its end and loaded anew follows its end again only by
 * the reader's own way down (follow-resume.ts `'place'`), so without these it would stand at the very end and the
 * next reply would run away under the reader. The real chat: tests/e2e/browser/place-kept-while-rows-come.spec.ts.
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
  document.body.innerHTML = '<div id="box"><p id="row">words <button id="in">Reply</button></p></div><div id="box2"><p id="row2">words</p></div><ul role="menu"><li id="item" role="menuitem" tabindex="-1">One</li></ul><textarea id="field"></textarea><button id="out">Other</button>'
  box = el('box')
  row = el('row')
  hand = watchDownByHand(box)
})
afterEach(() => { fire(document.body, 'pointerup'); hand.end(); vi.useRealTimers() })

function fire(on: Element, type: string, more: Record<string, unknown> = {}): void {
  const e = new window.Event(type, { bubbles: true })
  for (const [k, value] of Object.entries(more)) Object.defineProperty(e, k, { value })
  on.dispatchEvent(e)
}
const press = (on: Element): void => { fire(on, 'pointerdown'); fire(on, 'pointerup') }
const el = (id: string): HTMLElement => document.getElementById(id)!
/** Read 50 px over the end, the chat landed there, and a scroll brings it down to its end: whether it follows again. */
const follows = (of: DownByHand = hand): boolean => followResumes({ leftAt: 3850, highestSinceLeft: 3850 }, 3900, 0, of.his(), 'place')

describe('a chat that landed 50 px over its end', () => {
  it('does not follow by a scroll no hand of the reader made', () => {
    expect(follows()).toBe(false)
  })

  it('follows once its scrollbar is dragged down, however long it is held, and by no later scroll', () => {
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
    for (const on of [row, el('in')]) {
      fire(on, 'pointerdown')
      expect(follows(), on.id).toBe(false)
      fire(on, 'pointerup')
    }
  })

  // A dragged divider narrows the chat, and the app scrolls it down to keep the reader's line.
  it('does not by a press held somewhere else, however the chat was pressed before', () => {
    press(box)
    vi.advanceTimersByTime(60_000)
    fire(el('out'), 'pointerdown')
    expect(follows()).toBe(false)
    vi.advanceTimersByTime(5_000)
    expect(follows()).toBe(false)
  })

  it('does not by a press on the chat before the last one, just let go', () => {
    press(box)
    fire(el('out'), 'pointerdown')
    expect(follows()).toBe(false)
  })

  it.each(['End', 'PageDown', 'ArrowDown', ' '])('follows by the key "%s" after a click on its text, with nothing focused', (key) => {
    press(row)
    fire(document.body, 'keydown', { key })
    expect(follows()).toBe(true)
    vi.advanceTimersByTime(READER_DOWN_MS + 100)
    expect(follows()).toBe(false)
  })

  it('by a key only the chat pressed last does', () => {
    const other = watchDownByHand(el('box2'))
    press(row)
    fire(document.body, 'keydown', { key: 'End' })
    expect([follows(), follows(other)]).toEqual([true, false])
    vi.advanceTimersByTime(READER_DOWN_MS + 100)
    press(el('row2'))
    fire(document.body, 'keydown', { key: 'End' })
    expect([follows(), follows(other)]).toEqual([false, true])
    other.end()
  })

  it.each<[string, string, Record<string, unknown>]>([
    ['on a menu item', 'item', { key: 'ArrowDown' }],
    ['on a button outside it', 'out', { key: ' ' }],
    ['typed in a field', 'field', { key: ' ' }],
    ['on a button in it, which it hears itself', 'in', { key: ' ' }],
    ['that goes up', '', { key: 'ArrowUp' }],
    ['that goes up, Space with Shift', '', { key: ' ', shiftKey: true }],
    ['a menu took', '', { key: 'ArrowDown', defaultPrevented: true }],
  ])('does not by a key %s', (_name, on, key) => {
    press(row)
    fire(on ? el(on) : document.body, 'keydown', key)
    expect(follows()).toBe(false)
  })

  it('does not by a key with no press on the chat before it', () => {
    fire(document.body, 'keydown', { key: 'End' })
    expect(follows()).toBe(false)
  })

  it('hears nothing once it ended', () => {
    press(row)
    hand.end()
    fire(document.body, 'keydown', { key: 'End' })
    fire(box, 'pointerdown')
    expect(follows()).toBe(false)
  })
})
