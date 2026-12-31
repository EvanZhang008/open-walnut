/**
 * Home and End (Cmd with an arrow too) take a chat to its start or end: one box answers, the one the
 * reader last pressed in or wheeled, and none while the focus is somewhere that keeps the key.
 */
import { afterEach, beforeEach, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import { isToEndKey, isToStartKey, onBoxKeys } from '../../web/src/components/sessions/box-keys'

let document: Document, window: Window & typeof globalThis
let took: string[], offs: Array<() => void>
beforeEach(() => {
  const dom = parseHTML('<html><body><div id="a"><button>open</button></div><div id="b"></div><div id="sheet" tabindex="-1"></div><textarea></textarea></body></html>')
  document = dom.document as unknown as Document
  window = dom.window as unknown as Window & typeof globalThis
  took = []
  offs = ['a', 'b'].map((id) => onBoxKeys(at(`#${id}`), (e) => { if (isToStartKey(e)) { took.push(id); e.preventDefault() } }))
})
afterEach(() => { for (const off of offs) off() })
const at = (sel: string) => document.querySelector(sel) as HTMLElement
const send = (el: Element, type: string, key = '', more: Record<string, unknown> = {}) => el.dispatchEvent(Object.assign(new window.Event(type, { bubbles: true, cancelable: true }), { key, ...more }))

it('the box touched last takes the key, whether by a press or by the wheel', () => {
  send(document.body, 'keydown', 'Home')
  expect(took, 'none touched yet').toEqual([])
  send(at('#a'), 'wheel')
  send(document.body, 'keydown', 'Home')
  send(at('#b'), 'wheel')
  send(document.body, 'keydown', 'Home')
  send(at('#a button'), 'pointerdown')
  send(at('#a button'), 'keydown', 'Home')
  expect(took).toEqual(['a', 'b', 'a'])
})

it.each([['a dialog that has the focus', '#sheet'], ['a text field', 'textarea']])('%s keeps it', (_what, where) => {
  send(at('#a'), 'pointerdown')
  send(at(where), 'keydown', 'Home')
  expect(took).toEqual([])
})

it('a key that extends a selection is none of these', () => {
  const key = (k: string, more = {}) => ({ key: k, shiftKey: false, metaKey: false, ctrlKey: false, ...more }) as KeyboardEvent
  expect([key('Home'), key('ArrowUp', { metaKey: true })].map(isToStartKey)).toEqual([true, true])
  expect([key('Home', { shiftKey: true }), key('ArrowUp', { metaKey: true, shiftKey: true }), key('ArrowUp')].map(isToStartKey)).toEqual([false, false, false])
  expect([key('End'), key('ArrowDown', { metaKey: true }), key('ArrowDown')].map(isToEndKey)).toEqual([true, true, false])
})
