/**
 * A composer that holds the caret when code redraws it under another parent takes the caret back,
 * typed in or not (web/src/utils/composer-caret-keep.ts caretLeftOnUnmount, ChatInput's mount effect).
 *
 * 2026-12-17, thread-decision-card.spec.ts Y under a busy host: after his Follow up the page put the
 * caret in his new box's field (ack-stay-focus.ts focusAfterWords, which follows it for 3 s). Later
 * the task's status changed, its ask left the status's actions, and the card drew its boxes in a
 * Fragment instead of inside the ask card (thread-card-decision.tsx: kind "held" to "behind"), so
 * every box field was mounted anew. The new field had not been typed in, so nothing gave the caret
 * back; the list put it on a group head and the next keys went there.
 *
 * The real ChatInput, mounted by react-dom on a linkedom document (the repo has no jsdom); only its
 * leaf popups and the mic are stubbed. Invented garden data.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, Fragment } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: () => null }))
vi.mock('../../web/src/components/chat/MentionPalette', () => ({ MentionPalette: () => null }))
vi.mock('../../web/src/components/chat/FileMentionPopup', () => ({ FileMentionPopup: () => null }))
vi.mock('../../web/src/components/chat/CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('@/commands/index', () => ({ searchCommands: () => [], getCommand: () => undefined }))
vi.mock('@/hooks/useChat', () => ({ MAX_QUEUE_SIZE: 10 }))

import { ChatInput } from '../../web/src/components/chat/ChatInput'
import { writeDraft } from '../../web/src/utils/drafts'

class MemoryStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}

const BOX = 'draft:thread-follow:th-beans00001:box:tm-beans00002'
let doc: Document
// The focus as a browser keeps it: an element taken off the page leaves it on the body.
let active: Element | null = null
let clock = 0
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.HTMLTextAreaElement = dom.window.HTMLTextAreaElement
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => (active?.isConnected ? active : dom.document.body) })
  const proto = dom.window.HTMLElement.prototype as unknown as Record<string, unknown>
  proto.focus = function focus(this: Element) { active = this }
  // The words and the caret, as a textarea keeps them (linkedom leaves the first words React gives in defaultValue).
  const ta = dom.window.HTMLTextAreaElement.prototype as unknown as Record<string, unknown>
  Object.defineProperty(ta, 'value', { configurable: true, get() { const t = this as { v?: string; defaultValue?: string }; return t.v ?? t.defaultValue ?? '' }, set(x: string) { (this as { v?: string }).v = x } })
  Object.defineProperty(ta, 'selectionStart', { configurable: true, get() { return (this as { s?: number }).s ?? 0 } })
  Object.defineProperty(ta, 'selectionEnd', { configurable: true, get() { return (this as { e?: number }).e ?? 0 } })
  ta.setSelectionRange = function setSelectionRange(this: { s?: number; e?: number }, a: number, b: number) { this.s = a; this.e = b }
})
beforeEach(() => {
  active = null
  clock = 0
  vi.stubGlobal('localStorage', new MemoryStorage())
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('getComputedStyle', () => ({ maxHeight: 'none' }))
  vi.spyOn(performance, 'now').mockImplementation(() => clock)
})
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals() })

/** A card drawing his box's field inside the ask card (held) or straight in the card (behind), as CardDecisionBoxes does. */
function card() {
  const el = doc.createElement('div')
  doc.body.appendChild(el)
  const root: Root = createRoot(el as unknown as Element)
  const field = (draftKey: string) => createElement(ChatInput, { onSend: vi.fn(), draftKey, inputTestId: 'org-thread-box-follow-input' })
  return {
    el,
    async draw(held: boolean, draftKey = BOX) {
      await act(async () => { root.render(held ? createElement('section', null, field(draftKey)) : createElement(Fragment, null, field(draftKey))) })
    },
    field(): HTMLTextAreaElement {
      const ta = el.querySelector('textarea')
      if (!ta) throw new Error('no field')
      return ta as unknown as HTMLTextAreaElement
    },
    async end() { await act(async () => { root.unmount() }); el.remove() },
  }
}

describe('a box field redrawn under his caret keeps it', () => {
  it('the page put the caret in it (nothing typed), the card redraws it 20 s later (a slow server): the new field holds the caret where it was', async () => {
    // Words he left in it before (its draft), the caret placed inside them.
    writeDraft(BOX, 'Bush beans or pole beans')
    const c = card()
    await c.draw(true)
    const before = c.field()
    // focusAfterWords after his Follow up: the caret in the field by code, no key typed.
    before.focus()
    before.setSelectionRange(4, 4)
    clock = 20_000
    // The task's status changed: its ask is no longer among the status's actions, so the boxes leave the ask card.
    await c.draw(false)
    const after = c.field()
    expect(after, 'a new field: the old one was taken off the page').not.toBe(before)
    expect(before.isConnected).toBe(false)
    expect(doc.activeElement, 'the caret in the new field, not on the page').toBe(after)
    expect(after.value, 'its words kept').toBe('Bush beans or pole beans')
    expect([after.selectionStart, after.selectionEnd], 'the caret where it was').toEqual([4, 4])
    await c.end()
  })
  it('his own move first (the caret on a button outside): the redrawn field takes nothing', async () => {
    const c = card()
    const other = doc.createElement('button')
    doc.body.appendChild(other)
    await c.draw(true)
    c.field().focus()
    other.focus()
    clock = 20_000
    await c.draw(false)
    expect(doc.activeElement, 'the button he moved to keeps the caret').toBe(other)
    other.remove()
    await c.end()
  })
  it('a field that did not hold the caret, or one under another draft key: no caret taken', async () => {
    const c = card()
    await c.draw(true)
    clock = 20_000
    await c.draw(false)
    expect(doc.activeElement, 'never held: the page keeps it').toBe(doc.body)
    c.field().focus()
    clock = 40_000
    await c.draw(true, 'draft:thread-follow:th-beans00001:box:tm-beans00003')
    expect(doc.activeElement, 'another box: the page keeps it').toBe(doc.body)
    await c.end()
  })
})
