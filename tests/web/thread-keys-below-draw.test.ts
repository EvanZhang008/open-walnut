/**
 * The thread card with its keys at the bottom (threads_keys_below, 2026-12-22), drawn with real React on a
 * DOM on both cards (the node's own and a card of a task below). Walks every status a message has and every
 * kind of box, so a new one is held to it too: each box says its status and draws its keys in its LAST row,
 * none in its head; the card's foot holds one field, then the key that acknowledges its replies. With the
 * switch off the card is the one of before. Invented garden data.
 *
 * KEYS_BELOW_HTML=<file> also writes the drawn cards there, for a look at them with the real styles.
 */
import { writeFileSync } from 'node:fs'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { named } from '../../src/core/org/which-message-name.js'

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

{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as unknown as { Element: unknown }).Element
  g.HTMLElement = dom.window.HTMLElement
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class {
    cb: (e: unknown[]) => void
    constructor(cb: (e: unknown[]) => void) { this.cb = cb }
    observe() {}
    unobserve() {}
    disconnect() {}
  }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response(JSON.stringify({ sendCapabilities: ['thread-box-v1', 'thread-box-below-v1'] }), { status: 200, headers: { 'content-type': 'application/json' } })
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { BOX_KINDS } = await import('../../web/src/components/org/thread-card-boxes-model')
const { KEYS_BELOW_CARD } = await import('../../web/src/components/org/keys-below')
const { MESSAGE_STATUSES5, status5Of } = await import('../../src/core/org/thread-status5')
const { setReadsNothingRead } = await import('../../src/core/org/thread-view')
const { replyKeyOf } = await import('../../src/core/org/thread-reply-view')

type Row = Record<string, unknown>
const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const LEAD = { id: 'task-garden-1', title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
const BELOW = { task_id: 'task-roses-1', title: 'Roses' }
const LONG = 'Five centimetres, kept clear of the stems. The bark goes down after the first frost, once the soil has settled. '.repeat(4).trim()
let serial = 0
const reply = (min: number, text: string, more: Row = {}) => ({ name: 'A1', id: `rp-0b1c2d3e5a${(serial += 1).toString(16).padStart(2, '0')}`, at: at(min), filedAt: at(min), kind: 'answer', text, from: 'answer', ...more })
const asked = (n: number, min: number, text: string, more: Row = {}) => ({ id: `tm-0b1c2d3e5b${n.toString(16).padStart(2, '0')}`, at: at(min), text, via: 'chat', readsNothing: true, req: n, round: 'A', ...more })
const answered = (n: number, min: number, text: string, answer: string, more: Row = {}) => asked(n, min, text, { answer: { text: answer, at: at(min - 5), part: true }, replies: [reply(min - 5, answer, more)] })
const old = asked(1, 90, 'Which mulch?', { readAt: at(70), answer: { text: 'Bark.', at: at(85), part: true }, replies: [reply(85, 'Bark.', { acted: { how: 'ack', at: at(70) } })] })
const card = (id: string, more: Row = {}): Row => named({ id: `th-0b1c2d3e5c${id}`, title: 'Mulch for the roses', titled: true, state: 'answered', createdAt: at(100), updatedAt: at(5), latest: 'The bark is here; two beds are still open.', messages: [old, answered(2, 30, 'How thick a layer?', LONG), answered(3, 20, 'And for the hedge?', 'Three centimetres under the hedge.')], ...more })
const DECIDE: Row = { state: 'needs', needsAt: at(10), ask: 'Now, or after the rain?', askId: 'ask-mulch-1', options: [{ id: 'now', label: 'Mulch now', recommended: true, detail: 'The bark is dry today' }, { id: 'rain', label: 'After the rain', detail: 'Two days later' }], reply: 'The bark is here.', replyAt: at(10), replyIs: 'reply' }
const later = (min: number) => new Date(NOW + min * 60_000).toISOString()

/** A card for every status and every kind of box: a new one fails the first test until it is here. */
const STATUSES: Record<(typeof MESSAGE_STATUSES5)[number], Row> = {
  decide: card('01', DECIDE),
  read: card('02', { messages: [old, answered(2, 30, 'How thick a layer?', LONG), answered(3, 20, 'And for the hedge?', `${LONG} `.repeat(10))] }),
  wait: card('03', { messages: [old, answered(2, 30, 'How thick a layer?', LONG, { snoozed: { until: later(10), at: at(1) } })] }),
  acknowledged: card('04', { messages: [answered(2, 30, 'How thick a layer?', LONG, { acted: { how: 'ack', at: at(3) } }), answered(3, 20, 'And for the hedge?', 'Three centimetres under the hedge.')] }),
}
const KINDS: Record<(typeof BOX_KINDS)[number], Row> = {
  answer: card('05'),
  decision: card('06', DECIDE),
  holding: card('07', { state: 'working', messages: [old, asked(2, 20, 'How thick a layer?', { answer: { text: 'Let me measure the beds first.', at: at(15), interim: true } })] }),
  waiting: card('08', { state: 'pending', messages: [old, asked(2, 20, 'How thick a layer?')] }),
  update: card('09', { reply: 'The bed is dug.', replyAt: at(5), replyIs: 'reply', messages: [old] }),
  opener: card('0a', { messages: [], opener: { id: 'rp-0b1c2d3e5aff', from: 'node', at: at(50), text: 'The plot plan is ready.' } }),
}
const ROWS = [...Object.entries(STATUSES).map(([k, r]) => [`status ${k}`, r] as const), ...Object.entries(KINDS).map(([k, r]) => [`kind ${k}`, r] as const)]
const CARDS = ['own', 'below'] as const

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
const pages: string[] = []
const OUT = process.env.KEYS_BELOW_HTML
const clear = async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
}
// A message typed on the card reads nothing before it, as the page has it (reads-nothing-switch.ts).
beforeAll(() => setReadsNothingRead(() => true))
afterAll(() => setReadsNothingRead(() => false))
beforeEach(() => {
  localStorage.clear()
  Object.assign(flags, { threads: true }, {
    threads_reply_is_card: true, threads_card_boxes: true, threads_box_input: true, threads_one_card: true, threads_conversation_status: true, threads_requests: true, threads_ack_stays: true, threads_keys_below: true,
  })
})
afterEach(async () => {
  await clear()
  for (const k of Object.keys(flags)) delete flags[k]
})
async function draw(which: (typeof CARDS)[number], row: Row) {
  await clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const t = { ...row, status5: status5Of(row as never, NOW), ...(which === 'below' ? { owner: BELOW } : {}) } as never
  const state = { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement('ul', { className: `org-threads${flags.threads_keys_below ? ' is-keys-below-list' : ''}` }, createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks: [LEAD], state, onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: LEAD, foldable: false, inList: true })))) })
  await act(async () => { await new Promise((r) => setTimeout(r, 0)) })
}
const boxes = () => Array.from(host.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry"]'))
const statusOf = (box: Element) => box.querySelector('[data-testid="org-conversation-status"]')?.getAttribute('data-status')
/** A decision and words to read are one word to him: a card with a decision box asks by it. */
const headDecides = () => headWord() === 'Needs you' && boxes().some((b) => statusOf(b) === 'decide')
const headWord = () => host.querySelector('[data-testid="org-thread-state"]')?.textContent?.trim()
/** The head asks him to read exactly when a message of the card does, or the card's own Acknowledge does; his decision and a snooze come from the thread. */
const headAgrees = () => {
  const head = headWord()
  const asks = boxes().some((b) => statusOf(b) === 'read') || (head === 'Needs you' && !!host.querySelector('[data-testid="org-thread-ack"]'))
  expect(head, host.innerHTML).toBeTruthy()
  if (headDecides()) return
  // Put aside whole, it waits whatever its messages say; one snoozed message never hides one to read.
  if (head === 'Snoozed' && host.querySelector('[data-snoozed="true"]')) return
  expect(head === 'Needs you', `head "${head}" over [${boxes().map(statusOf).join(', ')}]`).toBe(asks)
}
const openEarlier = async () => {
  const load = Array.from(host.querySelectorAll<HTMLElement>('[data-testid="org-thread-history"]')).find((b) => b.getAttribute('aria-expanded') !== 'true')
  if (load) await act(async () => { load.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
}

describe('the card with its keys at the bottom', () => {
  it('every status and every kind of box has a card here', () => {
    expect(Object.keys(STATUSES).sort()).toEqual([...MESSAGE_STATUSES5].sort())
    expect(Object.keys(KINDS).sort()).toEqual([...BOX_KINDS].sort())
  })

  it.each(CARDS.flatMap((c) => ROWS.map(([what, row]) => [c, what, row] as const)))('%s card, %s: status and keys in the last row of each box, none above', async (which, what, row) => {
    await draw(which, row)
    if (OUT) pages.push(`<h2>${which}: ${what}</h2>${host.innerHTML}`)
    expect(host.querySelector(`.${KEYS_BELOW_CARD}`), 'the card is drawn the new way').toBeTruthy()
    expect(boxes().length).toBeGreaterThan(0)
    // One with nothing in it for him is one line, which opens it whole.
    for (const line of Array.from(host.querySelectorAll<HTMLElement>('[data-testid="org-thread-box-line"]'))) await act(async () => { line.click() })
    expect(host.querySelector('[data-folded]')).toBeNull()
    for (const box of boxes()) {
      const rows = box.querySelectorAll('.org-thread-entry-meta')
      expect(rows.length, box.outerHTML).toBe(1)
      const said = Array.from(box.querySelectorAll('[data-testid="org-conversation-status"]'))
      // None where the work goes on: WIP is the word of its Request or its thread, never of one message.
      expect(said.length, box.outerHTML).toBeLessThanOrEqual(1)
      expect(said.map((w) => w.getAttribute('data-status'))).not.toContain('wip')
      if (said[0]) expect(rows[0]!.contains(said[0]), 'its status is in its last row').toBe(true)
      // A decision that waits is answered by its options and his own words, the last of them: no Reply beside them.
      const waits = box.dataset.kind === 'decision'
      expect(box.querySelectorAll('[data-testid="org-thread-box-reply"]').length).toBe(waits ? 0 : 1)
      expect(box.querySelectorAll('textarea').length).toBe(waits ? 1 : 0)
      const keys = Array.from(box.querySelectorAll('button')).filter((b) => /^(Acknowledge|Snooze|Reply)/.test(b.textContent ?? ''))
      for (const key of keys) expect(rows[0]!.contains(key), key.outerHTML).toBe(true)
      // It asks to be read exactly when it has the key that reads it (one he snoozed keeps its key).
      const status = said[0]?.getAttribute('data-status')
      if (status !== 'wait') expect(keys.some((k) => k.textContent === 'Acknowledge'), box.outerHTML).toBe(status === 'read')
    }
    // The foot: one field for the card.
    expect(host.querySelectorAll('textarea').length).toBeLessThanOrEqual(1)
    await openEarlier()
    headAgrees()
  })

  // The served status goes by his acts on each reply, a box's key by the words it draws: each row here is one where the two could part.
  /** The row, and its head's word on each card where the case fixes it. */
  const APART: Record<string, [Row, { own?: string; below?: string }]> = {
    'closed over words he never opened': [{ ...STATUSES.read, id: 'th-0b1c2d3e5c10', closed: { at: at(1), how: 'acked', by: 'agent' } }, { own: 'Done', below: 'Done' }],
    // Every write that sets the old mark on a numbered reply stores his act on it too, and the act alone says it is read (b7c4eda9e1). A result he acknowledged is Done.
    'open, the whole card acknowledged': [card('11', { state: 'pending', ackedAt: at(2), ackedResult: true, reactedAt: at(2), known: { through: 'tm-0b1c2d3e5b02', by: 'human', at: at(2) }, messages: [asked(2, 30, 'How thick a layer?', { readAt: at(2), answer: { text: LONG, at: at(25), part: true }, replies: [reply(25, LONG, { acted: { how: 'ack', at: at(2) } })] })] }), { own: 'Done', below: 'Done' }],
    'a note filed under no request': [card('12', { reply: 'The bed is dug.', replyAt: at(5), replyIs: 'reply', messages: [asked(2, 30, 'How thick a layer?', { readAt: at(20), answer: { text: 'Five.', at: at(25), part: true }, replies: [reply(25, 'Five.', { acted: { how: 'ack', at: at(20) } })] })] }), { own: 'Needs you', below: 'Needs you' }],
    'a question in words, all else read': [card('14', { ...DECIDE, options: undefined, askId: undefined, messages: [old, asked(2, 12, 'Do we mulch today?', { readAt: at(8), answer: { text: 'Now, or after the rain?', at: at(10), part: true }, replies: [reply(10, 'Now, or after the rain?', { kind: 'ask' })] })] }), { own: 'Needs you', below: 'Needs you' }],
    'a first post that only says its title': [card('15', { messages: [], opener: { id: 'rp-0b1c2d3e5afe', from: 'node', at: at(50), text: 'Mulch for the roses' } }), { own: 'Needs you' }],
    'closed with one message snoozed': [card('16', { closed: { at: at(1), how: 'acked', by: 'agent' }, messages: [old, answered(2, 30, 'How thick a layer?', LONG, { snoozed: { until: later(10), at: at(1) } }), answered(3, 20, 'And for the hedge?', 'Three.')] }), { own: 'Done', below: 'Done' }],
    'his decision on a closed thread': [{ ...STATUSES.decide, id: 'th-0b1c2d3e5c13', closed: { at: at(1), how: 'acked', by: 'agent' } }, { own: 'Done', below: 'Done' }],
  }
  it.each(CARDS.flatMap((c) => Object.keys(APART).map((k) => [c, k] as const)))('%s card, %s: its head says what its messages say', async (which, what) => {
    const [row, words] = APART[what]!
    await draw(which, row)
    await openEarlier()
    headAgrees()
    if (words[which]) expect(headWord()).toBe(words[which])
    if (row.closed) for (const b of boxes()) expect(statusOf(b)).not.toBe('decide')
  })

  it.each(CARDS)('%s card: the foot acknowledges every answer to read, beside the field, a decision or none', async (which) => {
    for (const row of [STATUSES.read, STATUSES.decide]) {
      await draw(which, row)
      const all = host.querySelector<HTMLElement>('[data-testid="org-thread-ack-all"]')
      expect(all?.textContent, host.innerHTML).toBe('Acknowledge 2 replies')
      expect(all!.closest('[data-testid="org-thread-entry"]'), 'the key is the card\'s, in no message').toBeNull()
      expect(host.querySelectorAll('textarea').length).toBe(1)
    }
  })

  it.each(CARDS)('%s card: an earlier update the newest one carries has its Acknowledge too, and the card counts it', async (which) => {
    await draw(which, card('0b', { reply: 'The bed is dug and raked.', replyEarlier: 'The spade is on the bench.', replyKey: replyKeyOf('The bed is dug and raked.'), replyAt: at(5), replyIs: 'reply', messages: [old, answered(2, 30, 'How thick a layer?', LONG)] }))
    const load = Array.from(host.querySelectorAll<HTMLElement>('[data-testid="org-thread-history"]')).find((b) => b.getAttribute('aria-expanded') !== 'true')
    if (load) await act(async () => { load.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) })
    const note = host.querySelector<HTMLElement>('[data-entry="earlier-note"]')
    expect(note, host.innerHTML).toBeTruthy()
    const asks = boxes().filter((b) => b.querySelector('[data-testid="org-conversation-status"]')?.getAttribute('data-status') === 'read')
    expect(asks).toContain(note)
    for (const b of asks) expect(b.querySelector('[data-testid="org-thread-entry-ack"]'), b.outerHTML).toBeTruthy()
    expect(host.querySelector('[data-testid="org-thread-ack-all"]')?.textContent).toBe(`Acknowledge ${asks.length} replies`)
  })

  it.each(CARDS)('%s card: a closed thread asks for nothing, so no message of it says to read it', async (which) => {
    await draw(which, { ...STATUSES.read, id: 'th-0b1c2d3e5c0c', closed: { at: at(1), how: 'acked' } })
    for (const b of boxes()) expect(b.querySelector('[data-testid="org-conversation-status"]')?.getAttribute('data-status'), b.outerHTML).not.toBe('read')
  })

  it('with the switch off no part of the new card is drawn', async () => {
    delete flags.threads_keys_below
    for (const which of CARDS) {
      await draw(which, STATUSES.read)
      expect(host.querySelector(`.${KEYS_BELOW_CARD}`)).toBeNull()
      expect(host.querySelector('.org-thread-box-last')).toBeNull()
    }
  })

  it('writes the page when asked to', () => {
    if (OUT) writeFileSync(OUT, pages.join('\n'))
    expect(true).toBe(true)
  })
})
