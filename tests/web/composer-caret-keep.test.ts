/**
 * A composer replaced under the caret takes it back (web/src/utils/composer-caret-keep.ts), but
 * only when the person did not choose something else first. The extension panel's
 * Save as task re-keys its composer after the click on Save; if the new box took the caret back,
 * the composer would stay grown instead of docking (extension-first-page.spec.ts). A press anywhere
 * outside the box the person typed in is their choice: no remount after it pulls the caret back.
 * What a send does to the focus: caret-after-send.test.ts.
 */
import { afterEach, describe, expect, it } from 'vitest'

class FakeBox {
  isConnected = true
  disabled = false
  value = 'Water the beds'
  selectionStart = 14
  selectionEnd = 14
  dataset: Record<string, string>
  ownerDocument: FakeDoc
  focused = false
  constructor(doc: FakeDoc, key: string) { this.ownerDocument = doc; this.dataset = { draftKey: key } }
  focus() { this.focused = true; this.ownerDocument.activeElement = this }
  setSelectionRange() {}
  contains(n: unknown) { return n === this }
  tagName = 'TEXTAREA'
  closest() { return null }
  getClientRects() { return [{}] }
}
class FakeDoc {
  body = { tag: 'body' }
  documentElement = { tag: 'html' }
  activeElement: unknown = this.body
  listeners = new Map<string, Array<(e: Event) => void>>()
  addEventListener(t: string, f: (e: Event) => void) { this.listeners.set(t, [...(this.listeners.get(t) ?? []), f]) }
  removeEventListener(t: string, f: (e: Event) => void) { this.listeners.set(t, (this.listeners.get(t) ?? []).filter((g) => g !== f)) }
  boxes: FakeBox[] = []
  querySelectorAll() { return this.boxes }
  fire(t: string, target: unknown, more: object = {}) { for (const f of this.listeners.get(t) ?? []) f({ target, ...more } as unknown as Event) }
}
// The module checks `instanceof HTMLTextAreaElement` and `instanceof Node`.
Object.assign(globalThis, { HTMLTextAreaElement: FakeBox, Node: Object })

const { KEEP_MS, initComposerCaretKeep, caretBackIn, caretBackOnMount, caretGoesWith } = await import('../../web/src/utils/composer-caret-keep')

let stop: (() => void) | null = null
afterEach(() => { stop?.(); stop = null })

function typedThenReplaced(pressElsewhere: boolean) {
  const doc = new FakeDoc()
  let t = 0
  stop = initComposerCaretKeep({ doc: doc as unknown as Document, now: () => t })
  const old = new FakeBox(doc, 'draft:home')
  doc.fire('input', old)
  t = 100
  if (pressElsewhere) doc.fire('pointerdown', { tag: 'button' })
  // The box is re-keyed: the old one leaves, the caret falls to the body, a new one mounts.
  old.isConnected = false
  doc.activeElement = doc.body
  const fresh = new FakeBox(doc, 'draft:home')
  caretBackOnMount(fresh as unknown as HTMLTextAreaElement, 200)
  return fresh
}

/** Typed in the composer, then an input event somewhere else, then the composer is replaced: does the new box take the caret? */
function typedThenInputElsewhere(elsewhere: { tagName: string; type?: string; isContentEditable?: boolean }) {
  const doc = new FakeDoc()
  let t = 0
  stop = initComposerCaretKeep({ doc: doc as unknown as Document, now: () => t })
  const old = new FakeBox(doc, 'draft:home')
  doc.fire('input', old)
  t = 50
  doc.fire('input', elsewhere)
  t = 100
  old.isConnected = false
  doc.activeElement = doc.body
  const fresh = new FakeBox(doc, 'draft:home')
  caretBackOnMount(fresh as unknown as HTMLTextAreaElement, 200)
  return fresh
}

describe('composer caret keep', () => {
  it('a box replaced while the person types takes the caret back', () => {
    expect(typedThenReplaced(false).focused).toBe(true)
  })
  // The one rule for a place the person types in (focus-unless-typing.ts isTypingPlace, its table in
  // focus-unless-typing.test.ts). The composer uses that shared rule, so a reset, an image and a
  // hidden input do not count as text boxes the person moved to.
  it.each([
    ['a text input', { tagName: 'INPUT', type: 'text' }, false],
    ['a search input', { tagName: 'INPUT', type: 'search' }, false],
    ['an editable region', { tagName: 'DIV', isContentEditable: true }, false],
    ['a reset input', { tagName: 'INPUT', type: 'reset' }, true],
    ['an image input', { tagName: 'INPUT', type: 'image' }, true],
    ['a hidden input', { tagName: 'INPUT', type: 'hidden' }, true],
    ['a checkbox', { tagName: 'INPUT', type: 'checkbox' }, true],
  ])('input on %s after typing in the composer: is the caret still the composer\'s to take back', (_name, elsewhere, takesBack) => {
    expect(typedThenInputElsewhere(elsewhere).focused).toBe(takesBack)
  })
  it('a press outside the box first (a Save button) keeps the person\'s choice: the new box stays unfocused', () => {
    expect(typedThenReplaced(true).focused).toBe(false)
  })
  it('a press inside the box the person types in keeps the rescue armed', () => {
    const doc = new FakeDoc()
    let t = 0
    stop = initComposerCaretKeep({ doc: doc as unknown as Document, now: () => t })
    const old = new FakeBox(doc, 'draft:home')
    doc.fire('input', old)
    doc.fire('pointerdown', old)
    t = 100
    old.isConnected = false
    const fresh = new FakeBox(doc, 'draft:home')
    caretBackOnMount(fresh as unknown as HTMLTextAreaElement, 200)
    expect(fresh.focused).toBe(true)
  })
})

describe('a box drawn away under him after a pause', () => {
  /** He typed at 0 and thought for a minute; his box then went, his caret in it or not, and one of the same key came `after` ms later. */
  const paused = ({ caretIn = true, after = 20, drawn = true }) => {
    const doc = new FakeDoc()
    let t = 0
    stop = initComposerCaretKeep({ doc: doc as unknown as Document, now: () => t })
    const old = new FakeBox(doc, 'decision:a')
    doc.fire('input', old)
    if (caretIn) old.focus()
    t = 60_000
    caretGoesWith(old as unknown as HTMLTextAreaElement)
    old.isConnected = false
    doc.activeElement = doc.body
    const fresh = new FakeBox(doc, 'decision:a')
    doc.boxes = [fresh]
    if (!drawn) fresh.focus = () => {}
    t += after
    caretBackOnMount(fresh as unknown as HTMLTextAreaElement, t)
    return { doc, fresh }
  }
  it('his caret was in it: the box in its place has it', () => { expect(paused({}).fresh.focused).toBe(true) })
  it('his caret comes back where he had moved it since his last letter', () => {
    const doc = new FakeDoc()
    stop = initComposerCaretKeep({ doc: doc as unknown as Document, now: () => 0 })
    const old = new FakeBox(doc, 'decision:a')
    doc.fire('input', old)
    old.focus()
    // Home, or a press inside his words: neither is an input.
    old.selectionStart = old.selectionEnd = 0
    caretGoesWith(old as unknown as HTMLTextAreaElement, 100)
    old.isConnected = false
    doc.activeElement = doc.body
    const fresh = new FakeBox(doc, 'decision:a')
    const put: number[][] = []
    fresh.setSelectionRange = ((from: number, to: number) => { put.push([from, to]) }) as typeof fresh.setSelectionRange
    caretBackOnMount(fresh as unknown as HTMLTextAreaElement, 200)
    expect(put).toEqual([[0, 0]])
  })
  it('his caret was elsewhere: it stays there', () => { expect(paused({ caretIn: false }).fresh.focused).toBe(false) })
  it('one that comes much later takes nothing', () => { expect(paused({ after: KEEP_MS + 1 }).fresh.focused).toBe(false) })
  it('one that could not take the caret as it came has it once it is drawn', () => {
    const { doc, fresh } = paused({ drawn: false })
    fresh.focus = FakeBox.prototype.focus
    caretBackIn({ ownerDocument: doc, querySelectorAll: () => [fresh] } as unknown as Element, 60_100)
    expect(fresh.focused).toBe(true)
  })
  it('one that could not take the caret as it came has it at his next key', () => {
    const { doc, fresh } = paused({ drawn: false })
    expect(doc.activeElement).toBe(doc.body)
    fresh.focus = FakeBox.prototype.focus
    doc.fire('keydown', doc.body, { key: 'a' })
    expect(fresh.focused).toBe(true)
  })
})

describe('a box taken away with the focus put on a button in its place', () => {
  const taken = (press: boolean) => {
    const doc = new FakeDoc()
    let t = 0
    stop = initComposerCaretKeep({ doc: doc as unknown as Document, now: () => t })
    const old = new FakeBox(doc, 'reply:a')
    doc.fire('input', old)
    old.isConnected = false
    const head = { tagName: 'BUTTON' }
    if (press) doc.fire('pointerdown', head)
    doc.activeElement = head
    const fresh = new FakeBox(doc, 'reply:a')
    doc.querySelectorAll = (() => [fresh]) as unknown as FakeDoc['querySelectorAll']
    t = 100
    doc.fire('keydown', head, { key: 'a' })
    return fresh.focused
  }
  it('the next letter goes to the box that took its place, unless that button was pressed', () => {
    expect(taken(false)).toBe(true)
    expect(taken(true)).toBe(false)
  })
})
