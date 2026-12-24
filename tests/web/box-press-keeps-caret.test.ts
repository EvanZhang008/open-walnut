/**
 * A mouse press on an input box's own Send, or on the empty part of its frame, leaves the caret in the
 * words (web/src/utils/composer-caret-keep.ts keepsCaret). 2026-12-24, the typing record: 5 keys on the
 * page body after a click; in Chromium both presses lost every key typed on. In a real browser:
 * tests/e2e/browser/composer-fast-typing.spec.ts "keys typed on after a click on".
 *
 * Members, from the source: every key that sends (its words say Send, Submit, Reply, Ask or Post, or it
 * draws the send arrow) in a composer, which is a button that waits on dictation (dictationWaitProps, on
 * every composer with a mic: send-waits-for-dictation-ratchet.test.ts). It is an input box's own Send
 * (`wn-input-send`), or says `data-sends-words`, or is listed below with why the caret may go.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parseHTML } from 'linkedom'
import ts from 'typescript'

const { caretBackOnMount, initComposerCaretKeep, keepsCaret } = await import('../../web/src/utils/composer-caret-keep')

const { document, window } = parseHTML(`<!doctype html><html><body><div role="dialog">
  <div class="wn-input" id="box"><p id="pill">Water the beans</p><textarea id="words"></textarea>
    <div id="row"><button id="plus"><svg id="icon"></svg></button><span id="gap"></span><button class="wn-input-send" id="send"><svg id="arrow"></svg></button></div>
    <div class="wn-overlay"><span id="menu"></span></div><img id="thumb" draggable="true"></div>
  <div class="wn-input" id="other"><textarea></textarea><button class="wn-input-send" id="otherSend"></button></div><p id="page"></p></div><section><div class="wn-input"><textarea id="note"></textarea></div><p><button id="cancel"></button><button id="below" data-sends-words=""></button></p></section></body></html>`)
const el = (id: string) => document.getElementById(id) as unknown as Element

describe('which press leaves the caret', () => {
  it.each(['send', 'arrow', 'row', 'gap', 'box'])('%s: it stays in the words', (id) => { expect(keepsCaret(el(id), el('words'))).toBe(true) })
  it.each(['plus', 'icon', 'menu', 'thumb', 'pill', 'words', 'otherSend', 'page'])('%s: his choice', (id) => { expect(keepsCaret(el(id), el('words'))).toBe(false) })
  it('a Send under its box is that box\'s own; its Cancel, and a Send of another box, are not', () => {
    expect(keepsCaret(el('below'), el('note'))).toBe(true)
    expect(keepsCaret(el('cancel'), el('note'))).toBe(false)
    expect(keepsCaret(el('below'), el('words'))).toBe(false)
  })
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

/** A Send whose box goes with it, or whose fields keep his words only as the caret leaves them. */
const LEAVES: Record<string, string> = {
  'apps/mail/compose/ComposerPanel.tsx': 'an address typed is taken as the caret leaves its field, before the send reads it; the composer closes on the send',
  'components/common/PermissionAnswerForm.tsx': 'the question closes with its answer',
  'components/sessions/PromptCards.tsx': 'the question closes with its answer',
}

describe('every Send in the source', () => {
  const root = path.resolve(__dirname, '../../web/src')
  const sends: Array<{ file: string; tag: string }> = []
  for (const file of (fs.readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.tsx'))) {
    const text = fs.readFileSync(path.join(root, file), 'utf8')
    if (!text.includes('dictationWaitProps(')) continue
    const src = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX)
    const visit = (n: ts.Node): void => {
      if (ts.isJsxElement(n) && /^[bB]utton$/.test(n.openingElement.tagName.getText())) {
        const tag = n.openingElement.getText(), words = n.children.map((c) => c.getText()).join(' ')
        if (tag.includes('dictationWaitProps(') && /\b(send|sending|submit|reply|ask|post)\b|ICON_SEND/i.test(words)) sends.push({ file, tag })
      }
      ts.forEachChild(n, visit)
    }
    visit(src)
  }
  const keeps = (tag: string) => /\bwn-input-send\b|\bdata-sends-words\b|onMouseDown=\{\(e\) => e\.preventDefault\(\)\}/.test(tag)

  it('keeps the caret, or says why it may go', () => {
    expect(sends.length).toBeGreaterThanOrEqual(12)
    expect(sends.filter((s) => !keeps(s.tag) && !LEAVES[s.file]).map((s) => `${s.file}: ${s.tag.slice(0, 120)}`),
      'a Send takes the caret out of the words, and what he types on is lost: add data-sends-words').toEqual([])
  })
  it('lists no file without such a Send', () => {
    expect(Object.keys(LEAVES).filter((f) => !sends.some((s) => s.file === f && !keeps(s.tag)))).toEqual([])
  })
  it('a wn-input-send stands in a frame', () => {
    const files = [...new Set(sends.filter((s) => s.tag.includes('wn-input-send')).map((s) => s.file))]
    expect(files.length).toBeGreaterThanOrEqual(5)
    expect(files.filter((f) => !/\bwn-input(?!-)\b/.test(fs.readFileSync(path.join(root, f), 'utf8')))).toEqual([])
  })
})
