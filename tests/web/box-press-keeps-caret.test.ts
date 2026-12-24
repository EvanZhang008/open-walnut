/**
 * A mouse press on an input box's own Send, or on the empty part of its frame, leaves the caret in the
 * words (web/src/utils/composer-caret-keep.ts keepsCaret). 2026-12-24, the typing record: 5 keys on the
 * page body after a click; in Chromium both presses lost every key typed on. In a real browser:
 * tests/e2e/browser/composer-fast-typing.spec.ts "keys typed on after a click on".
 *
 * Members, from the source: every Send of an input box carries `wn-input-send` inside a `wn-input` frame,
 * so a new box is covered by drawing itself as one.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'

const { caretBackOnMount, initComposerCaretKeep, keepsCaret } = await import('../../web/src/utils/composer-caret-keep')

const { document, window } = parseHTML(`<!doctype html><html><body><div role="dialog">
  <div class="wn-input" id="box"><p id="pill">Water the beans</p><textarea id="words"></textarea>
    <div id="row"><button id="plus"><svg id="icon"></svg></button><span id="gap"></span><button class="wn-input-send" id="send"><svg id="arrow"></svg></button></div>
    <div class="wn-overlay"><span id="menu"></span></div><img id="thumb" draggable="true"></div>
  <div class="wn-input" id="other"><textarea></textarea><button class="wn-input-send" id="otherSend"></button></div><p id="page"></p></div></body></html>`)
const el = (id: string) => document.getElementById(id) as unknown as Element

describe('which press leaves the caret', () => {
  it.each(['send', 'arrow', 'row', 'gap', 'box'])('%s: it stays in the words', (id) => { expect(keepsCaret(el(id), el('words'))).toBe(true) })
  it.each(['plus', 'icon', 'menu', 'thumb', 'pill', 'words', 'otherSend', 'page'])('%s: his choice', (id) => { expect(keepsCaret(el(id), el('words'))).toBe(false) })
  it('the caret somewhere else already: the press is left alone', () => { expect(keepsCaret(el('send'), el('plus'))).toBe(false) })
})

describe('the press itself', () => {
  let stop = () => {}
  afterEach(() => stop())
  const press = (pointerType: string, button = 0) => {
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => el('words') })
    stop = initComposerCaretKeep({ doc: document as unknown as Document })
    const event = (type: string, more: object) => Object.assign(new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true, cancelable: true }), more)
    el('send').dispatchEvent(event('pointerdown', { pointerType }))
    const down = event('mousedown', { button })
    el('send').dispatchEvent(down)
    return down.defaultPrevented
  }
  it('a mouse: kept', () => { expect(press('mouse')).toBe(true) })
  it('a finger puts the phone\'s keyboard away as before; another button is no press', () => {
    expect(press('touch')).toBe(false)
    stop()
    expect(press('mouse', 2)).toBe(false)
  })
  it('the box drawn anew by that send takes the caret, as after Enter; after a press elsewhere it does not', () => {
    let on: Element = el('words'), took = 0
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => on })
    Object.assign(globalThis, { HTMLTextAreaElement: el('words').constructor, Node: (window as unknown as { Node: unknown }).Node })
    const draft = (id: string) => Object.assign(document.createElement('textarea'), { id, selectionStart: 0, selectionEnd: 0, setSelectionRange() {}, focus() { took++ } }) as unknown as HTMLTextAreaElement
    for (const [pressed, back] of [['send', 1], ['plus', 0]] as const) {
      took = 0
      stop = initComposerCaretKeep({ doc: document as unknown as Document, now: () => 0 })
      const old = draft('old'), fresh = draft('fresh')
      old.setAttribute('data-draft-key', 'draft:beans'); fresh.setAttribute('data-draft-key', 'draft:beans')
      el('row').before(old as unknown as Node)
      on = old
      const fire = (at: Element, type: string, more = {}) => at.dispatchEvent(Object.assign(new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true, cancelable: true }), more))
      fire(old, 'input')
      fire(el(pressed), 'pointerdown', { pointerType: 'mouse' })
      fire(el(pressed), 'mousedown', { button: 0 })
      on = document.body as unknown as Element
      old.replaceWith(fresh)
      caretBackOnMount(fresh, 100)
      expect(took, pressed).toBe(back)
      fresh.remove()
      stop()
    }
  })
})

it('every Send of an input box stands in a frame the rule knows', () => {
  const root = path.resolve(__dirname, '../../web/src')
  const files = (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx')).map((f) => ({ f, text: fs.readFileSync(path.join(root, f), 'utf8') }))
  const sends = files.filter(({ text }) => /className=[^\n]*\bwn-input-send\b/.test(text))
  expect(sends.length).toBeGreaterThanOrEqual(5)
  expect(sends.filter(({ text }) => !/\bwn-input(?!-)\b/.test(text)).map(({ f }) => f)).toEqual([])
})
