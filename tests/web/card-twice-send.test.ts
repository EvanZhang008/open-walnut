/**
 * One thread card drawn twice on a page (two columns with the node's Threads, the rail beside a chat's list): one
 * draft, a field in each. A send from one empties the other, and that one's owner clears what is kept beside the words:
 * what he had before him as he began them (words-begun.ts), which question they are for (thread-light-reply.tsx). The
 * send reads both, so it must have begun by then (web/src/components/chat/ChatInput.tsx tellSoon). Otherwise an answer
 * that came while he typed is marked read, and his answer to a decision is posted as a line while the question waits.
 *
 * A card alone is in it too: its last letters, not stored yet, are stored as it sends, and the store tells its own field.
 *
 * Real ThreadItem, ChatInput and drafts store, on the three fields that keep such a record. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { NO_REPLY, WHOLE_THREAD } from '../../src/core/org/box-ref'
import { keyPage } from './helpers/key-page'
import { acknowledged, asked, at, card, ID, LEAD, MINE, NOW, reply, STATUSES, type Row } from './helpers/garden-thread'

// The drafts store hears its writes through the Storage class: one of its own here, before the store loads.
vi.hoisted(() => {
  class Store {
    #m = new Map<string, string>()
    getItem(k: string) { return this.#m.get(k) ?? null }
    setItem(k: string, v: string) { this.#m.set(k, String(v)) }
    removeItem(k: string) { this.#m.delete(k) }
    clear() { this.#m.clear() }
    key(i: number) { return [...this.#m.keys()][i] ?? null }
    get length() { return this.#m.size }
  }
  Object.defineProperty(globalThis, 'Storage', { value: Store, configurable: true, writable: true })
  Object.defineProperty(globalThis, 'localStorage', { value: new Store(), configurable: true, writable: true })
})
const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k] }))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))

const store = localStorage
const page = keyPage()
Object.assign(globalThis, { localStorage: store, IntersectionObserver: class { observe() {} unobserve() {} disconnect() {} } })
;(window as unknown as Record<string, unknown>).localStorage = store
globalThis.fetch = (async (url: unknown) => new Response(JSON.stringify(String(url).includes('/api/drafts') ? { drafts: {} } : {}), { status: 200, headers: { 'content-type': 'application/json' } })) as never
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { status5Of } = await import('../../src/core/org/thread-status5')
const { boxReplyDraftKey, cardDraftKey, decisionDraftKey } = await import('../../web/src/components/org/thread-box-draft')
const { decisionOf } = await import('../../web/src/components/org/card-field-target')
const { initDraftSync, readDraft, readDraftJson } = await import('../../web/src/utils/drafts')
const { wrapLocalStorageWrites } = await import('../../web/src/utils/ui-prefs-sync')
wrapLocalStorageWrites(); await initDraftSync()

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
/** Each send as the page made it; `begun`: what was still kept of his words' beginning as it went. */
const went: Array<{ text: string; box?: Row; press?: unknown; begun: unknown }> = []
let draft = ''
beforeEach(() => {
  went.length = 0
  for (const k of ['threads', 'threads_reply_is_card', 'threads_card_boxes', 'threads_box_input', 'threads_one_card', 'threads_conversation_status', 'threads_requests']) flags[k] = true
})
afterEach(async () => {
  if (root) await act(async () => { root!.unmount() })
  root = null; document.body.innerHTML = ''; localStorage.clear()
  for (const k of Object.keys(flags)) delete flags[k]
})

const copy = (n: number) => document.querySelector<HTMLElement>(`[data-copy="${n}"]`)!
async function draw(row: Row, copies = [1, 2]): Promise<void> {
  if (!root) { const host = document.createElement('div'); document.body.appendChild(host); root = createRoot(host) as never }
  const t = { ...row, status5: status5Of(row as never, NOW) } as never
  const state = { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never
  const onFollowUp = async (_id: string, text: string, _images?: unknown, box?: Row, _on?: unknown, _seen?: unknown, press?: unknown) => { went.push({ text, box, press, begun: readDraftJson(`${draft}:seen`) }); return true }
  await act(async () => { root!.render(h(MemoryRouter, null, copies.map((n) => h('div', { key: n, 'data-copy': n },
    h(ThreadItem, { t, all: [t], shared: new Set(), tasks: [LEAD], state, onFollowUp, name: 'Garden', now: NOW, snoozed: false, owner: LEAD, foldable: false } as never))))) })
}
async function say(el: Element, type: string): Promise<void> {
  const { Event } = page.doc.defaultView as unknown as { Event: typeof globalThis.Event }
  await act(async () => { el.dispatchEvent(new Event(type, { bubbles: true, cancelable: true })) })
}
type Field = (n: number) => HTMLTextAreaElement | null
/** He types in the first copy and stops: the words are stored, and stand in the second too. */
async function begin(field: Field, words: string): Promise<void> {
  page.type(field(1)!, words)
  await say(field(1)!, 'input')
  await vi.waitFor(() => { expect(readDraft(draft)).toBe(words); expect(field(2)?.value).toBe(words) })
  await act(async () => {})
}
const send = async (field: Field) => { await say(field(1)!.closest('.chat-input-box')!.querySelector('.chat-send-btn-icon')!, 'click'); await vi.waitFor(() => expect(went).toHaveLength(1)) }
/** An answer comes under his message, after the one he had before him. */
const withLate = (row: Row): Row => ({ ...row, updatedAt: at(1), messages: [acknowledged, asked(MINE, 2, 20, 'How thick a layer?', { answer: { text: 'And ten under the hedge.', at: at(1), part: true }, replies: [reply(2, 15, 'Five centimetres.'), reply(5, 1, 'And ten under the hedge.')] })] })

describe('a card drawn twice: a send from one copy reads what goes with his words before the other copy clears it', () => {
  it('his Reply in a box: an answer that came while he typed stays unread', async () => {
    draft = boxReplyDraftKey(ID, MINE)
    const box = (n: number) => copy(n).querySelector<HTMLElement>(`[data-testid="org-thread-entry"][data-entry="${MINE}"]`)!
    const field: Field = (n) => box(n).querySelector('[data-testid="org-thread-box-reply-field"] textarea')
    await draw(card())
    await say(box(1).querySelector('[data-testid="org-thread-box-reply"]')!, 'click')
    await begin(field, 'And for the tulips?')
    await draw(withLate(card()))
    expect(box(1).textContent).toContain('And ten under the hedge.')
    await send(field)
    // It names his message and none of its answers: the one that came is not the one he wrote under.
    expect(went[0]).toMatchObject({ text: 'And for the tulips?', box: { re: MINE, replies: [NO_REPLY] }, begun: { key: MINE, at: at(15) } })
  })

  it('a decision\'s own field: his words answer it, and what he began them with is still kept as they go', async () => {
    draft = decisionDraftKey(ID, decisionOf(STATUSES.decide as never))
    const field: Field = (n) => copy(n).querySelector('[data-testid="org-thread-entry"][data-kind="decision"] textarea')
    await draw(STATUSES.decide)
    await begin(field, 'After the rain, half of it')
    await send(field)
    expect(went[0]).toMatchObject({ text: 'After the rain, half of it', press: { ask: 'ask-mulch-1' }, begun: expect.anything() })
  })

  /** A card with one Request open has no field at its foot: its menu opens one. */
  const openField = async () => {
    await say(copy(1).querySelector('[data-testid="org-thread-menu-btn"]')!, 'click')
    await say([...document.querySelectorAll('[role="menuitem"]')].find((x) => x.textContent!.includes('New request'))!, 'click')
  }
  it('the lighter card\'s "New request" while his decision is waited for: his words name the thread as a whole and answer nothing', async () => {
    Object.assign(flags, { threads_light_card: true, threads_keys_below: true, threads_request_response: true })
    draft = cardDraftKey(ID)
    const field: Field = (n) => copy(n).querySelector('.light-foot-field textarea')
    await draw(STATUSES.decide)
    await openField()
    await begin(field, 'After the rain, half of it')
    await send(field)
    expect(went[0]).toMatchObject({ text: 'After the rain, half of it', box: { re: WHOLE_THREAD } })
    expect(went[0]!.press, 'no question is named').toBeUndefined()
  })

  it('the same from a card alone, Send pressed before his last letters are stored and with the focus out of the field', async () => {
    Object.assign(flags, { threads_light_card: true, threads_keys_below: true, threads_request_response: true })
    draft = cardDraftKey(ID)
    const field: Field = (n) => copy(n).querySelector('.light-foot-field textarea')
    await draw(STATUSES.decide, [1])
    await openField()
    page.type(field(1)!, 'After the rain, half of it')
    await say(field(1)!, 'input')
    expect([readDraft(draft), document.activeElement === field(1)]).toEqual(['', false])
    await send(field)
    expect(went[0]).toMatchObject({ text: 'After the rain, half of it', box: { re: WHOLE_THREAD } })
    expect(went[0]!.press).toBeUndefined()
  })
})
