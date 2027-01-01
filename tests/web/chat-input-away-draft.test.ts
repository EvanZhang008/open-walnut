/**
 * A presence flip never takes what is being typed (docs/plan/walnut-replica-servers-impl.md,
 * WP7 review fix W2). On a host replica's console, a session the Mac runs used
 * to swap its whole composer for the "Your Mac is away" notice, so every flip
 * unmounted ChatInput: the last keystrokes (still in the 300 ms draft debounce),
 * attached images, focus and an IME composition were lost, and the remount
 * replayed the last prefill over the draft. Now the composer stays mounted with
 * `sendBlocked` (send controls hidden), so a flip remounts nothing, and the
 * debounce is flushed on unmount. A composer that MOUNTS with a new prefill still
 * applies it (callers reveal the composer in the same batch as the prefill).
 *
 * The real ChatInput, mounted by react-dom on a linkedom document (the repo has
 * no jsdom). Only its leaf popups and the mic (router + speech hooks) are stubbed;
 * typing and Enter go through the textarea's own React handlers.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: () => null }))
vi.mock('../../web/src/components/chat/MentionPalette', () => ({ MentionPalette: () => null }))
vi.mock('../../web/src/components/chat/FileMentionPopup', () => ({ FileMentionPopup: () => null }))
vi.mock('../../web/src/components/chat/CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('@/commands/index', () => ({ searchCommands: () => [], getCommand: () => undefined }))
vi.mock('@/hooks/useChat', () => ({ MAX_QUEUE_SIZE: 10 }))

import { ChatInput } from '../../web/src/components/chat/ChatInput'
import { discardDraft, sessionDraftKey } from '../../web/src/utils/drafts'
import { sessionStatusStore } from '../../web/src/stores/session-status-store'
import { followDraft, takeFollowedDraft } from '../../web/src/utils/followed-draft'
import { readdirSync, statSync } from 'node:fs'
import path from 'node:path'

class MemoryStorage {
  private m = new Map<string, string>()
  getItem(k: string) { return this.m.has(k) ? this.m.get(k)! : null }
  setItem(k: string, v: string) { this.m.set(k, String(v)) }
  removeItem(k: string) { this.m.delete(k) }
  clear() { this.m.clear() }
}

let doc: Document
let storage: MemoryStorage
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
})
beforeEach(() => {
  storage = new MemoryStorage()
  vi.stubGlobal('localStorage', storage)
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  // Focus retries run on frames; nothing here is about focus, so frames never come.
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('getComputedStyle', () => ({ maxHeight: 'none' }))
})
afterEach(() => { vi.unstubAllGlobals() })

type Props = Parameters<typeof ChatInput>[0]

/** The React props on a DOM node (react-dom keeps them there), to call its own handlers. */
function reactProps(node: Element): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  if (!key) throw new Error('no React props on the node')
  return (node as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key]!
}

function harness() {
  const el = doc.createElement('div')
  doc.body.appendChild(el)
  let root: Root | null = createRoot(el as unknown as Element)
  const seen: string[] = []
  const base: Props = { onSend: vi.fn(), onValueChange: (t: string) => { seen.push(t) } }
  return {
    el,
    seen,
    base,
    async render(props: Partial<Props>) {
      if (!root) root = createRoot(el as unknown as Element)
      await act(async () => { root!.render(createElement(ChatInput, { ...base, ...props } as Props)) })
    },
    async unmount() {
      if (!root) return
      await act(async () => { root!.unmount() })
      root = null
    },
    textarea(): HTMLTextAreaElement {
      const ta = el.querySelector('textarea')
      if (!ta) throw new Error('no textarea')
      return ta as unknown as HTMLTextAreaElement
    },
    async type(text: string) {
      const ta = this.textarea()
      await act(async () => { reactProps(ta as unknown as Element).onChange!({ target: { value: text } }) })
    },
    async enter() {
      const ta = this.textarea()
      await act(async () => {
        reactProps(ta as unknown as Element).onKeyDown!({
          key: 'Enter', shiftKey: false, altKey: false, metaKey: false, ctrlKey: false, keyCode: 13,
          nativeEvent: { isComposing: false }, preventDefault() {},
        })
      })
    },
    last(): string | undefined { return seen[seen.length - 1] },
  }
}

describe('textarea width changes', () => {
  it('fits outside observer delivery, coalesces widths, and cancels a detached textarea', async () => {
    const observers: Array<{ callback: () => void; target?: Element; disconnected: boolean }> = []
    const frames = new Map<number, FrameRequestCallback>()
    let nextFrame = 0
    vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => { frames.set(++nextFrame, callback); return nextFrame })
    vi.stubGlobal('cancelAnimationFrame', (id: number) => { frames.delete(id) })
    vi.stubGlobal('ResizeObserver', class {
      own: typeof observers[number]
      constructor(callback: () => void) { this.own = { callback, disconnected: false }; observers.push(this.own) }
      observe(target: Element) { this.own.target = target }
      unobserve() {}
      disconnect() { this.own.disconnected = true }
    })
    const h = harness()
    try {
      await h.render({ draftKey: 'draft:session:width-change' })
      await h.type('Keep these unsent words')
      frames.clear()
      const ta = h.textarea()
      const own = observers.find((observer) => observer.target === ta)!
      expect(own).toBeDefined()
      let width = 260
      Object.defineProperty(ta, 'clientWidth', { configurable: true, get: () => width })
      Object.defineProperty(ta, 'scrollHeight', { configurable: true, get: () => 64 })
      // Its first delivery: the width it is drawn at (read there, not as it mounts), nothing to fit.
      own.callback()
      expect(frames.size).toBe(0)
      width = 240
      ta.style.height = '40px'
      own.callback()
      expect(ta.style.height).toBe('40px')
      expect(frames.size).toBe(1)
      width = 200
      own.callback()
      expect(ta.style.height).toBe('40px')
      expect(frames.size).toBe(1)
      const [id, callback] = [...frames][0]!
      frames.delete(id)
      await act(async () => { callback(0) })
      expect(ta.style.height).toBe('64px')
      expect(h.last()).toBe('Keep these unsent words')
      own.callback()
      expect(frames.size).toBe(0)
      width = 300
      own.callback()
      expect(frames.size).toBe(1)
      await h.unmount()
      expect(own.disconnected).toBe(true)
      expect(frames.size).toBe(0)
      expect(storage.getItem('draft:session:width-change')).toBe('Keep these unsent words')
    } finally { await h.unmount() }
  })
})

describe('textarea width refitting', () => {
  it('fits width changes outside observer delivery and cancels pending work on unmount', async () => {
    const callbacks: Array<() => void> = []
    const observers: Array<{ observe: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }> = []
    const frames: Array<() => void> = []
    const cancel = vi.fn()
    vi.stubGlobal('ResizeObserver', class {
      observe = vi.fn()
      disconnect = vi.fn()
      constructor(callback: () => void) { callbacks.push(callback); observers.push(this) }
    })
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => { frames.push(callback); return frames.length })
    vi.stubGlobal('cancelAnimationFrame', cancel)
    const h = harness()
    await h.render({ draftKey: 'draft:session:s-resize' })
    const ta = h.textarea()
    let width = 260
    Object.defineProperty(ta, 'clientWidth', { get: () => width, configurable: true })
    Object.defineProperty(ta, 'scrollHeight', { get: () => width < 200 ? 80 : 40, configurable: true })
    const index = observers.findIndex(observer => observer.observe.mock.calls.some(call => call[0] === ta))
    expect(index).toBeGreaterThanOrEqual(0)
    const observer = observers[index]
    const resize = callbacks[index]
    // Its first delivery: the width it is drawn at (read there, not as it mounts), nothing to fit.
    const asked = frames.length
    resize()
    expect(frames).toHaveLength(asked)
    width = 300
    const initial = ta.style.height
    resize()
    expect(ta.style.height).toBe(initial)
    frames.at(-1)!()
    expect(ta.style.height).toBe('40px')
    width = 100
    resize()
    expect(ta.style.height).toBe('40px')
    frames.at(-1)!()
    expect(ta.style.height).toBe('80px')
    const count = frames.length
    resize()
    expect(frames).toHaveLength(count)
    width = 400
    resize()
    const pending = frames.length
    width = 350
    resize()
    // Both widths are one ask in one frame (textarea-fit.ts), fitted at the width the frame reads.
    expect(frames).toHaveLength(pending)
    expect(cancel).not.toHaveBeenCalled()
    frames.at(-1)!()
    expect(ta.style.height).toBe('40px')
    width = 100
    resize()
    const frame = frames.length
    await h.unmount()
    expect(cancel).toHaveBeenCalledWith(frame)
    expect(observer.disconnect).toHaveBeenCalledTimes(1)
  })
})

describe('the draft survives the composer going away', () => {
  it('unmount persists the last keystrokes still inside the debounce', async () => {
    const h = harness()
    await h.render({ draftKey: 'draft:session:s-away-1' })
    await h.type('half a sentence typed just now')
    // Unmounted well inside the 300 ms debounce (a presence flip, a panel closing).
    await h.unmount()
    expect(storage.getItem('draft:session:s-away-1')).toBe('half a sentence typed just now')
    // And the next mount shows it.
    await h.render({ draftKey: 'draft:session:s-away-1' })
    expect(h.last()).toBe('half a sentence typed just now')
    await h.unmount()
  })

  it('a key change writes the previous key\'s last keystrokes under that key', async () => {
    const h = harness()
    await h.render({ draftKey: 'draft:session:s-root' })
    await h.type('root words')
    await h.render({ draftKey: 'draft:session:s-root:q1' })
    expect(storage.getItem('draft:session:s-root')).toBe('root words')
    expect(storage.getItem('draft:session:s-root:q1')).toBeNull()
    await h.unmount()
  })

  it('a session that takes another\'s place takes the words typed there along, the last keystrokes too', async () => {
    const h = harness()
    await h.render({ draftKey: 'draft:session:old' })
    await h.type('typed while the summary was written')
    followDraft('draft:session:old', 'draft:session:new')
    await h.render({ draftKey: 'draft:session:new' })
    expect(h.last()).toBe('typed while the summary was written')
    expect(storage.getItem('draft:session:new')).toBe('typed while the summary was written')
    expect(storage.getItem('draft:session:old')).toBeNull()
    // Once: going back and forth later moves nothing.
    await h.type('')
    await h.render({ draftKey: 'draft:session:old' })
    await h.type('a note for the old one')
    await h.render({ draftKey: 'draft:session:new' })
    expect(h.last()).toBe('')
    expect(storage.getItem('draft:session:old')).toBe('a note for the old one')
    await h.unmount()
  })

  it('a session that a provider began anew keeps the words typed in the box of the one before', async () => {
    const h = harness()
    const status = (sessionId: string, statusRevision: number) => ({
      sessionId, statusRevision, taskId: 'task-anew', process_status: 'idle', activity: null, mode: 'bypass', planCompleted: false,
      archived: false, errorMessage: null, provider: 'cli', engine: 'codex', pendingPermissionTool: null, statusUpdatedAt: new Date().toISOString(),
    })
    const box = (sid: string) => ({ key: sid, draftKey: sessionDraftKey(sid) }) as Partial<Props>
    sessionStatusStore.ingestStatusEvent({ status: status('thread-before', 1) })
    await h.render(box('thread-before'))
    await h.type('typed right after the Stop')
    // The status event of the change; the panel of the new session then takes the old one's place.
    sessionStatusStore.ingestStatusEvent({ status: status('thread-after', 2), previousSessionId: 'thread-before' })
    expect(sessionStatusStore.resolveSessionId('thread-before')).toBe('thread-after')
    await h.render(box('thread-after'))
    expect(h.textarea().value).toBe('typed right after the Stop')
    expect(storage.getItem(sessionDraftKey('thread-after'))).toBe('typed right after the Stop')
    expect(storage.getItem(sessionDraftKey('thread-before'))).toBeNull()
    await h.unmount()
    sessionStatusStore.clearForTesting()
  })

  it('a session replaced twice before a box took the words still gets them', async () => {
    const h = harness()
    storage.setItem('draft:session:first', 'kept under the first')
    followDraft('draft:session:first', 'draft:session:second')
    followDraft('draft:session:second', 'draft:session:third')
    await h.render({ draftKey: 'draft:session:third' })
    expect(h.textarea().value).toBe('kept under the first')
    await h.unmount()
  })

  it('keys pressed between the old box and the new one\'s caret go to the new session, and open no shortcut', async () => {
    const listeners: Array<(e: unknown) => void> = []
    const removed: unknown[] = []
    const real = window
    vi.stubGlobal('window', new Proxy(real, {
      get: (t, k) => k === 'addEventListener' ? (type: string, fn: (e: unknown) => void, capture?: unknown) => { if (type === 'keydown' && capture === true) listeners.push(fn); else real.addEventListener(type, fn as never, capture as never) }
        : k === 'removeEventListener' ? (type: string, fn: (e: unknown) => void) => { if (listeners.includes(fn)) removed.push(fn); else real.removeEventListener(type, fn as never) }
        : Reflect.get(t, k),
    }))
    const frames: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => frames.push(fn))
    let at: unknown = null
    Object.defineProperty(doc, 'activeElement', { configurable: true, get: () => at })
    const h = harness()
    try {
      await h.render({ draftKey: 'draft:session:gap-old' })
      await h.type('Water the see')
      at = h.textarea()
      listeners.length = 0
      followDraft('draft:session:gap-old', 'draft:session:gap-new')
      const press = (key: string, more: Record<string, unknown> = {}) => {
        const e = { key, isComposing: false, ctrlKey: false, metaKey: false, altKey: false, preventDefault: vi.fn(), stopImmediatePropagation: vi.fn(), ...more }
        for (const fn of listeners) fn(e)
        return e
      }
      // The old box still has the caret, and may go in the middle of this very key press: the key is typed into it at once, whole.
      const typedInto: unknown[] = []
      ;(doc as unknown as { execCommand: unknown }).execCommand = (what: string, _ui: boolean, text?: string) => { typedInto.push([what, text]); return true }
      expect(press('Backspace').preventDefault).toHaveBeenCalled()
      expect(press('e').preventDefault).toHaveBeenCalled()
      expect(typedInto).toEqual([['delete', undefined], ['insertText', 'e']])
      await h.type('Water the seed')
      // Another field he went to keeps its keys.
      at = doc.createElement('input')
      expect(press('x').preventDefault).not.toHaveBeenCalled()
      // The old box is gone: onto its draft, to go along with it.
      await h.unmount()
      at = doc.body
      expect(press('l').stopImmediatePropagation).toHaveBeenCalled()
      press('?'); press('Backspace')
      expect(press('k', { metaKey: true }).preventDefault).not.toHaveBeenCalled()
      await h.render({ draftKey: 'draft:session:gap-new' })
      ;(h.textarea() as unknown as { setSelectionRange: () => void }).setSelectionRange = () => {}
      for (const fn of frames.splice(0)) fn(0)
      expect(storage.getItem('draft:session:gap-new')).toBe('Water the seedl')
      expect(h.last()).toBe('Water the seedl')
      // The new box could not take the caret in that frame (a busy machine): the keys are kept until it does.
      expect(removed).not.toContain(listeners[0])
      press('i')
      expect(storage.getItem('draft:session:gap-new')).toBe('Water the seedli')
      at = h.textarea()
      for (const fn of frames.splice(0)) fn(0)
      expect(removed).toContain(listeners[0])
    } finally {
      delete (doc as unknown as Record<string, unknown>).activeElement
      await h.unmount()
    }
  })

  it('a new box that comes late still gets the whole draft, and with no box for a while the page has its keys back', async () => {
    const listeners: Array<(e: unknown) => void> = []
    vi.stubGlobal('window', new Proxy(window, { get: (t, k) => k === 'addEventListener' ? (_: string, fn: (e: unknown) => void) => { listeners.push(fn) } : Reflect.get(t, k) }))
    const clock = vi.spyOn(performance, 'now').mockReturnValue(1_000)
    const box = doc.createElement('textarea')
    box.setAttribute('data-draft-key', 'draft:session:late-old')
    let at: unknown = box
    Object.defineProperty(doc, 'activeElement', { configurable: true, get: () => at })
    try {
      storage.setItem('draft:session:late-old', 'Water the seed')
      followDraft('draft:session:late-old', 'draft:session:late-new')
      at = doc.body
      listeners[0]!({ key: 's', preventDefault() {}, stopImmediatePropagation() {} })
      clock.mockReturnValue(7_000)
      const later = vi.fn()
      listeners[0]!({ key: '?', preventDefault: later, stopImmediatePropagation: later })
      expect(later).not.toHaveBeenCalled()
      expect(takeFollowedDraft('draft:session:late-new')).toMatchObject({ pictures: 'draft:session:late-old' })
      expect(storage.getItem('draft:session:late-new')).toBe('Water the seeds')
    } finally {
      clock.mockRestore()
      delete (doc as unknown as Record<string, unknown>).activeElement
    }
  })

  it('words that cannot be stored for the new session (storage full) stay where they were', async () => {
    storage.setItem('draft:session:from', 'typed there')
    const set = storage.setItem.bind(storage)
    storage.setItem = (k: string, v: string) => { if (k === 'draft:session:full') throw new Error('quota'); set(k, v) }
    const h = harness()
    followDraft('draft:session:from', 'draft:session:full')
    await h.render({ draftKey: 'draft:session:from' })
    await h.render({ draftKey: 'draft:session:full' })
    expect(storage.getItem('draft:session:from')).toBe('typed there')
    await h.unmount()
  })

  it('a draft the new session already holds is never written over: the words that come stand after it', async () => {
    storage.setItem('draft:session:kept', 'already here')
    const h = harness()
    await h.render({ draftKey: 'draft:session:before' })
    await h.type('typed there')
    followDraft('draft:session:before', 'draft:session:kept')
    await h.render({ draftKey: 'draft:session:kept' })
    expect(h.last()).toBe('already here\ntyped there')
    expect(storage.getItem('draft:session:before')).toBeNull()
    await h.unmount()
  })

  it('a composer that mounts with a new prefill applies it (the caller reveals it in the same batch)', async () => {
    const h = harness()
    const key = 'draft:session:s-away-2'
    const quote = 'About src/a.ts line 3: const x = 1'
    await h.render({ draftKey: key, prefillText: quote, prefillNonce: 1 })
    expect(h.last()).toBe(quote)
    expect(storage.getItem(key)).toBe(quote)
    await h.unmount()
  })
})

describe('sendBlocked: the editor stays, the send controls go', () => {
  it('a flip keeps the same textarea and its text, hides send, ignores Enter, and gives send back', async () => {
    const h = harness()
    const onSend = vi.fn()
    const slot = createElement('span', { className: 'controls-slot-probe' }, 'Mode')
    await h.render({ draftKey: 'draft:session:s-away-3', onSend, controlsSlot: slot })
    await h.type('hello there')
    const ta = h.textarea()
    expect(h.el.querySelector('.chat-send-btn-icon')).not.toBeNull()
    expect(h.el.querySelector('.controls-slot-probe')).not.toBeNull()

    await h.render({ draftKey: 'draft:session:s-away-3', onSend, controlsSlot: slot, sendBlocked: true })
    expect(h.textarea()).toBe(ta)
    expect(ta.hasAttribute('disabled')).toBe(false)
    expect(h.last()).toBe('hello there')
    expect(h.el.querySelector('.chat-input-container')!.getAttribute('data-send-blocked')).toBe('true')
    expect(h.el.querySelector('.chat-send-group')).toBeNull()
    expect(h.el.querySelector('.chat-send-btn-icon')).toBeNull()
    expect(h.el.querySelector('.controls-slot-probe')).toBeNull()
    // Enter sends nothing and clears nothing.
    await h.enter()
    expect(onSend).not.toHaveBeenCalled()
    expect(h.last()).toBe('hello there')
    // Typing goes on while blocked.
    await h.type('hello there, still typing')

    await h.render({ draftKey: 'draft:session:s-away-3', onSend, controlsSlot: slot, sendBlocked: false })
    expect(h.textarea()).toBe(ta)
    expect(h.el.querySelector('.chat-input-container')!.hasAttribute('data-send-blocked')).toBe(false)
    const send = h.el.querySelector('.chat-send-btn-icon')!
    await act(async () => { reactProps(send).onClick!() })
    expect(onSend).toHaveBeenCalledWith('hello there, still typing', undefined, { key: 'draft:session:s-away-3', text: 'hello there, still typing', sent: expect.any(Number) })
    await h.unmount()
  })

  it('not blocked renders exactly what a composer without the prop renders (the Mac\'s panel is unchanged)', async () => {
    const a = harness()
    await a.render({ draftKey: 'draft:session:s-same', placeholder: 'Message' })
    const plain = a.el.innerHTML
    await a.unmount()
    const b = harness()
    await b.render({ draftKey: 'draft:session:s-same', placeholder: 'Message', sendBlocked: false })
    expect(b.el.innerHTML).toBe(plain)
    expect(plain).toContain('chat-send-btn-icon')
    expect(plain).not.toContain('data-send-blocked')
    await b.unmount()
  })

  it('the session panel keeps ChatInput mounted while the Mac is away (no swap for the notice)', () => {
    const src = readFileSync(new URL('../../web/src/components/sessions/SessionPanel.tsx', import.meta.url), 'utf8')
    expect(src).not.toMatch(/macSessionAway\s*\?\s*<MacAwayComposer/)
    // sendBlocked starts with the Mac being away (another reason may follow it, after `||`).
    // Self-closed siblings may sit between the notice and the composer (the pending comments
    // tray does, 2026-11-01); a swap or a wrapper that unmounts the composer may not.
    expect(src).toMatch(/\{macSessionAway && <MacAwayComposer \/>\}\s*(?:<[A-Z]\w*\s(?:[^/]|\/(?!>))*?\/>\s*)*<ChatInput\s+(?:\/\/[^\n]*\n\s*)*sendBlocked=\{macSessionAway(?:\}| \|\|)/)
  })
})

// 2026-10-30: closing a draft column removed its key, then the composer's unmount
// flush wrote the debounced words straight back, so the closed draft came back on
// the next load and on every other device.
describe('a draft its owner discarded stays gone', () => {
  it('the unmount flush does not write back words typed before the discard', async () => {
    const h = harness()
    const key = 'draft:new-session:draft:closed-1'
    await h.render({ draftKey: key })
    await h.type('words the user threw away')
    // The owner discards first (the close click), React unmounts the column after.
    discardDraft(key)
    await h.unmount()
    expect(storage.getItem(key)).toBeNull()
  })

  it('words typed after a discard save as usual', async () => {
    const h = harness()
    const key = 'draft:new-session:draft:closed-2'
    await h.render({ draftKey: key })
    await h.type('old words')
    discardDraft(key)
    await h.type('new words after the discard')
    await h.unmount()
    expect(storage.getItem(key)).toBe('new words after the discard')
  })

  it('every web/src owner removes a draft key through discardDraft', () => {
    const root = path.resolve(import.meta.dirname, '../../web/src')
    const files: string[] = []
    const walk = (d: string) => { for (const n of readdirSync(d)) { const p = path.join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(n)) files.push(p) } }
    walk(root)
    const rel = (f: string) => path.relative(root, f).split(path.sep).join('/')
    // The draft store itself, the composer that owns its own pending save, and the
    // load-time sweep of draft columns (it runs before any box mounts).
    const own = new Set(['utils/drafts.ts', 'components/chat/ChatInput.tsx', 'components/sessions/draft-column-persist.ts'])
    const offenders = files
      .filter((f) => !own.has(rel(f)))
      .filter((f) => /(localStorage|store)\.removeItem\(\s*(draftComposerKey|draftColumnKey|draftKey|askAnswerDraftKey)\(/.test(readFileSync(f, 'utf-8')))
      .map(rel)
    expect(offenders, 'remove a draft key with discardDraft (utils/drafts.ts), so a mounted box cannot write it back').toEqual([])
  })

  it('every box with a debounced save drops it when its draft was discarded', () => {
    const root = path.resolve(import.meta.dirname, '../../web/src')
    const files: string[] = []
    const walk = (d: string) => { for (const n of readdirSync(d)) { const p = path.join(d, n); if (statSync(p).isDirectory()) walk(p); else if (/\.tsx?$/.test(n)) files.push(p) } }
    walk(root)
    const debounced = files.filter((f) => /setTimeout\(\s*flush\w*\s*,/.test(readFileSync(f, 'utf-8')))
    expect(debounced.length, 'the ChatInput and useDraft debounces are found').toBeGreaterThanOrEqual(2)
    for (const f of debounced) {
      expect(readFileSync(f, 'utf-8'), `${path.relative(root, f)} flushes a debounced draft save; check discardedSince first`).toMatch(/discardedSince\(/)
    }
  })
})
