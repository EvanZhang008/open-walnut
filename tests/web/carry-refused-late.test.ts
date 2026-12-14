/**
 * What is typed after a completion key (web/src/pages/useHomeKeyboard.ts carryTypingToNextBox) is
 * never thrown away while the completion can still be refused: when the carry ends with no box
 * that took the text, a refusal that brings the column back puts the text back in its own box
 * (takeBackCarried).
 *
 * 2026-12-13, clouddev (tests/e2e/browser/keyboard-triage.spec.ts, "a completion refused at once
 * gives what was typed after the key back to its own box"): the server's 409 reached the page
 * 0.7 s after Cmd+Shift+D, past the close's 400 ms tick. The column closed with no next box
 * (the next task had no session), the carry ended holding "still mine" and dropped it; the
 * refusal brought the column back empty.
 */
import { describe, it, expect, beforeEach } from 'vitest'
import { parseHTML } from 'linkedom'

let active: Element | null = null

// The document the module needs, then the module, while the file is collected (no hook limit
// applies there: before-all-cold-import-ratchet.test.ts).
{
  const dom = parseHTML('<html><body></body></html>')
  const g = globalThis as Record<string, unknown>
  Object.assign(g, {
    window: dom.window, document: dom.document, Node: dom.window.Node, HTMLElement: dom.window.HTMLElement,
    HTMLTextAreaElement: dom.window.HTMLTextAreaElement, HTMLInputElement: dom.window.HTMLInputElement,
    Event: dom.window.Event, KeyboardEvent: dom.window.Event, FocusEvent: dom.window.Event,
    CSS: { escape: (s: string) => s },
    requestAnimationFrame: (f: () => void) => setTimeout(f, 0), cancelAnimationFrame: (t: number) => clearTimeout(t),
  })
  if (!g.navigator) g.navigator = { platform: 'MacIntel', userAgent: 'node' }
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => active ?? dom.document.body })
  dom.document.execCommand = () => false
}
const mod = await import('../../web/src/pages/useHomeKeyboard')

/** A column with its composer; the composer's focus() and blur() move `active`, and focus tells the document. */
function column(id: string): HTMLTextAreaElement {
  const col = document.createElement('div')
  col.className = 'main-page-session-column'
  col.setAttribute('data-column-id', id)
  const box = document.createElement('textarea') as HTMLTextAreaElement
  box.className = 'chat-input-textarea'
  let value = ''
  Object.defineProperty(box, 'value', { configurable: true, get: () => value, set: (v: string) => { value = v } })
  Object.defineProperty(box, 'selectionStart', { configurable: true, get: () => value.length })
  Object.defineProperty(box, 'selectionEnd', { configurable: true, get: () => value.length })
  box.setRangeText = (text: string, start: number, end: number) => { value = value.slice(0, start) + text + value.slice(end) }
  box.focus = () => { active = box; const e = new Event('focusin', { bubbles: true }); box.dispatchEvent(e) }
  box.blur = () => { if (active === box) active = null }
  col.appendChild(box)
  document.body.appendChild(col)
  return box
}

function keys(text: string): void {
  for (const key of text) {
    const e = new Event('keydown', { bubbles: true, cancelable: true }) as Event & { key: string }
    Object.assign(e, { key, metaKey: false, ctrlKey: false, altKey: false, isComposing: false })
    window.dispatchEvent(e)
  }
}

beforeEach(() => { document.body.innerHTML = ''; active = null })

describe('the carry of a completion keeps what was typed for a refusal that comes late', () => {
  it('ended with no next box, a refusal puts the text back in its own box', () => {
    const own = column('b')
    own.focus()
    mod.carryTypingToNextBox('b')
    keys('still mine')
    // The tick ended, the column closed, and no box takes the caret next.
    mod.endCarry(false)
    // The refusal brings the column back (drawn anew), and its box takes the caret.
    document.body.innerHTML = ''
    const back = column('b')
    mod.takeBackCarried()
    back.focus()
    expect(back.value).toBe('still mine')
  })

  it('accepted, nothing puts it anywhere, and the next carry starts empty', () => {
    const own = column('b')
    own.focus()
    mod.carryTypingToNextBox('b')
    keys('gone')
    mod.endCarry(false)
    // A later completion: its carry forgets the earlier one's text.
    const c = column('c')
    c.focus()
    mod.carryTypingToNextBox('c')
    mod.endCarry(false)
    document.body.innerHTML = ''
    const back = column('b')
    mod.takeBackCarried()
    back.focus()
    expect(back.value).toBe('')
  })

  it('a chord is the person going elsewhere: what was kept goes, and a later refusal brings nothing', () => {
    const own = column('b')
    own.focus()
    mod.carryTypingToNextBox('b')
    keys('dropped')
    const chord = new Event('keydown', { bubbles: true, cancelable: true }) as Event & { key: string }
    Object.assign(chord, { key: 'k', metaKey: true, ctrlKey: false, altKey: false, isComposing: false })
    window.dispatchEvent(chord)
    mod.endCarry(false)
    document.body.innerHTML = ''
    const back = column('b')
    mod.takeBackCarried()
    back.focus()
    expect(back.value).toBe('')
  })

  it('a character typed with Option or AltGr is typing, not a chord: it is kept', () => {
    // 2026-12-14 review: Option (Mac) and AltGr (Windows) carry altKey (AltGr also ctrlKey), and
    // the carry took them for a chord and dropped everything kept.
    const own = column('b')
    own.focus()
    mod.carryTypingToNextBox('b')
    keys('caf')
    const option = new Event('keydown', { bubbles: true, cancelable: true }) as Event & { key: string }
    Object.assign(option, { key: '\u00e9', metaKey: false, ctrlKey: false, altKey: true, isComposing: false })
    window.dispatchEvent(option)
    const altGr = new Event('keydown', { bubbles: true, cancelable: true }) as Event & { key: string }
    Object.assign(altGr, { key: '@', metaKey: false, ctrlKey: true, altKey: true, isComposing: false, getModifierState: (k: string) => k === 'AltGraph' })
    window.dispatchEvent(altGr)
    expect(option.defaultPrevented && altGr.defaultPrevented).toBe(true)
    mod.endCarry(true)
    expect(own.value).toBe('caf\u00e9@')
  })

  it('Option with a key that types no character is still a chord: what was kept goes', () => {
    const own = column('b')
    own.focus()
    mod.carryTypingToNextBox('b')
    keys('dropped')
    const chord = new Event('keydown', { bubbles: true, cancelable: true }) as Event & { key: string }
    Object.assign(chord, { key: 'ArrowLeft', metaKey: false, ctrlKey: false, altKey: true, isComposing: false })
    window.dispatchEvent(chord)
    mod.endCarry(true)
    expect(own.value).toBe('')
  })

  it('refused during the tick with the caret already elsewhere, nothing is left for a later refusal', () => {
    const own = column('b')
    own.focus()
    mod.carryTypingToNextBox('b')
    keys('xy')
    const other = column('c')
    active = other
    mod.endCarry(true)
    expect(own.value).toBe('')
    document.body.innerHTML = ''
    const back = column('b')
    mod.takeBackCarried()
    back.focus()
    expect(back.value).toBe('')
  })

  it('refused during the tick, the text goes back at once (as before)', () => {
    const own = column('b')
    own.focus()
    mod.carryTypingToNextBox('b')
    keys('ok')
    mod.endCarry(true)
    expect(own.value).toBe('ok')
  })
})
