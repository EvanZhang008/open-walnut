/**
 * Every OPEN thread card draws exactly one field to type his reply in (QA round 3 of 2026-12-21, on his
 * data copy: 7 open cards in one lead's Threads drew none: needs 1, answered 4, pending 2; their boxes
 * "opener, decision", "answer, decision", or an update or answer with the description). Walked with real
 * React on a DOM through the card every list draws (OrgThreads.tsx ThreadItem), over every open state
 * (new, working, needs, answered, pending) x the box shapes QA saw (opener + decision, answer + decision,
 * answer + update, each with a description), drawn in a Threads list, for a task below, and for a task
 * whose session is not there yet, with the card switches on as the deployed build has them. Fails when an
 * open card has 0 or 2 fields he can type in. Closed cards are kept as they are (not walked here).
 * Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

// Drafts wait in localStorage: a store of its own here (this DOM gives none).
vi.hoisted(() => {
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
  Object.defineProperty(g, 'localStorage', { value: new StorageShim(), configurable: true, writable: true })
})
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'

const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
  experimentOnAt: (k: string) => (flags[k] ? '2026-12-01T00:00:00.000Z' : undefined),
}))
// Markdown as plain escaped text: the sanitizer needs a browser window this DOM does not give it.
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))

{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as unknown as { Element: unknown }).Element
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { AckStayContext } = await import('../../web/src/components/org/useAckStay')
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { NO_STAYS } = await import('../../web/src/components/org/ack-stay')
const { NOW, BELOW, ASK, OPTIONS, ID, at, mine, owner, fieldsIn } = await import('./helpers/reply-place-walk')

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
})

const stateOf = (t: unknown) => ({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} }) as never
const underStays = (tree: ReturnType<typeof createElement>) =>
  createElement(AckStaysStoreContext.Provider, { value: { get: () => NO_STAYS as never, subscribe: () => () => {} } }, createElement(AckStayContext.Provider, { value: NO_STAYS as never }, tree))



/** How the card is drawn: in a Threads list, as the card of a task below, or for a task with no session yet. */
const WAYS = ['list', 'below', 'noSession'] as const
type Way = (typeof WAYS)[number]

async function draw(t: Record<string, unknown>, way: Way): Promise<Element> {
  const task = way === 'noSession' ? { ...(owner(false) as Record<string, unknown>), session_id: undefined } : owner(false)
  const row = way === 'below' ? { ...t, owner: { task_id: BELOW, title: 'Bed two' } } : t
  const card = createElement(ThreadItem, {
    t: row as never, all: [row as never], shared: new Set(), tasks: [task as never], state: stateOf(row), onFollowUp: way === 'noSession' ? null : async () => true, name: 'Garden', now: NOW, snoozed: false, owner: task as never,
    foldable: false, inList: true,
  })
  await act(async () => { root!.render(createElement(MemoryRouter, null, underStays(card))) })
  return host
}

const DESCRIPTION = 'Mulch the rose beds before the frost, a hand deep, clear of the stems.'
const answered = mine('tm-0c1d2e3f4f01', 30, 'How thick a layer?', { text: 'Five centimetres, clear of the stems.' })
/** The box shapes QA saw on open cards with no field; each card has its description. */
const SHAPES_OF: Record<string, Record<string, unknown>> = {
  'opener+decision': { opener: { text: 'The roses need mulch before the frost.', at: at(40), from: 'node', by: 'agent' }, ask: ASK, options: OPTIONS, needsAt: at(10), messages: [] },
  'answer+decision': { ask: ASK, options: OPTIONS, needsAt: at(10), reply: 'Five centimetres, clear of the stems.', replyIs: 'reply', replyAt: at(27), messages: [answered] },
  'answer+update': { reply: 'The bark is delivered and spread.', replyIs: 'reply', replyAt: at(5), messages: [answered] },
}
const OPEN_STATES = ['new', 'working', 'needs', 'answered', 'pending'] as const
const ON = ['threads_reply_is_card', 'threads_one_card', 'threads_ack_stays', 'threads_holding_ack', 'threads_fold_by_state', 'threads_card_boxes', 'threads_conversation_status', 'threads_box_input']

describe('every open card draws exactly one field for his reply', () => {
  for (const way of WAYS) {
    // Known gap, its fix needs a server decision (reported): a task with no session yet (a lead's Threads,
    // OrgNodeDetail.tsx followUp null) draws "It has no session to answer", no field; no route starts its
    // session with words filed under the thread. `it.fails` flips to a failure the day it draws one field.
    const walk = way === 'noSession' ? it.fails : it
    walk(`${way}: every open state x every box shape`, async () => {
      const wrong: string[] = []
      for (const state of OPEN_STATES) {
        for (const [shape, more] of Object.entries(SHAPES_OF)) {
          for (const k of Object.keys(flags)) delete flags[k]
          for (const k of ON) flags[k] = true
          const t = { id: ID, title: 'Mulch for the roses', titled: true, createdAt: at(90), updatedAt: at(5), description: DESCRIPTION, state, ...more }
          const el = await draw(t, way)
          const card = el.querySelector('[data-testid="org-thread"], [data-testid="org-thread-popped"]')
          const n = card ? fieldsIn(card).length : -1
          if (n !== 1) wrong.push(`${state} ${shape}: ${n} fields; kinds ${Array.from(el.querySelectorAll('[data-testid="org-thread-entry"]')).map((b) => b.getAttribute('data-kind')).join(',')}; ${(card?.textContent ?? 'no card').replace(/\s+/g, ' ').slice(0, 160)}`)
          await act(async () => { root!.render(null) })
        }
      }
      expect(wrong).toEqual([])
    })
  }
})
