/**
 * A list that comes back while the card that was being read is still a title (web/src/components/org/thread-focus.ts
 * whileSettling, `waits`): an input that picks no other place ends nothing until that card is drawn. The place is
 * taken once more as it is, and then that input ends it. An input that does pick a place ends it at once.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'

let resized: () => void = () => {}
const dom = parseHTML('<!DOCTYPE html><html><head></head><body><div id="list"></div><textarea></textarea></body></html>')
Object.assign(globalThis, {
  window: dom.window,
  document: dom.document,
  requestAnimationFrame: () => 1,
  cancelAnimationFrame: () => {},
  ResizeObserver: class { constructor(run: () => void) { resized = run } observe() {} disconnect() { resized = () => {} } },
})
const { whileSettling } = await import('../../web/src/components/org/thread-focus')
const { tellKeepers } = await import('../../web/src/hooks/scroll-jump')

beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] }) })
afterEach(() => { vi.useRealTimers() })

const press = (on: Element) => on.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('pointerdown', { bubbles: true }))
const list = () => document.getElementById('list')!
const chat = () => document.querySelector('textarea')!

describe('a list settling with the card he reads still a title', () => {
  it('a press beside the list ends it only once that card has its place', () => {
    let title = true
    const align = vi.fn(), ended = vi.fn()
    whileSettling(list(), align, ended, [], (e) => title && !(e && list().contains(e.target as Element)))
    press(chat())
    resized()
    expect(ended).not.toHaveBeenCalled()
    title = false
    resized()
    expect(align, 'taken as the card is drawn').toHaveBeenCalledTimes(2)
    expect(ended).toHaveBeenCalledTimes(1)
    resized()
    expect(align, 'never again after it').toHaveBeenCalledTimes(2)
  })

  it('a press in the list ends it at once, and so does any with nothing to wait for', () => {
    for (const waits of [(e?: Event) => !(e && list().contains(e.target as Element)), undefined]) {
      const ended = vi.fn()
      whileSettling(list(), () => {}, ended, [], waits)
      press(list())
      expect(ended).toHaveBeenCalledTimes(1)
    }
  })

  it('his jump to a card of the list ends it at once, though the press that asked for it was beside the list', () => {
    const align = vi.fn(), ended = vi.fn(), card = list().appendChild(document.createElement('p'))
    whileSettling(list(), align, ended, [], (e) => !(e && list().contains(e.target as Element)))
    press(chat())
    expect(ended).not.toHaveBeenCalled()
    tellKeepers(card)
    expect(ended).toHaveBeenCalledTimes(1)
    resized()
    expect(align).not.toHaveBeenCalled()
  })

  it('a second press beside the list is asked of again', () => {
    const waits = vi.fn((e?: Event) => !(e && list().contains(e.target as Element))), ended = vi.fn()
    whileSettling(list(), () => {}, ended, [], waits)
    press(chat()); press(chat())
    expect(ended).not.toHaveBeenCalled()
    press(list())
    expect(ended).toHaveBeenCalledTimes(1)
  })
})
