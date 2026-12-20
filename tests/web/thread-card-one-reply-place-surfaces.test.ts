/**
 * The one-reply-place rule on the two surfaces the ThreadItem walk does not draw (review r1, finding 3):
 * the chat card of a reply (sessions/chat-thread-card.tsx) and a task's own Threads pane
 * (sessions/SessionThreadsPane.tsx, OrgThreads place="chat-pane", where the user met a card with no
 * place to reply on 2026-12-17). Both are rendered with real React on a DOM, every card shape
 * (helpers/reply-place-walk.ts SHAPES), white, greyed by his own Acknowledge in its stay, and after it
 * (read), with the three switches each on and off. His rule (2026-12-08): after he acknowledges a card he
 * can still reply to it.
 *   - The chat card: exactly one Reply key he can use, white or greyed; pressed, it opens one field he can use.
 *   - The pane: the card's places read as on any list (placesIn, wrongOf): one of the card's own, or box fields.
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
  // The threads both surfaces read (useOrgThreads), and his writes to them.
  return { threads: [] as unknown[], writes: [] as Array<{ id: string; patch: unknown }> }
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
// The threads as the server serves them; a write is taken (recorded) and changes nothing served.
vi.mock('../../web/src/components/org/useOrgThreads', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useOrgThreads: () => ({
    threads: hold.threads, error: null, split: async () => true, heard: () => {},
    update: async (id: string, patch: unknown) => { hold.writes.push({ id, patch }); return true },
  }),
}))
// His session takes words: a send is taken.
// The close motion (always on since threads_close_motion graduated) animates the list's own DOM, which this
// DOM cannot run: the places to reply are walked without it, as before.
vi.mock('../../web/src/components/org/useLeaveMotion', () => ({ useLeaveMotion: () => () => false }))
vi.mock('../../web/src/hooks/useSessionSend', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useSessionSend: () => ({ send: async () => true }) }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ChatThreadCard } = await import('../../web/src/components/sessions/chat-thread-card')
const { ChatCardReplyRow } = await import('../../web/src/components/sessions/chat-card-reply-row')
const { ReplyThreadContext } = await import('../../web/src/components/sessions/reply-thread-line')
const { SessionThreadsPane } = await import('../../web/src/components/sessions/SessionThreadsPane')
const { REPLY_IS_CARD_NEEDS } = await import('../../src/core/org/thread-reply-view')
const { ID, NOW, SESSION, SHAPES, TASK, at, baseThread, inside, owner, placesIn, usable, wrongOf } = await import('./helpers/reply-place-walk')

const SWITCHES = ['threads_box_input', 'threads_card_boxes', 'threads_reply_is_card'] as const
const COMBOS = Array.from({ length: 1 << SWITCHES.length }, (_, n) => Object.fromEntries(SWITCHES.map((k, i) => [k, !!(n & (1 << i))])) as Record<(typeof SWITCHES)[number], boolean>)
const nameOf = (c: Record<string, boolean>) => Object.entries(c).map(([k, v]) => `${k.replace('threads_', '')} ${v ? 'on' : 'off'}`).join(', ')
const cases = Object.keys(SHAPES).flatMap((shape) => COMBOS.map((c) => [shape, nameOf(c), c] as const))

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
  hold.writes = []
  localStorage.clear()
  vi.useRealTimers()
})

const setFlags = (combo: Record<string, boolean>) => {
  for (const k of Object.keys(flags)) delete flags[k]
  Object.assign(flags, Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])), {
    threads_one_card: true, ask_threads: true, threads_choice_reads_box: true, threads_chat_cards: true,
  }, combo)
}
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) }) }
/** The thread with every answer read (his Acknowledge taken, the stay over): the card after it. */
const readOf = (t: Record<string, unknown>) => ({ ...t, messages: (t.messages as Array<Record<string, unknown>>).map((m) => (m.answer ? { ...m, readAt: at(1) } : m)) })
/** The words a reply's card of this thread shows: its newest words for him (any words where it has none). */
function wordsOf(t: Record<string, unknown>): string {
  const msgs = t.messages as Array<{ answer?: { text?: string } }>
  const answer = [...msgs].reverse().find((m) => m.answer?.text)?.answer?.text
  return (t.reply as string | undefined) ?? answer ?? (t.opener as { text?: string } | undefined)?.text ?? 'The bark comes on Friday.'
}

describe('the chat card of a reply takes one Reply, white, greyed by his Acknowledge, and read', () => {
  async function drawCard(t: Record<string, unknown>) {
    hold.threads = [t]
    const piece = { kind: 'card' as const, thread: ID, text: wordsOf(t), closed: true }
    const card = createElement(ChatThreadCard, { piece, rowAt: at(2), rowId: 'msg-mulch-1', rowStreaming: false, scope: 'card-0', streaming: false, md: {} })
    const value = { chat: TASK, showOwn: () => {}, replyField: ChatCardReplyRow }
    await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ReplyThreadContext.Provider, { value }, card))) })
  }
  /** What is wrong with the drawn chat card's Reply, or null: one key he can use, and pressed, one field he can use. */
  async function wrongReply(): Promise<string | null> {
    const cards = inside(host, '[data-testid="chat-thread-card"]')
    if (cards.length !== 1) return `${cards.length} chat cards drawn`
    const keys = inside(cards[0]!, '[data-testid="chat-thread-card-reply"]').filter(usable)
    if (keys.length !== 1) return `${keys.length} Reply keys he can use`
    await click(keys[0]!)
    const fields = inside(cards[0]!, 'textarea').filter(usable)
    return fields.length === 1 ? null : `${fields.length} fields under its Reply`
  }
  it.each(cases)('%s, %s', async (shape, _name, combo) => {
    setFlags(combo)
    const wrong: string[] = []
    const t = baseThread(shape)
    await drawCard(t)
    const white = await wrongReply()
    if (white) wrong.push(`white: ${white}`)
    await act(async () => { root!.render(null) })
    // His Acknowledge on the card (where it draws one) greys it in place.
    await drawCard(t)
    const ack = host.querySelector('[data-testid="chat-thread-card-ack"]')
    if (ack) {
      await click(ack)
      if (!host.querySelector('[data-testid="chat-thread-card"][data-ack-stay-box]')) wrong.push('his Acknowledge did not grey the card')
      const greyed = await wrongReply()
      if (greyed) wrong.push(`greyed by his Acknowledge: ${greyed}`)
    }
    await act(async () => { root!.render(null) })
    // Read: his Acknowledge taken, the card drawn again (a reload, the other surface's press).
    await drawCard(readOf(t))
    const read = await wrongReply()
    if (read) wrong.push(`read: ${read}`)
    expect(wrong).toEqual([])
  })
})

describe('a task\'s own Threads pane draws each card with one place to reply, white, greyed in its stay, and after it', () => {
  async function drawPane(t: Record<string, unknown>, shape: string) {
    hold.threads = [t]
    const pane = createElement(SessionThreadsPane, { task: owner(!!SHAPES[shape]!.asks), sessionId: SESSION })
    await act(async () => { root!.render(createElement(MemoryRouter, null, pane)) })
    // He opens where it is kept (the closed ones, the ones with nothing for him, then its group: Pending
    // triage, the read ones) and the card folded to its line.
    for (const sel of ['[data-testid="org-threads-closed"]', '[data-testid="org-threads-hidden"]', '[data-testid="org-thread-group-head"]']) {
      for (const head of inside(host, `${sel}[aria-expanded="false"]`)) await click(head)
    }
    const show = host.querySelector('[data-testid="org-thread-show"]')
    if (show) await click(show)
  }
  /** The pane's one card's places, or why there is not one card. */
  function placesOf() {
    const pane = host.querySelector('[data-testid="session-threads-pane"]')
    const cards = pane ? inside(pane, '[data-testid="org-thread"]') : []
    return cards.length === 1 ? placesIn(cards[0]!) : `${cards.length} cards drawn in the pane`
  }
  it.each(cases)('%s, %s', async (shape, _name, combo) => {
    setFlags(combo)
    const wrong: string[] = []
    const check = (way: string) => {
      const p = placesOf()
      const w = typeof p === 'string' ? p : wrongOf(p)
      if (w) wrong.push(`${way}: ${w} (${JSON.stringify(p)})`)
    }
    const t = baseThread(shape)
    await drawPane(t, shape)
    check('white')
    // His Acknowledge on the card or its box (the first the card draws) greys it in its stay.
    const ack = host.querySelector('[data-testid="org-thread-ack"], [data-testid="org-thread-entry-ack"]')
    if (ack && usable(ack)) {
      await click(ack)
      // His press leaves the card greyed in place, whole or its box: the state walked here.
      if (!host.querySelector('.org-thread[data-ack-stay], [data-ack-stay-box]')) wrong.push('his Acknowledge did not grey the card in its stay')
      check('after his Acknowledge')
    }
    await act(async () => { root!.render(null) })
    // After the stay: the card drawn read (in its group, opened as he opens it).
    await drawPane(readOf(t), shape)
    check('read')
    expect(wrong).toEqual([])
  })
})
