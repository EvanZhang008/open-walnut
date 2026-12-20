/**
 * News that gives a card a new box never draws its reply field anew, in any commit (2026-12-18, the old
 * Threads list at 390 px: a card greyed by his Follow up got its answer; for one commit the card kept its
 * own field, squeezed 150 px tall, beside the new box's, and the list's keeper, run in that commit's layout
 * effects, held the card by that drawing: the card below went down 158 px, the news drawn into the card
 * being 59 px; tests/e2e/browser/thread-list-every-press-stays.spec.ts "news on a card greyed").
 *
 * Since 2026-12-20 (the task owner, after review r1) the one field is the card's, at its end
 * (thread-card-field.tsx): it never moves into a box, so there is no swap to get wrong. Read here by a
 * probe whose layout effect runs after the card's in every commit, as the list's keeper does: one field
 * in every commit, the same element before and after. Real React on a DOM; invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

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
import { createElement, act, Profiler, type ReactNode } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k],
  experimentOnAt: (k: string) => (flags[k] ? '2026-12-01T00:00:00.000Z' : undefined),
}))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { AckStayContext } = await import('../../web/src/components/org/useAckStay')
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { NO_STAYS, stayAcked } = await import('../../web/src/components/org/ack-stay')
const { NOW, at, baseThread, owner } = await import('./helpers/reply-place-walk')

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
beforeEach(() => {
  for (const k of ['threads_box_input', 'threads_card_boxes', 'threads_ack_stays', 'threads_reply_is_card', 'threads_reply_tag', 'threads_one_matter']) flags[k] = true
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
})

/**
 * Each commit's fields on the card, read in that commit's layout phase (Profiler onRender runs there,
 * for every commit of the tree, the card's own state updates too), as the list's keeper reads them.
 */
type Drawn = { card: number; box: number; same: boolean }
const commits: Drawn[] = []
let first: Element | null = null
const fieldsNow = (): Drawn => {
  const card = host.querySelectorAll('.org-thread-follow.is-card-field textarea')
  return { card: card.length, box: host.querySelectorAll('[data-testid="org-thread-entry"] textarea').length, same: !first || card[0] === first }
}
const Probe = ({ children }: { children: ReactNode }) => createElement(Profiler, { id: 'card', onRender: () => { commits.push(fieldsNow()) } }, children)

const stateOf = (t: unknown) => ({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} }) as never
async function draw(t: Record<string, unknown>, stays: unknown) {
  const task = owner(false)
  const card = createElement(ThreadItem, {
    t: t as never, all: [t as never], shared: new Set(), tasks: [task], state: stateOf(t), onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: task, foldable: false, inList: true,
  })
  await act(async () => {
    root!.render(createElement(MemoryRouter, null, createElement(AckStaysStoreContext.Provider, { value: { get: () => stays as never, subscribe: () => () => {} } },
      createElement(AckStayContext.Provider, { value: stays as never }, createElement(Probe, null, card)))))
  })
}

// He read the one answer (behind Earlier): the card's own field. Then the node answers his follow-up on it: a live box with its own field.
const before = baseThread('earlierOnly')
const after = { ...baseThread('boxFollowUp'), updatedAt: at(0) }

describe('news that gives a card a new box keeps its one field, in every commit', () => {
  for (const greyed of [false, true]) {
    it(`${greyed ? 'greyed by his press' : 'white'}: the card's one field alone, the same element, in every commit`, async () => {
      const stays = greyed ? stayAcked(NO_STAYS, before as never, NOW) : NO_STAYS
      first = null
      await draw(before, stays)
      expect(fieldsNow(), 'before the news: the card\'s one field, none in a box').toEqual({ card: 1, box: 0, same: true })
      first = host.querySelector('.org-thread-follow.is-card-field textarea')
      expect(commits.length, 'the probe reads commits').toBeGreaterThan(0)
      commits.length = 0
      // The news ends the grey (the list drops the stay with it): the card is drawn white with the answer.
      await draw(after, NO_STAYS)
      expect(host.querySelectorAll('[data-testid="org-thread-entry"]').length, 'the news is a box of its own').toBeGreaterThan(0)
      expect(fieldsNow(), 'after the news: the same field, none in a box').toEqual({ card: 1, box: 0, same: true })
      expect(commits.filter((c) => c.card !== 1 || c.box !== 0 || !c.same), `every commit since the news: the one field (${JSON.stringify(commits)})`).toEqual([])
    })
  }
})
