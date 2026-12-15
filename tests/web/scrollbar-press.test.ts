/**
 * The one rule that tells a press on an element's own scrollbar (web/src/utils/scrollbar-press.ts):
 * on the element itself and outside its client box, past its side or its foot. The home list's scroll
 * keeper, the chat's reader anchor and the selection echo tell it by this rule and by no geometry of
 * their own (each had a copy before; the reader anchor's read only the side, the selection echo's
 * took the first pixel past the client box for the client box).
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { pressOnScrollbar } from '../../web/src/utils/scrollbar-press'

const { document, window } = parseHTML('<!DOCTYPE html><html><body></body></html>')

/** A box at (100, 50), 400 by 300 with a 1 px border: its client box 380 by 280 (a 18 px scrollbar
 *  at its side and one at its foot). */
function box(): HTMLElement {
  const el = document.createElement('div')
  Object.defineProperty(el, 'clientLeft', { value: 1 })
  Object.defineProperty(el, 'clientTop', { value: 1 })
  Object.defineProperty(el, 'clientWidth', { value: 380 })
  Object.defineProperty(el, 'clientHeight', { value: 280 })
  el.getBoundingClientRect = () => ({ left: 100, top: 50, right: 500, bottom: 350, width: 400, height: 300, x: 100, y: 50, toJSON() {} }) as DOMRect
  document.body.appendChild(el)
  return el
}

/** Whether a press at (x, y) on `on` is told as one on `el`'s scrollbar. */
function pressed(el: Element, x: number | null, y: number | null, on: Element = el): boolean {
  let told: boolean | null = null
  const listen = (e: Event) => { told = pressOnScrollbar(e, el) }
  el.addEventListener('pointerdown', listen)
  const e = new window.Event('pointerdown', { bubbles: true })
  if (x !== null) Object.defineProperty(e, 'clientX', { value: x })
  if (y !== null) Object.defineProperty(e, 'clientY', { value: y })
  on.dispatchEvent(e)
  el.removeEventListener('pointerdown', listen)
  return told!
}

describe('a press on an element\'s own scrollbar (pressOnScrollbar)', () => {
  it('inside the client box (its padding, the room between or below its rows) is no scrollbar', () => {
    const el = box()
    expect(pressed(el, 300, 200)).toBe(false)
    expect(pressed(el, 101, 51), 'its first pixel inside the border').toBe(false)
  })

  it('past its side, from the first pixel past the client box (the selection echo\'s copy took that pixel for the client box)', () => {
    const el = box()
    // The client box ends at 100 + 1 + 380 = 481.
    expect(pressed(el, 480, 200)).toBe(false)
    expect(pressed(el, 481, 200)).toBe(true)
    expect(pressed(el, 495, 200)).toBe(true)
  })

  it('past its foot: the scrollbar along its bottom (the reader anchor\'s copy read only the side)', () => {
    const el = box()
    // The client box ends at 50 + 1 + 280 = 331.
    expect(pressed(el, 300, 330)).toBe(false)
    expect(pressed(el, 300, 331)).toBe(true)
  })

  it('a press on a node in it, a press with no place (a synthetic event) and an inline element are none', () => {
    const el = box()
    const row = document.createElement('div')
    el.appendChild(row)
    expect(pressed(el, 495, 200, row), 'a node in it').toBe(false)
    expect(pressed(el, null, null), 'no place').toBe(false)
    const inline = document.createElement('span')
    Object.defineProperty(inline, 'clientWidth', { value: 0 })
    inline.getBoundingClientRect = () => ({ left: 0, top: 0, right: 40, bottom: 16, width: 40, height: 16, x: 0, y: 0, toJSON() {} }) as DOMRect
    document.body.appendChild(inline)
    expect(pressed(inline, 30, 8), 'an inline element').toBe(false)
  })

  it('the root: past the viewport, its client box', () => {
    const root = document.documentElement
    Object.defineProperty(root, 'clientWidth', { configurable: true, value: 1280 })
    Object.defineProperty(root, 'clientHeight', { configurable: true, value: 800 })
    expect(pressed(root, 1279, 400)).toBe(false)
    expect(pressed(root, 1280, 400)).toBe(true)
    expect(pressed(root, 600, 800)).toBe(true)
  })

  it('is the only scrollbar geometry of the keeper, the reader anchor and the selection echo', () => {
    const web = path.join(__dirname, '../../web/src')
    for (const file of ['hooks/scroll-anchor-changes.ts', 'components/sessions/reader-anchor.ts', 'utils/selection-echo.ts']) {
      const text = fs.readFileSync(path.join(web, file), 'utf8')
      expect(text, `${file} tells a scrollbar press by the one rule`).toMatch(/pressOnScrollbar\(e, /)
      expect(text, `${file} reads no client box of its own`).not.toMatch(/clientLeft|clientTop/)
    }
  })
})
