/**
 * A task row's card (ThreadAskCard) has two forms: its thread's card, and one line of the ask's words once none of its threads waits.
 * The thread is answered a commit before the task's status says so, so the row takes its one line while the card fades out of it
 * (leave-motion.ts). The task's name over the card is one element in both forms: a new one counts as drawn beside the card that fades,
 * waits unseen, and the card moved up by its line. In the real page: tests/e2e/browser/thread-close-motion-surfaces.spec.ts.
 * Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const hold = vi.hoisted(() => {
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
  // The task's threads, as useOrgThreads reads them.
  return { threads: [] as unknown[] }
})
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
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
vi.mock('../../web/src/components/org/useOrgThreads', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useOrgThreads: () => ({
    threads: hold.threads, error: null, split: async () => true, heard: () => {},
    update: async () => true,
  }),
}))
// His session takes words: a send is taken.
vi.mock('../../web/src/hooks/useSessionSend', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useSessionSend: () => ({ send: async () => true }) }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadAskCard } = await import('../../web/src/components/org/ThreadAskCard')
const { ID, NOW, baseThread, owner } = await import('./helpers/reply-place-walk')

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  // The stay's own listeners read the event's target by these (stay-label.tsx).
  for (const k of ['Element', 'HTMLElement', 'Node', 'Event', 'KeyboardEvent', 'MouseEvent', 'FocusEvent']) if (!(k in g)) g[k] = (dom.window as unknown as Record<string, unknown>)[k]
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
beforeEach(() => {
  vi.useFakeTimers({ now: NOW, toFake: ['Date'] })
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
  hold.threads = []
  localStorage.clear()
  vi.useRealTimers()
})

const task = { ...owner(false), user_status: { state: 'needs', source: 'thread', ask: 'Mulch the roses now, or after the rain?', threads: { id: ID, more: 0 } } }
const draw = async (threads: unknown[]) => {
  hold.threads = threads
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ThreadAskCard as never, { task, head: 'Rose bed' } as never))) })
}
const head = () => host.querySelector('.thread-ask-card-head')

describe('a task row\'s card as its thread is answered', () => {
  it('keeps the element of the task\'s name while the row takes its one line, and back', async () => {
    Object.assign(flags, { threads: true, threads_one_card: true })
    const waits = { ...baseThread('answer'), state: 'needs', needsAt: new Date(NOW - 600_000).toISOString() }
    await draw([waits])
    expect(host.querySelector('[data-testid="org-thread"]'), 'the thread\'s card').toBeTruthy()
    const was = head()
    expect(was?.textContent).toBe('Rose bed')
    await draw([baseThread('answer')])
    expect(host.querySelector('[data-testid="thread-ask-line"]'), 'the one line').toBeTruthy()
    expect(head() === was, 'the same element over the one line').toBe(true)
    await draw([waits])
    expect(host.querySelector('[data-testid="org-thread"]'), 'the card again').toBeTruthy()
    expect(head() === was, 'the same element over the card again').toBe(true)
  })
})
