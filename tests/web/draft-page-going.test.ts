/**
 * Words typed right before the page goes are in the store (web/src/utils/drafts.ts onPageGoing).
 *
 * A box writes its words 300 ms after the last key. A reload inside that time ran no timer and unmounted
 * nothing, so the last word was gone in every box: a thread card's fields and a chat's composer
 * (ChatInput), and every box on useDraft. Each now writes what it owes as the page goes, before the
 * mirror's last save, so the server's copy has the word too.
 *
 * The real ChatInput, useDraft, draft store and mirror on a linkedom document; only the network and
 * leaf popups are stubbed.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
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
vi.mock('@/api/client', () => ({ apiGet: vi.fn(async () => ({ drafts: {} })), apiPut: vi.fn(async () => ({})), apiPost: vi.fn(async () => ({})) }))
vi.mock('@/api/ws', () => ({ wsClient: new Proxy({}, { get: (_t, prop) => (prop === 'state' ? 'connected' : () => () => {}) }) }))
vi.mock('../../web/src/components/common/MicButton', () => ({ MicButton: () => null }))
vi.mock('../../web/src/components/chat/MentionPalette', () => ({ MentionPalette: () => null }))
vi.mock('../../web/src/components/chat/FileMentionPopup', () => ({ FileMentionPopup: () => null }))
vi.mock('../../web/src/components/chat/CommandPalette', () => ({ CommandPalette: () => null }))
vi.mock('@/commands/index', () => ({ searchCommands: () => [], getCommand: () => undefined }))
vi.mock('@/hooks/useChat', () => ({ MAX_QUEUE_SIZE: 10 }))

import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { ChatInput } from '../../web/src/components/chat/ChatInput'
import { useDraft, type DraftHandle } from '../../web/src/hooks/useDraft'
import { initDraftSync, readDraft, writeDraft } from '../../web/src/utils/drafts'
import { wrapLocalStorageWrites } from '../../web/src/utils/ui-prefs-sync'
import { composerHarness } from './helpers/composer-box'

let doc: Document
let seen: 'visible' | 'hidden' = 'visible'
/** The words each keepalive save of the leaving page carried, by key. */
let sent: Array<Record<string, { v: string | null }>> = []
beforeAll(async () => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  doc = dom.document as unknown as Document
  Object.defineProperty(doc, 'visibilityState', { configurable: true, get: () => seen })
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
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init: { body: string }) => { sent.push((JSON.parse(init.body) as { drafts: typeof sent[number] }).drafts); return new Response('{}') }))
  sent = []
  seen = 'visible'
})
afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

const { box, advanceClock } = composerHarness<Parameters<typeof ChatInput>[0]>(() => ({ doc, createElement, act, createRoot, ChatInput }))

/** The page goes the way `how` says; no timer runs after it. */
const goes: Record<string, () => void> = {
  'a reload or a close': () => { window.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('pagehide')) },
  'the window hidden': () => { seen = 'hidden'; doc.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('visibilitychange')) },
}

/** A box on useDraft, typed in and taken away. */
async function fieldBox(key: string) {
  let draft!: DraftHandle
  function Field() { draft = useDraft(key); return null }
  const el = doc.createElement('div')
  const root = createRoot(el as unknown as Element)
  await act(async () => { root.render(createElement(Field)) })
  return { type: (text: string) => act(async () => { draft.setText(text) }), unmount: () => act(async () => { root.unmount() }) }
}
async function composer(key: string) {
  const b = box()
  await b.mount({ draftKey: key })
  return b
}
const BOXES = { 'a card field or a chat composer (ChatInput)': composer, 'a box on useDraft': fieldBox }

describe.each(Object.entries(BOXES))('%s', (name, open) => {
  it.each(Object.keys(goes))('keeps the last word typed right before %s, here and on the server', async (how) => {
    const key = `draft:thread-follow:${name.length}-${how.length}`
    const b = await open(key)
    await b.type('Oil the')
    await advanceClock(2_000)
    expect(readDraft(key)).toBe('Oil the')
    await b.type('Oil the hinge')
    await act(async () => { goes[how]!() })
    expect(readDraft(key)).toBe('Oil the hinge')
    expect(sent.at(-1)?.[key]?.v).toBe('Oil the hinge')
    await b.unmount()
    writeDraft(key, '')
  })

  it('a box that owes nothing writes nothing: words stored since by another window stay', async () => {
    const key = `draft:thread-follow:older-${name.length}`
    const b = await open(key)
    await b.type('Oil the')
    await advanceClock(2_000)
    // Another tab's write is in this tab's storage before its event is heard here.
    Object.getPrototypeOf(shim.storage).setItem.call(shim.storage, key, 'Oil the hinge and the latch')
    await act(async () => { goes['a reload or a close']!() })
    expect(readDraft(key)).toBe('Oil the hinge and the latch')
    await b.unmount()
    writeDraft(key, '')
  })
})
