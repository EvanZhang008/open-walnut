/**
 * News that gives a card a box with its own Follow up field swaps the card's one field for the box's
 * in ONE commit, never a commit with both (2026-12-18, the old Threads list at 390 px: a card greyed by
 * his Follow up got its answer; for one commit the card kept its own field, squeezed 150 px tall, beside
 * the new box's, and the list's keeper, run in that commit's layout effects, held the card by that
 * drawing: the card below went down 158 px, the news drawn into the card being 59 px;
 * tests/e2e/browser/thread-list-every-press-stays.spec.ts "news on a card greyed").
 *
 * The cause: the boxes tell the card whether any of them drew a field (thread-card-boxes.tsx `drew`)
 * from their layout effect, and the card read that word from the boxes drawn BEFORE the news. A word
 * told for other boxes than the card's now is no word: the card decides by the one rule over its boxes
 * (inputBoxes) in the same render, and only the boxes' word for these very boxes corrects it
 * (OrgThreads.tsx boxesDrew). Read here by a probe whose layout effect runs after the card's in every
 * commit, as the list's keeper does. Real React on a DOM; invented garden data.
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
type Drawn = { card: number; box: number }
const commits: Drawn[] = []
const fieldsNow = (): Drawn => ({ card: host.querySelectorAll('[data-testid="org-thread-follow"]').length, box: host.querySelectorAll('[data-testid="org-thread-box-follow"]').length })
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

describe('news that gives a card a box field swaps the fields in one commit', () => {
  for (const greyed of [false, true]) {
    it(`${greyed ? 'greyed by his press' : 'white'}: never the card's field beside a box's in any commit`, async () => {
      const stays = greyed ? stayAcked(NO_STAYS, before as never, NOW) : NO_STAYS
      await draw(before, stays)
      expect(fieldsNow(), 'before the news: the card\'s own field, no box field').toEqual({ card: 1, box: 0 })
      expect(commits.length, 'the probe reads commits').toBeGreaterThan(0)
      commits.length = 0
      // The news ends the grey (the list drops the stay with it): the card is drawn white with the answer.
      await draw(after, NO_STAYS)
      expect(fieldsNow(), 'after the news: the box\'s field alone').toEqual({ card: 0, box: 1 })
      expect(commits.filter((c) => c.card + c.box !== 1), `every commit since the news: one place to reply (${JSON.stringify(commits)})`).toEqual([])
    })
  }
})
