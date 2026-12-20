/**
 * The live words show exactly once on every kind of card (threads_card_stream; 2026-12-10 review 2,
 * F1 and the marker guard). A card that is asked in a task, holds its task's ask, or was acknowledged
 * draws no entry and no description, so none of its row models holds the answer being written; main
 * drew the words there anyway, and the row models dropped them. The card draws one live row of its own
 * then (card-live-words.tsx LiveOwnRow). Rendered with real React on a DOM: over every gate of the card
 * (thread-card-ack.ts CARD_GATES), boxed and not, with and without a waiting message of his, a card
 * with a live reply holds exactly one `[data-testid="org-thread-live"]`, and nothing of the rendered
 * card (text, attribute, aria label, test id) holds the rows thread's build mark (card-live-thread.ts FILL).
 * Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const flags: Record<string, boolean> = {}
// The socket is never reached: every method of it a no-op (one that subscribes hands back its own undo).
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], useThreadsOn: () => true, experimentalOn: (k: string) => !!flags[k] }))
// Markdown as plain escaped text: the sanitizer needs a browser window this DOM does not give it.
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { CardStreamContext, LiveStore } = await import('../../web/src/components/org/card-stream')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { CARD_GATES } = await import('../../web/src/components/org/thread-card-ack')
const { REPLY_IS_CARD_NEEDS } = await import('../../src/core/org/thread-reply-view')

/** The rows thread's build mark (card-live-thread.ts FILL): never anywhere on screen. */
const FILL = '\u2063'
const NOW = Date.parse('2026-12-10T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
/** The turn began after everything the thread holds, on the server's clock. */
const TURN = NOW - 30_000
const SID = 'sess-garden-1'
const WORDS = 'The beans are staked and tied.'

type Gate = (typeof CARD_GATES)[number]
/** A thread drawn as each gate makes a card (OrgThreads.tsx ThreadCard reads them). */
function threadOf(gate: Gate, waiting: boolean, n: number) {
  const id = `th-0a1b2c3d4f${String(n).padStart(2, '0')}`
  const his = waiting ? [{ id: `tm-0a1b2c3d4f${String(n).padStart(2, '0')}`, at: at(5), text: 'Are the beans staked?', via: 'chat' }] : []
  const base = { id, title: 'Bean poles', titled: true, state: 'working', createdAt: at(60), updatedAt: at(5), reply: 'Poles are cut.', replyIs: 'reply', replyAt: at(40), messages: his }
  const needs = { state: 'needs' }
  const by: Record<Gate, Record<string, unknown>> = {
    asked: { askedIn: { task: 'task-bean-1', title: 'Stake the beans', ask: 'Hazel or bamboo?', via: 'owner' } },
    held: { heldAsk: { id: 'ask-bean-1', ask: 'Hazel or bamboo?', was: 'working' } },
    known: { state: 'pending', ackedAt: at(30) },
    needs,
    choice: { ...needs, choice: { board: 'board-bean', id: 'choice-bean-1', options: [{ value: 'hazel', label: 'Hazel' }, { value: 'bamboo', label: 'Bamboo' }] } },
    letter: { ...needs, letter: { id: 'letter-bean-1', task: 'task-bean-1', options: [{ id: 'hazel', label: 'Hazel' }, { id: 'bamboo', label: 'Bamboo' }] } },
  }
  return { ...base, ...by[gate] } as never
}

function stateOf(t: unknown) {
  return { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.IS_REACT_ACT_ENVIRONMENT = true
  // What a browser has and this DOM does not: an element's size and style read empty.
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  // No server here: every read the card's parts make answers empty.
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
})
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

/** Every text node, attribute value (aria labels and test ids among them) of the rendered card. */
function everyString(el: Element): string[] {
  const out: string[] = []
  const walk = (n: Node) => {
    if (n.nodeType === 3) out.push(n.textContent ?? '')
    if (n.nodeType === 1) for (const a of Array.from((n as Element).attributes)) out.push(`${a.name}=${a.value}`)
    for (const c of Array.from(n.childNodes)) walk(c)
  }
  walk(el)
  return out
}

async function draw(t: never) {
  const store = new LiveStore()
  store.begin(TURN)
  store.put(new Map([[(t as { id: string }).id, { thread: (t as { id: string }).id, words: WORDS, writing: true }]]))
  const card = createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks: [], state: stateOf(t), onFollowUp: null, name: 'Garden', now: NOW, snoozed: false, owner: undefined, foldable: false })
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(CardStreamContext.Provider, { value: { sid: SID, store } }, card))) })
}

describe('a card with a live reply draws its words exactly once, whatever gate it is drawn under', () => {
  it('the gates are the card\'s own (thread-card-ack.ts CardAckGates less replyCard)', () => {
    expect([...CARD_GATES].sort()).toEqual(['asked', 'choice', 'held', 'known', 'letter', 'needs'])
  })
  let n = 0
  for (const gate of CARD_GATES) for (const boxed of [false, true]) for (const waiting of [false, true]) {
    const k = ++n
    it(`${gate}, ${boxed ? 'boxed' : 'not boxed'}, ${waiting ? 'with' : 'without'} a waiting message of his: one live row, no build mark`, async () => {
      Object.assign(flags, Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])), { threads_reply_is_card: true, threads_card_stream: true, threads_one_card: true, ask_threads: true, ...(boxed ? { threads_card_boxes: true } : {}) })
      await draw(threadOf(gate, waiting, k))
      expect(host.querySelectorAll('[data-testid="org-thread"]').length, 'the card is drawn').toBe(1)
      expect(host.querySelectorAll('[data-testid="org-thread-live"]').length).toBe(1)
      expect(host.textContent).toContain(WORDS)
      expect(everyString(host).filter((s) => s.includes(FILL))).toEqual([])
    })
  }
})
