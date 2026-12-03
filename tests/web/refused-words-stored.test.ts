/**
 * After a send, every box of its draft key and the stored draft agree, and no word is lost
 * (web/src/utils/drafts.ts writeDraft, draftTaking, draftSentBack; ChatInput's send news).
 *
 * 2026-12-03, an independent review of the sent-words fix found four orders that hid or lost words:
 *  - a refused send's words came back on screen but were not stored when the box drawn in place of
 *    the sender was empty (typed and emptied, or a file picked): the next redraw or reload lost them;
 *  - after an accepted send, the same words written again into the key by anything but typing (a
 *    prefill) were hidden as a copy of the send, and the prefilled box emptied itself;
 *  - a second box of the key already on screen kept showing the sent words during the send, and
 *    words typed after them went out with them a second time;
 *  - a refused send whose box was gone did not bring its kept files back in front of files picked in
 *    the box drawn meanwhile.
 *
 * The real ChatInput, useDraft, draft store and localStorage write mirror on a linkedom document.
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
import { draftSaveMark, initDraftSync, markDraftSent, settleSentDraft, shownDraft, writeDraft } from '../../web/src/utils/drafts'
import { rawLocalStorage, wrapLocalStorageWrites } from '../../web/src/utils/ui-prefs-sync'
import { composerHarness, deferred } from './helpers/composer-box'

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
const { box, focusOn, advanceClock, settle } = composerHarness<Props>(() => ({ doc, createElement, act, createRoot, ChatInput }))

const WORDS = 'Please check the north field again.'
const stored = (key: string) => localStorage.getItem(key)

describe('a refused send is shown AND stored, whatever the box drawn meanwhile held', () => {
  async function sendFromGoneCard(key: string, d: ReturnType<typeof deferred>) {
    const a = box()
    await a.mount({ draftKey: key, onSend: () => d.promise })
    await a.type(WORDS)
    await advanceClock(400)
    await a.send()
    await a.unmount()
  }

  it('the box was typed in and emptied again during the send', async () => {
    const key = 'draft:thread-follow:stored-1'
    const d = deferred()
    await sendFromGoneCard(key, d)
    const b = box()
    await b.mount({ draftKey: key })
    await b.type('x')
    await b.type('')
    await advanceClock(400)
    expect(stored(key)).toBeNull()
    await settle(d, false)
    await advanceClock(500)
    expect(b.text()).toBe(WORDS)
    expect(stored(key)).toBe(WORDS)
    await b.unmount()
    expect(stored(key)).toBe(WORDS)
    writeDraft(key, '')
  })

  it('a file was picked in the box during the send (no words)', async () => {
    const key = 'draft:thread-follow:stored-2'
    const d = deferred()
    await sendFromGoneCard(key, d)
    const b = box()
    await b.mount({ draftKey: key })
    // What picking a file does to the draft (ChatInput addFiles): an edit, newer than the send.
    draftSaveMark(key)
    await settle(d, false)
    await advanceClock(500)
    expect(b.text()).toBe(WORDS)
    expect(stored(key)).toBe(WORDS)
    await b.unmount()
    expect(stored(key)).toBe(WORDS)
    writeDraft(key, '')
  })

  it('no box is left: the store keeps them in front of what it holds', async () => {
    const key = 'draft:thread-follow:stored-3'
    const d = deferred()
    await sendFromGoneCard(key, d)
    writeDraft(key, 'Also the gate.')
    await settle(d, false)
    expect(stored(key)).toBe(`${WORDS}\n\nAlso the gate.`)
    writeDraft(key, '')
  })
})

describe('words written into a key after the same words were sent show (writeDraft is the one door)', () => {
  it('the store: a write of the sent words after the accept is a new revision; the send\'s own write is not', () => {
    const key = 'draft:session:door-1'
    const mark = markDraftSent(key, WORDS)
    writeDraft(key, WORDS, { own: true })
    expect(shownDraft(key)).toBe('')
    settleSentDraft(key, WORDS, mark)
    expect(stored(key)).toBeNull()
    writeDraft(key, WORDS)
    expect(shownDraft(key)).toBe(WORDS)
    writeDraft(key, '')
  })

  it('a raw localStorage write of a draft key counts the same (the write mirror sees it)', () => {
    const key = 'draft:session:door-2'
    const mark = markDraftSent(key, WORDS)
    settleSentDraft(key, WORDS, mark)
    localStorage.setItem(key, WORDS)
    expect(shownDraft(key)).toBe(WORDS)
    writeDraft(key, '')
  })

  it('a prefill of the same words after an accepted send is shown, stays, and is there on a remount', async () => {
    const key = 'draft:session:door-3'
    const d = deferred()
    const onSend = () => d.promise
    const a = box()
    await a.mount({ draftKey: key, onSend })
    await a.type(WORDS)
    await advanceClock(400)
    await a.send()
    await settle(d, true)
    await advanceClock(500)
    expect(a.text()).toBe('')
    await a.render({ draftKey: key, onSend, prefillText: WORDS, prefillNonce: 1 })
    await advanceClock(50)
    expect(a.text()).toBe(WORDS)
    expect(stored(key)).toBe(WORDS)
    expect(shownDraft(key)).toBe(WORDS)
    await a.unmount()
    const b = box()
    await b.mount({ draftKey: key })
    expect(b.text()).toBe(WORDS)
    await b.unmount()
    writeDraft(key, '')
  })
})

describe('the words of a send on its way written again into the key (the same passage quoted during the send)', () => {
  async function rewrittenDuringSend(key: string, d: ReturnType<typeof deferred>) {
    const a = box()
    const b = box()
    await a.mount({ draftKey: key, onSend: () => d.promise })
    await b.mount({ draftKey: key })
    await a.type(WORDS)
    await advanceClock(400)
    await a.send()
    expect(b.text()).toBe('')
    // A prefill of exactly the words in flight: written by no typing, into a key that holds them.
    await b.render({ draftKey: key, prefillText: WORDS, prefillNonce: 1 })
    await advanceClock(50)
    expect(b.text()).toBe(WORDS)
    expect(shownDraft(key)).toBe(WORDS)
    return { a, b }
  }

  it('accepted: the box and the store still hold them', async () => {
    const key = 'draft:session:again-1'
    const d = deferred()
    const { a, b } = await rewrittenDuringSend(key, d)
    await settle(d, true)
    await advanceClock(500)
    expect(b.text()).toBe(WORDS)
    expect(stored(key)).toBe(WORDS)
    await a.unmount(); await b.unmount()
    const c = box()
    await c.mount({ draftKey: key })
    expect(c.text()).toBe(WORDS)
    await c.unmount()
    writeDraft(key, '')
  })

  it('refused: they show once, not twice, in both boxes and stored', async () => {
    const key = 'draft:session:again-2'
    const d = deferred()
    const { a, b } = await rewrittenDuringSend(key, d)
    await settle(d, false)
    await advanceClock(500)
    expect(b.text()).toBe(WORDS)
    expect(a.text()).toBe(WORDS)
    expect(stored(key)).toBe(WORDS)
    await a.unmount(); await b.unmount()
    expect(stored(key)).toBe(WORDS)
    writeDraft(key, '')
  })
})

describe('a second box of the key already on screen when the send began', () => {
  async function twoBoxes(key: string, d: ReturnType<typeof deferred>) {
    const a = box()
    const b = box()
    await a.mount({ draftKey: key, onSend: () => d.promise })
    await b.mount({ draftKey: key })
    await a.type(WORDS)
    await advanceClock(400)
    expect(b.text()).toBe(WORDS)
    return { a, b }
  }

  it('empties as the send begins, even with the caret in it, and stays empty when it is accepted', async () => {
    const key = 'draft:thread-follow:second-1'
    const d = deferred()
    const { a, b } = await twoBoxes(key, d)
    const unfocus = focusOn(b.textarea())
    await a.send()
    expect(b.text()).toBe('')
    expect(stored(key)).toBe(WORDS)
    await settle(d, true)
    await advanceClock(500)
    expect(b.text()).toBe('')
    expect(stored(key)).toBeNull()
    unfocus()
    await a.unmount(); await b.unmount()
  })

  it('refused: the words come back in it', async () => {
    const key = 'draft:thread-follow:second-2'
    const d = deferred()
    const { a, b } = await twoBoxes(key, d)
    await a.send()
    expect(b.text()).toBe('')
    await settle(d, false)
    await advanceClock(500)
    expect(b.text()).toBe(WORDS)
    expect(stored(key)).toBe(WORDS)
    await a.unmount(); await b.unmount()
    writeDraft(key, '')
  })

  it('words typed in it during the send are the next message alone once it is accepted', async () => {
    const key = 'draft:thread-follow:second-3'
    const d = deferred()
    const { a, b } = await twoBoxes(key, d)
    await a.send()
    // He goes on writing after what the box shows.
    await b.type(`${b.text()}more`)
    await advanceClock(400)
    await settle(d, true)
    await advanceClock(500)
    expect(b.text()).toBe('more')
    expect(stored(key)).toBe('more')
    await a.unmount(); await b.unmount()
    writeDraft(key, '')
  })

  it('words typed in it during a refused send stay behind the refused words, in both boxes and stored', async () => {
    const key = 'draft:thread-follow:second-4'
    const d = deferred()
    const { a, b } = await twoBoxes(key, d)
    await a.send()
    // He goes on writing after what the box shows.
    await b.type(`${b.text()}more`)
    await advanceClock(400)
    await settle(d, false)
    await advanceClock(500)
    expect(b.text()).toBe(`${WORDS}\n\nmore`)
    expect(a.text()).toBe(`${WORDS}\n\nmore`)
    expect(stored(key)).toBe(`${WORDS}\n\nmore`)
    await a.unmount(); await b.unmount()
    expect(stored(key)).toBe(`${WORDS}\n\nmore`)
    writeDraft(key, '')
  })
})

describe('another window of this browser removed the draft (its send was accepted there)', () => {
  // What a removal in the other window looks like here: storage already changed, then its event.
  const removedThere = async (key: string, old: string) => {
    rawLocalStorage.remove(key)
    await act(async () => { window.dispatchEvent(Object.assign(new (window as unknown as { Event: typeof Event }).Event('storage'), { key, oldValue: old, newValue: null })) })
  }

  it('a box here still showing exactly those words empties, even with the caret in it', async () => {
    const key = 'draft:session:window-1'
    const b = box()
    await b.mount({ draftKey: key })
    // Shown from the other window (mounted empty: the harness reads a mount's text from defaultValue).
    await act(async () => { writeDraft(key, WORDS) })
    expect(b.text()).toBe(WORDS)
    const unfocus = focusOn(b.textarea())
    await removedThere(key, WORDS)
    expect(b.text()).toBe('')
    unfocus()
    await b.unmount()
  })

  it('words being typed here stay', async () => {
    const key = 'draft:session:window-2'
    const b = box()
    await b.mount({ draftKey: key })
    await act(async () => { writeDraft(key, WORDS) })
    const unfocus = focusOn(b.textarea())
    await b.type(`${WORDS} and the gate`)
    await removedThere(key, WORDS)
    expect(b.text()).toBe(`${WORDS} and the gate`)
    unfocus()
    await advanceClock(400)
    expect(stored(key)).toBe(`${WORDS} and the gate`)
    await b.unmount()
    writeDraft(key, '')
  })
})

describe('a refused send whose box is gone brings its kept files back in front of files picked meanwhile', () => {
  const file = (id: string, name: string) => ({ id, kind: 'file', name, size: 3, status: 'done', path: `/uploads/${name}` })
  const keptKey = (key: string) => `walnut.attachments:${key}`
  const kept = (key: string) => (JSON.parse(localStorage.getItem(keptKey(key)) ?? '[]') as Array<{ id: string }>).map((a) => a.id)

  it('both sets are kept, the sent ones first, and the box drawn now shows both', async () => {
    const key = 'draft:thread-follow:files-1'
    localStorage.setItem(keptKey(key), JSON.stringify([file('sent-1', 'north.txt')]))
    const d = deferred()
    const a = box()
    await a.mount({ draftKey: key, fileTarget: { sessionId: 's-files' }, onSend: () => d.promise })
    await a.type(WORDS)
    await advanceClock(400)
    await a.send()
    await a.unmount()
    const b = box()
    await b.mount({ draftKey: key, fileTarget: { sessionId: 's-files' } })
    // A file picked in the new box during the send: kept under the key (its keep effect), an edit of the draft.
    draftSaveMark(key)
    localStorage.setItem(keptKey(key), JSON.stringify([file('picked-1', 'gate.txt')]))
    await settle(d, false)
    await advanceClock(500)
    expect(b.text()).toBe(WORDS)
    expect(kept(key)).toEqual(['sent-1', 'picked-1'])
    expect(doc.body.textContent).toContain('north.txt')
    expect(doc.body.textContent).toContain('gate.txt')
    await b.unmount()
    writeDraft(key, '')
    localStorage.removeItem(keptKey(key))
  })
})

describe('useDraft boxes hear a send of the key the same way', () => {
  function hookBox(key: string) {
    const el = doc.createElement('div')
    doc.body.appendChild(el)
    let root: Root | null = null
    const handle: { current: DraftHandle | null } = { current: null }
    function Probe() { handle.current = useDraft(key); return null }
    return {
      handle,
      async mount() { root = createRoot(el as unknown as Element); await act(async () => { root!.render(createElement(Probe)) }) },
      async unmount() { await act(async () => { root!.unmount() }) },
    }
  }

  it('a composer\'s send of the words it shows empties it as it begins; refused, they come back stored', async () => {
    const key = 'draft:thread-follow:hook-1'
    const d = deferred()
    const a = box()
    await a.mount({ draftKey: key, onSend: () => d.promise })
    const h = hookBox(key)
    await h.mount()
    await a.type(WORDS)
    await advanceClock(400)
    expect(h.handle.current!.text).toBe(WORDS)
    await a.send()
    expect(h.handle.current!.text).toBe('')
    await act(async () => { h.handle.current!.setText('x') })
    await act(async () => { h.handle.current!.setText('') })
    await advanceClock(400)
    await settle(d, false)
    await advanceClock(500)
    expect(h.handle.current!.text).toBe(WORDS)
    expect(stored(key)).toBe(WORDS)
    await a.unmount(); await h.unmount()
    writeDraft(key, '')
  })

  it('a clear that keeps the box\'s newer words still tells the other boxes the sent words went', async () => {
    const key = 'draft:thread-follow:hook-2'
    const a = hookBox(key)
    const b = hookBox(key)
    await a.mount(); await b.mount()
    await act(async () => { a.handle.current!.setText(WORDS) })
    await advanceClock(400)
    expect(b.handle.current!.text).toBe(WORDS)
    // The other box has the caret: it ignores a stored change, never the send's news.
    const el = doc.createElement('textarea')
    el.setAttribute('data-draft-key', key)
    const unfocus = focusOn(el)
    await act(async () => { a.handle.current!.setText(`${WORDS} and the gate`) })
    await act(async () => { a.handle.current!.clear(key, WORDS) })
    expect(a.handle.current!.text).toBe(`${WORDS} and the gate`)
    expect(b.handle.current!.text).toBe('')
    unfocus()
    await advanceClock(400)
    expect(stored(key)).toBe(`${WORDS} and the gate`)
    await a.unmount(); await b.unmount()
    writeDraft(key, '')
  })
})
