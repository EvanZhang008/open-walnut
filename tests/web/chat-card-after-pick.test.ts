/**
 * A chat card that asked him, once he answered, drawn anew (web/src/components/sessions/chat-thread-card.tsx; 2026-12-26: after a
 * reload its head said "WIP" over the line that had asked, "Pick a planting day", and its foot only "Replied"): the head and the
 * foot say what he chose, as they did at his press, the line that asked is gone, and the question stands once. A line written
 * since stays. Rendered with real React on a DOM. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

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
const hold = vi.hoisted(() => ({ threads: [] as unknown[] }))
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
const plain = (text: string) => String(text ?? '').split(/\n\s*\n/).map((p) => `<p>${p.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`).join('')
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))
vi.mock('../../web/src/components/org/useOrgThreads', async (orig) => ({
  ...(await orig<Record<string, unknown>>()),
  useOrgThreads: () => ({ threads: hold.threads, error: null, split: async () => true, heard: () => {}, update: async () => true }),
}))
vi.mock('../../web/src/hooks/useSessionSend', async (orig) => ({ ...(await orig<Record<string, unknown>>()), useSessionSend: () => ({ send: async () => true }) }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ChatThreadCard } = await import('../../web/src/components/sessions/chat-thread-card')
const { lineBeforeReply, rowPlacesOf } = await import('../../web/src/components/sessions/chat-thread-card-model')
const { ChatCardReplyRow } = await import('../../web/src/components/sessions/chat-card-reply-row')
const { DrawnCardsContext, drawnCardsStore } = await import('../../web/src/components/sessions/chat-card-fold')
const { ReplyThreadContext } = await import('../../web/src/components/sessions/reply-thread-line')

const NOW = Date.parse('2026-12-25T12:00:00.000Z'), ROW = NOW - 60 * 60_000
const iso = (min: number) => new Date(ROW + min * 60_000).toISOString()
const ID = 'th-0d0000000000', ASK = 'Which day do we plant the bulbs?', WORDS = `${ASK} The soil is ready on both days.`
const LINE = 'Pick a planting day', LABELS = ['The dry day', 'The windy day']

/** The thread whose question he answered with `said`, five minutes after it was put; `latest`: its line now; `pick`: the question keeps the option he picked. */
const thread = (said: string, how: 'choice' | 'reply', latest: string, pick = false) => ({
  id: ID, title: 'Tulip bulbs', titled: true, state: 'working', by: 'agent', latest, latest_at: iso(latest === LINE ? 0 : 9), createdAt: iso(-9), updatedAt: iso(9),
  status5: { thread: 'wip', messages: { 'rp-0d0000000001': 'acknowledged' }, boxes: {}, ended: { 'rp-0d0000000001': 'replied' } },
  messages: [
    { id: 'tm-0d0000000001', at: iso(-5), text: 'When do we plant?', via: 'chat', req: 1, replies: [{ id: 'rp-0d0000000001', name: 'A1', at: iso(0), filedAt: iso(0), turnAt: iso(0), kind: 'ask', from: 'ask', text: WORDS, ask: ASK, askId: 'ask-1', options: LABELS, acted: { at: iso(5), how, ...(pick ? { pick: { label: said } } : {}) } }] },
    { id: 'tm-0d0000000002', at: iso(5), text: said, via: 'follow-up', chose: true, took: { ask: ASK, askId: 'ask-1' }, req: 2 },
  ],
})

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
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
  for (const k of Object.keys(flags)) delete flags[k]
  Object.assign(flags, { threads: true }, {
    threads_one_card: true, threads_chat_cards: true, threads_card_boxes: true, threads_box_input: true, threads_ack_stays: true, threads_reply_is_card: true, threads_conversation_status: true, threads_request_response: true,
  })
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  hold.threads = []
  localStorage.clear()
  vi.useRealTimers()
})

async function drawn(said: string, how: 'choice' | 'reply' = 'choice', latest = LINE, pick = false, t: object = thread(said, how, latest, pick)) {
  hold.threads = [t]
  const piece = { kind: 'card' as const, thread: ID, text: WORDS, closed: true, tag: { state: 'needs', ask: ASK, options: LABELS, latest: LINE } }
  const card = createElement(ChatThreadCard, { piece, rowAt: iso(0), rowId: 'msg-bulbs-1', rowThreads: [{ id: ID, turnAt: iso(0) }], rowStreaming: false, scope: 'card-0', streaming: false, md: {} } as never)
  const value = { chat: 'task-bulbs-1', showOwn: () => {}, replyField: ChatCardReplyRow }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ReplyThreadContext.Provider, { value } as never, card))) })
  const one = (id: string) => host.querySelector(`[data-testid="${id}"]`)?.textContent ?? null
  const text = (host.textContent ?? '').replace(/\s+/g, ' ')
  return { head: one('chat-thread-card-chose'), line: one('org-thread-tldr'), foot: one('thread-ack-stay-label'), text, asked: text.split(ASK).length - 1 }
}

describe('a chat card that asked him, drawn anew once he answered', () => {
  it.each([['as his message names it', false], ['as the question keeps it', true]])('an option he picked, %s: head and foot say it, the line that asked is gone, its words and the question stand as written', async (_name, pick) => {
    const c = await drawn('The windy day', 'choice', LINE, pick)
    expect(c.head).toMatch(/^Chose/)
    expect(c.foot).toContain('Chose The windy day')
    expect([c.line, c.asked]).toEqual([null, 2])
    expect(c.text).not.toMatch(/WIP|Replied|Needs you/)
  })

  it('words he typed: it says Replied, and asks no more either', async () => {
    const c = await drawn('Neither yet, after the frost', 'reply')
    expect(c.head).toBe('Replied')
    expect([c.line, c.asked]).toEqual([null, 2])
  })

  // Its own card has the key of that one, and says so at its own head.
  it('says what he chose at its head while another answer of its thread, on a card of its own, is unread', async () => {
    const t = thread('The windy day', 'choice', LINE, true)
    const news = { id: 'rp-0d0000000009', name: 'B1', at: iso(-20), filedAt: iso(-20), kind: 'answer', from: 'answer', text: 'The bulbs came this morning.' }
    const more = { ...t, status5: { ...t.status5, thread: 'read', messages: { ...t.status5.messages, [news.id]: 'read' } }, messages: [{ id: 'tm-0d0000000009', at: iso(-30), text: 'Are the bulbs here?', via: 'chat', req: 3, replies: [news] }, ...t.messages] }
    const c = await drawn('The windy day', 'choice', LINE, true, more)
    expect(c.head).toMatch(/^Chose/)
    expect(c.text).not.toMatch(/Needs you/)
  })

  it('a line its thread wrote since stands there', async () => {
    expect((await drawn('The windy day', 'choice', 'The bulbs are ordered')).line).toBe('The bulbs are ordered')
  })
})

describe('the other cards of the thread, which asked nothing', () => {
  const props = (text: string, tag: object, min: number, streaming = false) => ({
    piece: { kind: 'card', thread: ID, text, closed: true, tag }, rowAt: iso(min), rowId: `msg-bulbs-${min}`, rowThreads: [{ id: ID, ...(streaming ? {} : { turnAt: iso(min) }) }], rowStreaming: streaming, scope: `card-${min}`, streaming, md: {},
  })
  /** The cards of `rows` in one chat, as drawn. */
  async function chat(rows: ReturnType<typeof props>[], latest = LINE, pick = false) {
    hold.threads = [thread('The windy day', 'choice', latest, pick)]
    const value = { chat: 'task-bulbs-1', showOwn: () => {}, replyField: ChatCardReplyRow }
    const cards = createElement(DrawnCardsContext.Provider, { value: drawnCardsStore() } as never, ...rows.map((r) => createElement(ChatThreadCard, { key: r.scope, ...r } as never)))
    await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ReplyThreadContext.Provider, { value } as never, cards))) })
    return [...host.querySelectorAll('[data-testid="chat-thread-card"]')]
  }
  const asks = (streaming = false) => props(WORDS, { state: 'needs', ask: ASK, options: LABELS, latest: LINE }, 0, streaming)
  /** One whose question a write of the node put on the thread, never its own words. */
  const silent = () => props('The soil is ready on both days.', { state: 'answered', latest: 'Soil ready' }, 0, true)
  const above = () => props('The bulbs came this morning.', { state: 'answered', latest: 'They came' }, -30)
  const below = () => props('The first bed is watered.', { state: 'answered', latest: 'First bulbs are in' }, 1)
  const none = (card: Element) => {
    expect(card.querySelector('[data-testid="chat-thread-card-decided"]')).toBeNull()
    expect(card.textContent).not.toMatch(/The (dry|windy) day|Chose/)
  }

  it.each([['still written', true], ['saved', false]])('the one above takes no part of the decision while the one that asked is %s', async (_name, streaming) => {
    none((await chat([above(), asks(streaming)]))[0]!)
  })
  it('nor while the one below is still written and says no question itself', async () => {
    none((await chat([above(), silent()]))[0]!)
  })
  it('the one below keeps its own line and takes no part of it, a minute after the question', async () => {
    const [asked, last] = await chat([asks(), below()], 'First bulbs are in')
    none(last!)
    expect(last!.textContent).toContain('First bulbs are in')
    expect(asked!.querySelector('[data-testid="chat-thread-card-decided"]'), 'it stands on the card that asked').not.toBeNull()
  })

  // 2026-12-27: the turn's end stores a reply and its line in two writes. Read between them, the thread still had the line of the
  // reply before, and for a moment two cards said "Chose The windy day": the one he picked on and the new one, just saved.
  it('the one below, just saved, says its own line while the thread as read has the line of the reply before', async () => {
    const [, last] = await chat([asks(), props('The first bed is watered.', { state: 'answered', latest: 'First bulbs are in' }, 20)], LINE, true)
    none(last!)
    expect(last!.querySelector('[data-testid="org-thread-tldr"]')?.textContent).toBe('First bulbs are in')
  })
  it('and the thread\'s once that is as new as the reply', async () => {
    const [, last] = await chat([asks(), below()], 'Both beds are watered')
    expect(last!.querySelector('[data-testid="org-thread-tldr"]')?.textContent).toBe('Both beds are watered')
  })
  it.each([
    ['older than the reply', { latest: 'Pick a day', latest_at: iso(0) }, 'Bulbs are in', true],
    ['older, its time kept aside as new words came', { latest: 'Pick a day', latestSaid: iso(0) }, 'Bulbs are in', true],
    ['as new as the reply', { latest: 'Pick a day', latest_at: iso(2) }, 'Bulbs are in', false],
    ['the reply\'s own, stored before its row (a held turn)', { latest: 'Bulbs are in', latest_at: iso(0) }, 'Bulbs are in', false],
    ['of a time not known', { latest: 'Pick a day' }, 'Bulbs are in', false],
    ['older, the reply writing none', { latest: 'Pick a day', latest_at: iso(0) }, undefined, false],
  ])('a thread line %s', (_name, t, own, before) => { expect(lineBeforeReply(t, iso(2), own)).toBe(before) })

  // 2026-12-27: the cards of one reply share its time, so neither is above or below the other, and the one that said more drew
  // the question, its options and "Chose" a second time. As chat-cards.tsx draws them (rowPlacesOf).
  const ofOneReply = (cards: ReturnType<typeof props>[]) => {
    const places = rowPlacesOf(cards.map((c) => c.piece) as never)
    return cards.map((c, n) => ({ ...c, scope: `card-0-${n}`, ...places.get(c.piece as never)! }))
  }
  const more = () => props('Both mornings look dry.', { state: 'working', update: true, latest: 'Both look dry' }, 0)
  it.each([['under', () => [asks(), more()]], ['over', () => [more(), asks()]]])('one of the same reply %s the one that asked takes no part of it', async (where, cards) => {
    const drawn = await chat(ofOneReply(cards()), 'Both look dry'), [asked, said] = where === 'under' ? drawn : [...drawn].reverse()
    none(said!)
    expect(said!.textContent).toContain('Both mornings look dry.')
    expect(asked!.querySelector('[data-testid="chat-thread-card-decided"]'), 'it stands on the card that asked').not.toBeNull()
  })
  it('a question the node put itself stands on one card of the reply', async () => {
    const drawn = await chat(ofOneReply([more(), props('The soil is ready on both days.', { state: 'answered', latest: 'Soil ready' }, 0)]))
    expect(drawn.map((c) => !!c.querySelector('[data-testid="chat-thread-card-decided"]'))).toEqual([false, true])
  })
})

