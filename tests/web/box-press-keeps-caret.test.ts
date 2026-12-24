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

const { FINGER_KEEPS, caretBackOnMount, initComposerCaretKeep, keepsCaret } = await import('../../web/src/utils/composer-caret-keep')

const { document, window } = parseHTML(`<!doctype html><html><body><div role="dialog">
  <div class="wn-input" id="box"><p id="pill">Water the beans</p><textarea id="words"></textarea>
    <div id="row"><button id="plus"><svg id="icon"></svg></button><span id="gap"></span><button class="wn-input-send" id="send"><svg id="arrow"></svg></button><button id="more" data-sends-words="" aria-haspopup="menu"></button><button id="stopRow" data-sends-words="" data-stops-turn=""></button></div>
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

/**
 * His own click on Send with the caret anywhere else starts the send from that Send's box: the send disables
 * the key, and the caret would fall to the page (2026-12-24, the chat's box and a thread card's).
 */
describe('his click on Send', () => {
  let stop = () => {}
  afterEach(() => { stop(); el('box').removeAttribute(Object.keys(FINGER_KEEPS)[0]!); el('send').className = 'wn-input-send' })
  /** Where the caret is after a press and its click on `at`, begun with the caret on `from`. */
  const click = (from: Element | null, o: { at?: string; pointer?: string | null; own?: boolean; composing?: boolean | 'ended unsaid' } = {}) => {
    let on: Element | null = from
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => on ?? document.body })
    for (const id of ['words', 'note']) Object.assign(el(id), { focus() { on = el(id) }, getClientRects: () => [{}] })
    stop = initComposerCaretKeep({ doc: document as unknown as Document })
    const at = el(o.at ?? 'send')
    const fire = (to: Element, type: string, more: object = {}) => {
      const e = new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true, cancelable: true })
      for (const [k, v] of Object.entries(more)) Object.defineProperty(e, k, { value: v })
      to.dispatchEvent(e)
      return e
    }
    if (o.composing) fire(from ?? el('words'), 'compositionstart')
    // An engine that ends a composition with no compositionend: the next input says it is over.
    if (o.composing === 'ended unsaid') fire(from ?? el('words'), 'input', { isComposing: false })
    let kept = false
    if (o.pointer !== null) {
      fire(at, 'pointerdown', { pointerType: o.pointer ?? 'mouse' })
      kept = fire(at, 'mousedown', { button: 0 }).defaultPrevented
      // The browser's own way: a pressed key takes the caret.
      if (!kept) on = at
    }
    fire(at, 'click', { isTrusted: o.own ?? true, detail: o.pointer === null ? 0 : 1 })
    return { kept, on: on?.id ?? 'page' }
  }
  it.each([['the page', null], ['another box', 'plus']] as const)('from %s: the caret is in the box before the send', (_name, from) => {
    expect(click(from && el(from))).toEqual({ kept: false, on: 'words' })
  })
  it('Enter on the key itself: the same', () => { expect(click(el('send'), { pointer: null }).on).toBe('words') })
  it('a word still composed: the press is the browser\'s own, and the click puts the caret back', () => {
    expect(click(el('words'), { composing: true })).toEqual({ kept: false, on: 'words' })
  })
  it('a word still composed, where no click brings the caret back: the press holds it as ever', () => {
    expect(click(el('words'), { composing: true, at: 'gap' })).toEqual({ kept: true, on: 'words' })
    stop()
    expect(click(el('words'), { composing: true, at: 'more' })).toEqual({ kept: true, on: 'words' })
  })
  it('a composition that ended with no word of it: the press holds the caret again', () => {
    expect(click(el('words'), { composing: 'ended unsaid' })).toEqual({ kept: true, on: 'words' })
  })
  it('a Send outside its frame is its one box\'s too: from the page, and with a word still composed', () => {
    expect(click(null, { at: 'below' })).toEqual({ kept: false, on: 'note' })
    stop()
    expect(click(el('note'), { at: 'below', composing: true })).toEqual({ kept: false, on: 'note' })
  })
  it('a click code makes for him moves nothing', () => { expect(click(el('plus'), { pointer: null, own: false }).on).toBe('plus') })
  it('only Send: not another key of the box, the key that opens the send menu, its row that stops the turn, nor the Stop that stands in Send\'s place', () => {
    expect(click(null, { at: 'plus' }).on).toBe('plus')
    stop()
    // The caret in the box here would make the next Enter send the words (Enter opens the menu, Enter again closes it).
    expect(click(el('more'), { at: 'more', pointer: null }).on).toBe('more')
    stop()
    expect(click(null, { at: 'more' }).on).toBe('more')
    stop()
    expect(click(null, { at: 'stopRow' }).on).toBe('stopRow')
    stop()
    el('send').className = 'chat-stop-btn-icon wn-input-send'
    expect(click(null).on).toBe('send')
  })
  it('a finger: the keyboard goes as before, but in a box that says a finger keeps the caret', () => {
    expect(click(el('words'), { pointer: 'touch' })).toEqual({ kept: false, on: 'send' })
    stop()
    el('box').setAttribute(Object.keys(FINGER_KEEPS)[0]!, '')
    expect(click(el('words'), { pointer: 'touch' })).toEqual({ kept: true, on: 'words' })
    stop()
    expect(click(null, { pointer: 'touch' }).on).toBe('words')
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
