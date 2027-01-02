/**
 * One draft drawn by two fields at once, each at another question of its card: the list at the one the user reads, the chat beside it at
 * the newest (web/src/components/org/card-field-slot.ts). Which question the words are for is kept beside them. Each field wrote its own
 * there at every change of a draft, and each write woke the other: one letter kept a core busy for ever. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// A browser's store: its changes are heard at its prototype (utils/drafts.ts).
const store = vi.hoisted(() => {
  const seen = { writes: 0 }, wrote = () => { if (++seen.writes > 60) throw new Error('the two fields write over each other without end') }
  class StorageShim {
    #m = new Map<string, string>()
    getItem(k: string) { return this.#m.get(k) ?? null }
    setItem(k: string, v: string) { wrote(); this.#m.set(k, String(v)) }
    removeItem(k: string) { wrote(); this.#m.delete(k) }
    clear() { this.#m.clear() }
    key(i: number) { return [...this.#m.keys()][i] ?? null }
    get length() { return this.#m.size }
  }
  Object.defineProperty(globalThis, 'Storage', { value: StorageShim, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'localStorage', { value: new StorageShim(), configurable: true, writable: true })
  return seen
})
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'

// The server's drafts: none; a save is taken.
vi.mock('@/api/client', async (orig) => ({ ...(await orig<Record<string, unknown>>()), apiGet: vi.fn(async () => ({ drafts: {} })), apiPut: vi.fn(async () => ({})) }))

const dom = parseHTML('<!DOCTYPE html><html><body></body></html>')
Object.assign(dom.window, { localStorage })
Object.assign(globalThis, { window: dom.window, document: dom.document, HTMLElement: dom.window.HTMLElement, IS_REACT_ACT_ENVIRONMENT: true })
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { AskedContext, DecisionDraft, useTypedFor } = await import('../../web/src/components/org/card-field-slot')
const { asksOf } = await import('../../web/src/components/org/words-begun')
const { initDraftSync, writeDraft } = await import('../../web/src/utils/drafts')
const { wrapLocalStorageWrites } = await import('../../web/src/utils/ui-prefs-sync')
// From here on each write is heard by every field of the page.
wrapLocalStorageWrites(); await initDraftSync()

const DRAFT = 'draft:thread-follow:th-gate0001:decision:one', type: Record<string, (v: string, here?: boolean) => void> = {}
function Field({ ask }: { ask: string }) { type[ask] = useTypedFor(DRAFT); return createElement(DecisionDraft, { draft: DRAFT }) }
const at = (ask: string) => createElement(AskedContext.Provider, { key: ask, value: { id: 'th-gate0001', asked: { id: 'own', ask: `Which wood, ${ask}?`, question: `Which wood, ${ask}?` } as never, ask } }, createElement(Field, { ask }))
let root: ReturnType<typeof createRoot>
const write = (words: string) => act(async () => { writeDraft(DRAFT, words) })

beforeEach(async () => {
  localStorage.clear()
  const host = document.createElement('div')
  document.body.append(host)
  root = createRoot(host)
  await act(async () => { root.render(createElement('div', null, at('ask-old'), at('ask-new'))) })
  store.writes = 0
})
afterEach(async () => { await act(async () => { root.unmount() }) })

describe('two fields of one draft, each at another question', () => {
  for (const mine of ['ask-old', 'ask-new']) it(`a letter typed at ${mine} is for that question, in a few writes`, async () => {
    await write('L')
    // The other field shows the same words; his caret is in this one.
    await act(async () => { for (const ask of ['ask-old', 'ask-new']) type[ask]!('L', ask === mine) })
    await write('La')
    expect(asksOf(DRAFT)).toBe(mine)
    expect(store.writes).toBeLessThan(20)
    await write('')
    expect(asksOf(DRAFT), 'gone with the words').toBeUndefined()
  })
})
