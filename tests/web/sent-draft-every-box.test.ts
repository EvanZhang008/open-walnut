/**
 * Words a send has taken are never shown again by ANY box of their draft key, and a refused send's
 * words come back in the box that is there now (web/src/utils/drafts.ts shownDraft, settleSentDraft,
 * draftSentBack, onDraftSendNews).
 *
 * 2026-12-03: a thread card left in the frame of its Follow up and was drawn again a frame later,
 * while the send was on its way. The new box read the words the send keeps stored (a reload during a
 * send keeps them) and took the caret back; when the send was accepted, the gone box removed the
 * stored copy, a focused box ignores a removal, and the sent words stayed in the card's box.
 *
 * The real ChatInput, useDraft, draft store and localStorage write mirror, mounted by react-dom on a
 * linkedom document; only the network and leaf popups are stubbed.
 */
import { describe, it, expect, vi, beforeAll, beforeEach, afterEach } from 'vitest'
import { parseHTML } from 'linkedom'

const shim = vi.hoisted(() => {
  class StorageShim {
    #m = new Map<string, string>()
    getItem(k: string) { return this.#m.has(k) ? this.#m.get(k)! : null }
    setItem(k: string, v: string) { this.#m.set(k, String(v)) }
    removeItem(k: string) { this.#m.delete(k) }
    clear() { this.#m.clear() }
    key(i: number) { return [...this.#m.keys()][i] ?? null }
    get length() { return this.#m.size }
  }
  const g = globalThis as unknown as Record<string, unknown>
  Object.defineProperty(g, 'Storage', { value: StorageShim, configurable: true, writable: true })
  const storage = new StorageShim()
  Object.defineProperty(g, 'localStorage', { value: storage, configurable: true, writable: true })
  return { storage: storage as unknown as Storage }
})

vi.mock('@/api/client', () => ({
  apiGet: vi.fn(async () => ({ drafts: {} })),
  apiPut: vi.fn(async () => ({})),
  apiPost: vi.fn(async () => ({})),
}))
vi.mock('@/api/ws', () => ({
  wsClient: new Proxy({}, { get: (_t, prop) => (prop === 'state' ? 'connected' : () => () => {}) }),
}))
vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: () => null }))
vi.mock('../../web/src/components/chat/MentionPalette', () => ({ MentionPalette: () => null }))
vi.mock('../../web/src/components/chat/FileMentionPopup', () => ({ FileMentionPopup: () => null }))
vi.mock('../../web/src/components/chat/CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('@/commands/index', () => ({ searchCommands: () => [], getCommand: () => undefined }))
vi.mock('@/hooks/useChat', () => ({ MAX_QUEUE_SIZE: 10 }))

import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot, type Root } from '../../web/node_modules/react-dom/client.js'
import { ChatInput } from '../../web/src/components/chat/ChatInput'
import { useDraft, type DraftHandle } from '../../web/src/hooks/useDraft'
import {
  bindDraftOrigin, draftSaveMark, draftSentBack, initDraftSync, markDraftSent, onDraftSendNews, readDraft, settleSentDraft, shownDraft,
  unmarkDraftSent, writeDraft, type DraftSendNews,
} from '../../web/src/utils/drafts'
import { wrapLocalStorageWrites } from '../../web/src/utils/ui-prefs-sync'

let doc: Document
beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
  ;(dom.window as unknown as Record<string, unknown>).localStorage = shim.storage
  const home = { pathname: '/', search: '', href: 'http://localhost/' }
  try { Object.defineProperty(dom.window, 'location', { configurable: true, value: home }) } catch { (dom.window as unknown as Record<string, unknown>).location = home }
  wrapLocalStorageWrites()
  await initDraftSync()
})
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'Date'] })
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} })
  vi.stubGlobal('requestAnimationFrame', () => 0)
  vi.stubGlobal('cancelAnimationFrame', () => {})
  vi.stubGlobal('getComputedStyle', () => ({ maxHeight: 'none' }))
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

type Props = Parameters<typeof ChatInput>[0]

function reactProps(node: Element): Record<string, (...args: unknown[]) => unknown> {
  const key = Object.keys(node).find((k) => k.startsWith('__reactProps$'))
  if (!key) throw new Error('no React props on the node')
  return (node as unknown as Record<string, Record<string, (...args: unknown[]) => unknown>>)[key]!
}
function deferred() {
  let resolve!: (ok: boolean) => void
  const promise = new Promise<boolean>((r) => { resolve = r })
  return { promise, resolve }
}
/** One composer, mounted and unmounted at will (a card that leaves and is drawn again). */
function box() {
  const el = doc.createElement('div')
  doc.body.appendChild(el)
  let root: Root | null = null
  const ta = () => el.querySelector('textarea') as unknown as HTMLTextAreaElement
  return {
    async mount(props: Partial<Props>) {
      root = createRoot(el as unknown as Element)
      await act(async () => { root!.render(createElement(ChatInput, { onSend: vi.fn(), ...props } as Props)) })
    },
    async unmount() { await act(async () => { root!.unmount() }); root = null },
    /** What it shows: React writes a mount's text to `defaultValue`, a later change to `value`. */
    text(): string { const t = ta(); return t.value || t.defaultValue || '' },
    textarea: ta,
    async type(text: string) { await act(async () => { reactProps(ta() as unknown as Element).onChange!({ target: { value: text } }) }) },
    async send() { await act(async () => { reactProps(el.querySelector('.chat-send-btn-icon')!).onClick!() }) },
  }
}
/** linkedom has no focus: the caret is on `el` until the returned call. */
function focusOn(el: Element): () => void {
  Object.defineProperty(doc, 'activeElement', { configurable: true, get: () => el })
  return () => { delete (doc as unknown as { activeElement?: unknown }).activeElement }
}
async function wait(ms: number) { await act(async () => { await vi.advanceTimersByTimeAsync(ms) }) }
async function settle(d: ReturnType<typeof deferred>, ok: boolean) { await act(async () => { d.resolve(ok); await d.promise }) }

const WORDS = 'Please check the north field again.'

describe('the draft store: what a box shows for a key', () => {
  it('a send on its way keeps its words stored (a reload keeps them) and shows none', () => {
    const key = 'draft:thread-follow:store-1'
    writeDraft(key, WORDS)
    const mark = markDraftSent(key, WORDS)
    expect(readDraft(key)).toBe(WORDS)
    expect(shownDraft(key)).toBe('')
    // Refused: they are the draft again.
    unmarkDraftSent(key, mark)
    expect(shownDraft(key)).toBe(WORDS)
    writeDraft(key, '')
  })

  it('the same words typed again after the send show, and its settle keeps them', () => {
    const key = 'draft:thread-follow:store-2'
    writeDraft(key, WORDS)
    const mark = markDraftSent(key, WORDS)
    draftSaveMark(key)            // typed in a box of the key after the send
    expect(shownDraft(key)).toBe(WORDS)
    settleSentDraft(key, WORDS, mark)
    expect(readDraft(key)).toBe(WORDS)
    writeDraft(key, '')
  })

  it('accepted: the stored copy goes and every box hears it; other words stored since stay', () => {
    const heard: DraftSendNews[] = []
    const stop = onDraftSendNews((n) => heard.push(n))
    const key = 'draft:thread-follow:store-3'
    writeDraft(key, WORDS)
    const mark = markDraftSent(key, WORDS)
    settleSentDraft(key, WORDS, mark)
    expect(readDraft(key)).toBe('')
    expect(heard).toEqual([{ kind: 'taken', key, text: WORDS, since: mark }])
    // A second send, with other words typed and stored meanwhile: those stay.
    writeDraft(key, WORDS)
    const second = markDraftSent(key, WORDS)
    writeDraft(key, 'the next message')
    settleSentDraft(key, WORDS, second)
    expect(readDraft(key)).toBe('the next message')
    draftSentBack(key, WORDS, second)
    expect(heard.at(-1)).toEqual({ kind: 'back', key, text: WORDS, since: second })
    stop()
    writeDraft(key, '')
  })

  it('a reloaded page (no send in memory) shows the words a send kept stored', async () => {
    const key = 'draft:thread-follow:store-4'
    writeDraft(key, WORDS)
    markDraftSent(key, WORDS)
    vi.resetModules()
    const fresh = await import('../../web/src/utils/drafts')
    expect(fresh.shownDraft(key)).toBe(WORDS)
    writeDraft(key, '')
  })
})

describe('a box drawn again while its send is on its way', () => {
  it('shows nothing during the send, and nothing after it was accepted', async () => {
    const key = 'draft:thread-follow:remount-1'
    const d = deferred()
    const a = box()
    await a.mount({ draftKey: key, onSend: () => d.promise })
    await a.type(WORDS)
    await wait(400)
    await a.send()
    await a.unmount()               // the card leaves in the frame of the send
    const b = box()
    await b.mount({ draftKey: key }) // and is drawn again a frame later
    expect(b.text()).toBe('')
    expect(localStorage.getItem(key)).toBe(WORDS)
    await settle(d, true)
    await wait(500)
    expect(b.text()).toBe('')
    expect(localStorage.getItem(key)).toBeNull()
    await b.unmount()
  })

  it('refused: the words come back in the box drawn now, and stay stored', async () => {
    const key = 'draft:thread-follow:remount-2'
    const d = deferred()
    const a = box()
    await a.mount({ draftKey: key, onSend: () => d.promise })
    await a.type(WORDS)
    await wait(400)
    await a.send()
    await a.unmount()
    const b = box()
    await b.mount({ draftKey: key })
    expect(b.text()).toBe('')
    await settle(d, false)
    await wait(500)
    expect(b.text()).toBe(WORDS)
    expect(localStorage.getItem(key)).toBe(WORDS)
    await b.unmount()
    // A box drawn after the refusal reads them from the store.
    const c = box()
    await c.mount({ draftKey: key })
    expect(c.text()).toBe(WORDS)
    await c.unmount()
    writeDraft(key, '')
  })

  it('words typed in it during the send stay, and the sent ones never come back', async () => {
    const key = 'draft:thread-follow:remount-3'
    const d = deferred()
    const a = box()
    await a.mount({ draftKey: key, onSend: () => d.promise })
    await a.type(WORDS)
    await wait(400)
    await a.send()
    await a.unmount()
    const b = box()
    await b.mount({ draftKey: key })
    // He types on from what the box shows (a person's keys add to it).
    await b.type(`${b.text()}and the south field too`)
    await settle(d, true)
    await wait(500)
    expect(b.text()).toBe('and the south field too')
    expect(localStorage.getItem(key)).toBe('and the south field too')
    await b.unmount()
    writeDraft(key, '')
  })

  it('the same words typed again in it during the send stay too', async () => {
    const key = 'draft:thread-follow:remount-4'
    const d = deferred()
    const a = box()
    await a.mount({ draftKey: key, onSend: () => d.promise })
    await a.type(WORDS)
    await wait(400)
    await a.send()
    await a.unmount()
    const b = box()
    await b.mount({ draftKey: key })
    await b.type(WORDS)
    await wait(400)
    await settle(d, true)
    await wait(500)
    expect(b.text()).toBe(WORDS)
    expect(localStorage.getItem(key)).toBe(WORDS)
    await b.unmount()
    writeDraft(key, '')
  })
})

describe('a refused send from a box with no row of its own (a card\'s, a dock\'s, a notes chat\'s box)', () => {
  it('its words come back in front of words typed since, in the box drawn in place of the sender', async () => {
    const key = 'draft:thread-follow:refused-1'
    const d = deferred()
    const a = box()
    await a.mount({ draftKey: key, onSend: () => d.promise })
    await a.type(WORDS)
    await wait(400)
    await a.send()
    await a.unmount()
    const b = box()
    await b.mount({ draftKey: key })
    await b.type('and the south field too')
    await settle(d, false)
    await wait(500)
    expect(b.text()).toBe(`${WORDS}\n\nand the south field too`)
    expect(localStorage.getItem(key)).toBe(`${WORDS}\n\nand the south field too`)
    await b.unmount()
    writeDraft(key, '')
  })

  it('and in the sender itself when it is still there', async () => {
    const key = 'draft:thread-follow:refused-2'
    const d = deferred()
    const a = box()
    await a.mount({ draftKey: key, onSend: () => d.promise })
    await a.type(WORDS)
    await wait(400)
    await a.send()
    await a.type('typed during the send')
    await settle(d, false)
    await wait(500)
    expect(a.text()).toBe(`${WORDS}\n\ntyped during the send`)
    expect(localStorage.getItem(key)).toBe(`${WORDS}\n\ntyped during the send`)
    await a.unmount()
    writeDraft(key, '')
  })

  it('with no box left, they go in front of the stored draft', async () => {
    const key = 'draft:thread-follow:refused-3'
    const d = deferred()
    const a = box()
    await a.mount({ draftKey: key, onSend: () => d.promise })
    await a.type(WORDS)
    await wait(400)
    await a.send()
    await a.unmount()
    // Typed in a box that is gone too (another window wrote it, as a box's save does).
    draftSaveMark(key)
    writeDraft(key, 'written meanwhile')
    await settle(d, false)
    expect(localStorage.getItem(key)).toBe(`${WORDS}\n\nwritten meanwhile`)
    writeDraft(key, '')
  })
})

describe('a refused send whose row keeps its words (the session composer)', () => {
  it('words typed during the send stay in the box alone; the refused words live in their row', async () => {
    const key = 'draft:session:row-1'
    const d = deferred()
    const a = box()
    // The session send binds the words to its user line: its failed bubble (Retry) holds them.
    await a.mount({ draftKey: key, onSend: (_t, _i, origin) => { if (origin) bindDraftOrigin(origin, 'sid-row-1', 'uuid-row-1'); return d.promise } })
    await a.type(WORDS)
    await wait(400)
    await a.send()
    await a.type('the next question')
    await settle(d, false)
    await wait(500)
    expect(a.text()).toBe('the next question')
    await a.unmount()
    writeDraft(key, '')
  })
})

describe('two boxes of one key on screen at once', () => {
  it('a send accepted from one empties the other, even when the other has the caret', async () => {
    const key = 'draft:thread-follow:two-1'
    const d = deferred()
    const a = box()
    const b = box()
    await a.mount({ draftKey: key, onSend: () => d.promise })
    await b.mount({ draftKey: key })
    await a.type(WORDS)
    await wait(400)
    expect(b.text()).toBe(WORDS)
    // The other box has the caret: a removal of the stored draft does not reach a focused box.
    const other = b.textarea()
    const caret = focusOn(other)
    await a.send()
    await settle(d, true)
    await wait(500)
    expect(a.text()).toBe('')
    expect(b.text()).toBe('')
    expect(localStorage.getItem(key)).toBeNull()
    caret()
    await a.unmount()
    await b.unmount()
  })

  it('useDraft boxes: a send cleared in one empties the other, unless typed in since', async () => {
    const key = 'draft:question:two-2'
    const refs: Array<{ current: DraftHandle | null }> = [{ current: null }, { current: null }]
    const Probe = ({ i }: { i: number }) => { refs[i]!.current = useDraft(key); return null }
    const el = doc.createElement('div')
    doc.body.appendChild(el)
    const root = createRoot(el as unknown as Element)
    await act(async () => { root.render([createElement(Probe, { i: 0, key: 'a' }), createElement(Probe, { i: 1, key: 'b' })]) })
    await act(async () => { refs[0]!.current!.setText(WORDS) })
    await wait(400)
    expect(refs[1]!.current!.text).toBe(WORDS)
    // The second box has the caret (its element carries the key): a change elsewhere never reaches it.
    const field = doc.createElement('textarea')
    field.setAttribute('data-draft-key', key)
    const caret = focusOn(field as unknown as Element)
    await act(async () => { refs[0]!.current!.clear(key, WORDS) })
    expect(refs[0]!.current!.text).toBe('')
    expect(refs[1]!.current!.text).toBe('')
    caret()
    // Typed again in the second box, then a late clear of the first send: the new words stay.
    await act(async () => { refs[1]!.current!.setText('the next answer') })
    await wait(400)
    await act(async () => { refs[0]!.current!.clear(key, WORDS) })
    expect(refs[1]!.current!.text).toBe('the next answer')
    expect(readDraft(key)).toBe('the next answer')
    await act(async () => { root.unmount() })
    writeDraft(key, '')
  })

  it('useDraft boxes: the same words typed again in the other box during the send stay', async () => {
    const key = 'draft:question:two-3'
    const refs: Array<{ current: DraftHandle | null }> = [{ current: null }, { current: null }]
    const Probe = ({ i }: { i: number }) => { refs[i]!.current = useDraft(key); return null }
    const el = doc.createElement('div')
    doc.body.appendChild(el)
    const root = createRoot(el as unknown as Element)
    await act(async () => { root.render([createElement(Probe, { i: 0, key: 'a' }), createElement(Probe, { i: 1, key: 'b' })]) })
    await act(async () => { refs[0]!.current!.setText(WORDS) })
    await wait(400)
    expect(refs[1]!.current!.text).toBe(WORDS)
    // The first box's send is on its way; the person types in the second box (it has the caret),
    // changes the words and types them again, the same.
    const field = doc.createElement('textarea')
    field.setAttribute('data-draft-key', key)
    const caret = focusOn(field as unknown as Element)
    await act(async () => { refs[1]!.current!.setText('Please') })
    await act(async () => { refs[1]!.current!.setText(WORDS) })
    await wait(400)
    // Accepted: the first box clears; the words typed again are the person's next draft.
    await act(async () => { refs[0]!.current!.clear(key, WORDS) })
    expect(refs[0]!.current!.text).toBe('')
    expect(refs[1]!.current!.text).toBe(WORDS)
    expect(readDraft(key)).toBe(WORDS)
    caret()
    await act(async () => { root.unmount() })
    writeDraft(key, '')
  })
})
