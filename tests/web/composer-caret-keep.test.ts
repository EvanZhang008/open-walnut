/**
 * A composer replaced under the caret takes it back (web/src/utils/composer-caret-keep.ts), but
 * only when the person did not choose something else first. 2026-11-12: the extension panel's
 * Save as task re-keys its composer after the click on Save, and the new box took the caret back,
 * so the composer stayed grown instead of docking (extension-first-page.spec.ts). A press anywhere
 * outside the box the person typed in is their choice: no remount after it pulls the caret back.
 */
import { afterEach, describe, expect, it } from 'vitest'

class FakeBox {
  isConnected = true
  disabled = false
  value = 'Renew the card'
  selectionStart = 14
  selectionEnd = 14
  dataset: Record<string, string>
  ownerDocument: FakeDoc
  focused = false
  constructor(doc: FakeDoc, key: string) { this.ownerDocument = doc; this.dataset = { draftKey: key } }
  focus() { this.focused = true; this.ownerDocument.activeElement = this }
  setSelectionRange() {}
  contains(n: unknown) { return n === this }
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
  querySelectorAll() { return [] }
  fire(t: string, target: unknown, more: object = {}) { for (const f of this.listeners.get(t) ?? []) f({ target, ...more } as unknown as Event) }
}
// The module checks `instanceof HTMLTextAreaElement` and `instanceof Node`.
Object.assign(globalThis, { HTMLTextAreaElement: FakeBox, Node: Object })

const { initComposerCaretKeep, caretBackOnMount, parkAfterSend, sentFrom, KEEP_MS } = await import('../../web/src/utils/composer-caret-keep')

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
  // focus-unless-typing.test.ts). 2026-12-18: this file had a copy of its own, which read a reset,
  // an image and a hidden input as text boxes the person had moved to.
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
  it('the next letter goes to the box that took its place, unless he pressed that button', () => {
    expect(taken(false)).toBe(true)
    expect(taken(true)).toBe(false)
  })
})

describe('the box he sent from is gone (sentFrom)', () => {
  /** He sends from a card's Reply, the page draws the card without it, and he types on. `page`: the fields there, by the query that finds them. */
  function gone(opts: { state?: string; between?: (doc: FakeDoc) => void; late?: boolean }) {
    const doc = new FakeDoc()
    stop = initComposerCaretKeep({ doc: doc as unknown as Document, now: () => 0 })
    const box = new FakeBox(doc, 'reply:a'), own = new FakeBox(doc, 'card:a'), composer = new FakeBox(doc, 'chat:s')
    Object.assign(box, { closest: (q: string) => (q === '[inert]' ? null : { getAttribute: () => (q.includes('thread') ? 'th-a' : 's-1') }) })
    Object.assign(doc, { querySelectorAll: (q: string) => (q.includes('th-a') ? (opts.state === 'needs' && q.includes(':not([data-state="needs"])') ? [] : [own]) : q.includes('s-1') ? [composer] : [own, composer]) })
    doc.fire('input', box, { type: 'input' })
    if (opts.late) opts.between?.(doc)
    sentFrom(box as unknown as HTMLTextAreaElement)
    if (!opts.late) opts.between?.(doc)
    box.isConnected = false
    doc.activeElement = { tagName: 'SPAN' }
    doc.fire('keydown', doc.activeElement, { key: 'a' })
    return own.focused ? 'the card' : composer.focused ? 'the composer' : 'nowhere'
  }
  const press = (doc: FakeDoc) => doc.fire('pointerdown', { tagName: 'DIV' })
  it('his words go on in the card, never as an answer to a question that waits on it', () => {
    expect(gone({})).toBe('the card')
    expect(gone({ state: 'needs' })).toBe('the composer')
  })
  it('not once he pressed elsewhere, before the send went or after it', () => {
    expect(gone({ between: press })).toBe('nowhere')
    expect(gone({ between: press, late: true })).toBe('nowhere')
  })
})

describe('a send that leaves the focus on a key (parkAfterSend)', () => {
  /** His Enter in a card's Reply at 0 ms, then `then`, then `key` at `at` ms: how often the field was opened again, and whether it has the caret. */
  function typedOn(opts: { key?: string; at?: number; mod?: object; then?: (doc: FakeDoc) => void }) {
    const doc = new FakeDoc()
    let t = 0, opened = 0
    stop = initComposerCaretKeep({ doc: doc as unknown as Document, now: () => t })
    const replyKey = { tagName: 'BUTTON', matches: (q: string) => q.startsWith('button'), focus() { doc.activeElement = this } }
    const field = new FakeBox(doc, 'reply:a')
    parkAfterSend(replyKey as unknown as HTMLElement, () => { opened++; return field as unknown as HTMLTextAreaElement }, 0)
    expect(doc.activeElement).toBe(replyKey)
    opts.then?.(doc)
    t = opts.at ?? 90
    doc.fire('keydown', doc.activeElement, { key: opts.key ?? 'a', ...opts.mod })
    return { opened, focused: field.focused }
  }

  it('the next letter goes back into the field he sent from, once', () => {
    expect(typedOn({})).toEqual({ opened: 1, focused: true })
    expect(typedOn({ then: (doc) => { doc.activeElement = doc.body } }), 'its key drawn anew').toEqual({ opened: 1, focused: true })
    expect(typedOn({ at: 60_000 }), 'after a pause').toEqual({ opened: 1, focused: true })
    expect(typedOn({ then: (doc) => { doc.activeElement = { tagName: 'SPAN' } } }), 'the page put the focus on a label (2026-12-25)').toEqual({ opened: 1, focused: true })
  })

  it.each([
    ['Space presses the key', { key: ' ' }],
    ['Enter presses the key', { key: 'Enter' }],
    ['a shortcut', { mod: { metaKey: true } }],
    ['a press of his since', { then: (doc: FakeDoc) => doc.fire('pointerdown', { tagName: 'DIV' }) }],
    ['Tab since', { then: (doc: FakeDoc) => doc.fire('keydown', doc.activeElement, { key: 'Tab' }) }],
    ['Escape since', { then: (doc: FakeDoc) => doc.fire('keydown', doc.activeElement, { key: 'Escape' }) }],
  ] as const)('%s: the field stays closed', (_what, opts) => {
    expect(typedOn(opts as Parameters<typeof typedOn>[0])).toEqual({ opened: 0, focused: false })
  })
})
