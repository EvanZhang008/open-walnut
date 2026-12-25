/**
 * Every conversation of a thread card has a Reply, whatever its status (2026-12-22, the user: he must be
 * able to reply to any conversation at any time, an acknowledged one too; web/src/components/org/thread-box-reply.tsx).
 * Rendered with real React on a DOM, on both cards: the node's own and a card of a task below. The tables
 * read MESSAGE_STATUSES5 (src/core/org/thread-status5.ts) and BOX_KINDS: a new status or kind of box fails
 * until it has a card here, and a drawn box without the key fails on any. Then what a press opens, that no
 * box ever has two fields, and what a send names: that box, never the open decision. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'

// Drafts wait in localStorage: a store of its own here (this DOM gives none), so a field's words can move to another's key.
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
// The socket is never reached: a call waits for ever, a subscription hands back its own undo.
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: (_o, k) => (k === 'sendRpc' ? () => new Promise(() => {}) : () => () => {}) }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k] }))
// Markdown as plain escaped text: the sanitizer needs a browser window this DOM does not give it.
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
// An approval arriving raises no system notice here, and this window is no test run's.
vi.mock('../../web/src/components/approvals/approval-notify', () => ({ showApprovalNotice: () => {}, clearApprovalNotice: () => {}, keepApprovalNotices: () => {}, setApprovalOpener: () => {} }))
vi.mock('../../web/src/api/test-run', async (orig) => ({ ...(await orig<Record<string, unknown>>()), testRunLabel: () => null }))

const writes: Array<{ url: string; body: Record<string, unknown> }> = []
const server = { takes: ['thread-box-v1', 'thread-box-below-v1'] }
// The page this DOM draws, set up before react-dom loads: it reads whether a document hears `input` once, as it
// loads, and without that his typing never reaches a field's onChange (the drafts store would get nothing).
let active: Element | null = null
{
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom.window as unknown as { Element: unknown }).Element
  g.IS_REACT_ACT_ENVIRONMENT = true
  // The decision's own field reads its element class on his typing (stay-said.tsx fieldAtPress).
  g.HTMLElement = dom.window.HTMLElement
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.IntersectionObserver = class { observe() {} unobserve() {} disconnect() {} }
  g.requestAnimationFrame = (cb: (t: number) => void) => setTimeout(() => cb(0), 0)
  g.cancelAnimationFrame = (id: ReturnType<typeof setTimeout>) => clearTimeout(id)
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  // The server: what it takes in a send, and each write it is asked for.
  g.fetch = async (url: unknown, init?: { method?: string; body?: string }) => {
    if (init?.method === 'POST') writes.push({ url: String(url), body: JSON.parse(init.body ?? '{}') as Record<string, unknown> })
    const body = String(url).includes('/api/config') ? { sendCapabilities: server.takes } : { thread: {} }
    return new Response(JSON.stringify(body), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  // The focus as a browser keeps it: on the element focused while it is on the page, else on the body
  // (an element taken off the page takes the focus with it).
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => (active?.isConnected ? active : dom.document.body) })
  // A textarea as a browser keeps it: its default words show until its value is set, and never after.
  const area = Object.getPrototypeOf(dom.document.createElement('textarea')) as object
  // The caret keeper reads what kind of box his typing is in.
  Object.assign(g, { HTMLTextAreaElement: area.constructor, Node: (dom.window as unknown as { Node: unknown }).Node })
  const set = new WeakSet<object>()
  Object.defineProperty(area, 'value', { configurable: true, get(this: Element) { return this.textContent }, set(this: Element, v: string) { set.add(this); this.textContent = v } })
  Object.defineProperty(area, 'defaultValue', { configurable: true, get(this: Element) { return this.textContent }, set(this: Element, v: string) { if (!set.has(this)) this.textContent = v } })
  // This DOM has no caret; a refused send puts one after the words it gives back.
  Object.defineProperty(area, 'setSelectionRange', { configurable: true, value: () => {} })
  dom.window.HTMLElement.prototype.focus = function focus(this: Element) { active = this }
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { initComposerCaretKeep } = await import('../../web/src/utils/composer-caret-keep')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { BOX_KINDS } = await import('../../web/src/components/org/thread-card-boxes-model')
const { MESSAGE_STATUSES5, status5Of } = await import('../../src/core/org/thread-status5')
const { REPLY_IS_CARD_NEEDS } = await import('../../src/core/org/thread-reply-view')
const { boxReplyDraftKey, cardDraftKey } = await import('../../web/src/components/org/thread-box-draft')
const { noteBegun } = await import('../../web/src/components/org/words-begun')
const { draftKeysChanged, readDraft, readDraftJson, writeDraft, writeDraftJson } = await import('../../web/src/utils/drafts')
const { _forgetServerSends } = await import('../../web/src/utils/server-sends')

const NOW = Date.now()
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ID = 'th-0b1c2d3e4f11'
const MINE = 'tm-0b1c2d3e4f11'
const OLD = 'tm-0b1c2d3e4f12'
const LEAD = { id: 'task-garden-1', title: 'Garden', phase: 'AGENT_COMPLETE', session_id: 'sess-garden-1', threads_on: true, org_role: 'lead', user_status: { state: 'working', actions: [] } } as never
const BELOW = { task_id: 'task-roses-1', title: 'Roses' }
type Row = Record<string, unknown>

const reply = (n: number, min: number, text: string, more: Row = {}) => ({ name: 'A1', id: `rp-0b1c2d3e4f1${n}`, at: at(min), filedAt: at(min), kind: 'answer', text, from: 'answer', ...more })
const asked = (id: string, n: number, min: number, text: string, more: Row = {}) => ({ id, at: at(min), text, via: 'follow-up', readsNothing: true, req: n, round: 'A', ...more })
const read = (more: Row = {}) => asked(MINE, 2, 20, 'How thick a layer?', { answer: { text: 'Five centimetres.', at: at(15), part: true }, replies: [reply(2, 15, 'Five centimetres.', more)] })
const acknowledged = asked(OLD, 1, 40, 'Which mulch?', { readAt: at(30), answer: { text: 'Bark.', at: at(35), part: true }, replies: [reply(1, 35, 'Bark.', { acted: { how: 'ack', at: at(30) } })] })
const card = (more: Row = {}): Row => ({ id: ID, title: 'Mulch for the roses', titled: true, state: 'answered', createdAt: at(60), updatedAt: at(5), messages: [acknowledged, read()], ...more })
const DECIDE: Row = { state: 'needs', needsAt: at(10), ask: 'Now, or after the rain?', askId: 'ask-mulch-1', options: [{ id: 'now', label: 'Mulch now' }, { id: 'rain', label: 'After the rain' }], reply: 'The bark is here.', replyAt: at(10), replyIs: 'reply' }

const STATUSES: Record<(typeof MESSAGE_STATUSES5)[number], Row> = {
  decide: card(DECIDE),
  read: card(),
  wait: card({ messages: [acknowledged, read({ snoozed: { until: new Date(NOW + 600_000).toISOString(), at: at(1) } })] }),
  acknowledged: card(),
}
const KINDS: Record<(typeof BOX_KINDS)[number], Row> = {
  answer: card(),
  decision: card(DECIDE),
  holding: card({ state: 'working', messages: [acknowledged, asked(MINE, 2, 20, 'How thick a layer?', { answer: { text: 'Let me measure.', at: at(15), interim: true } })] }),
  // His own ask with no answer yet.
  waiting: card({ state: 'pending', messages: [acknowledged, asked(MINE, 2, 20, 'How thick a layer?')] }),
  update: card({ reply: 'The bed is dug.', replyAt: at(5), replyIs: 'reply', messages: [acknowledged] }),
  opener: card({ messages: [], opener: { id: 'rp-0b1c2d3e4f19', from: 'node', at: at(50), text: 'The plot plan is ready.' } }),
}
const MORE: Record<string, Row> = {
  'a closed card': card({ closed: { how: 'acked', at: at(2), by: 'human' }, by: 'human' }),
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
const sent: Array<{ text: string; box?: unknown; seen?: unknown }> = []
/** While set: the server has not taken his send yet. */
let taken: Promise<void> | null = null
beforeEach(() => {
  active = null
  sent.length = 0
  writes.length = 0
  server.takes = ['thread-box-v1', 'thread-box-below-v1']
  _forgetServerSends()
  localStorage.clear()
  Object.assign(flags, Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])), { threads_reply_is_card: true, threads_card_boxes: true, threads_box_input: true, threads_one_card: true, threads_conversation_status: true, threads_requests: true })
})
const clear = async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
}
afterEach(async () => {
  await clear()
  for (const k of Object.keys(flags)) delete flags[k]
})

const CARDS = ['the node\'s own card', 'a card of a task below'] as const
type Which = (typeof CARDS)[number]
async function press(el: Element) { await act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) }) }
/** The card drawn whole: with what it holds behind Load earlier shown. */
async function draw(which: Which, row: Row) {
  await clear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  const t = { ...row, status5: status5Of(row as never, NOW), ...(which === CARDS[1] ? { owner: BELOW } : {}) } as never
  const state = { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never
  const onFollowUp = async (_id: string, text: string, _images?: unknown, box?: unknown, _on?: unknown, seen?: unknown) => { sent.push({ text, box, seen }); await taken; return true }
  await act(async () => { root!.render(createElement(MemoryRouter, null, createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks: [LEAD], state, onFollowUp, name: 'Garden', now: NOW, snoozed: false, owner: LEAD, foldable: false }))) })
  const earlier = host.querySelector('[data-testid="org-thread-history"]')
  if (earlier) await press(earlier)
}
const boxes = () => Array.from(host.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry"]'))
const boxOf = (entry: string) => host.querySelector<HTMLElement>(`[data-testid="org-thread-entry"][data-entry="${entry}"]`)!
const keysOf = (box: Element) => Array.from(box.querySelectorAll<HTMLElement>('[data-testid="org-thread-box-reply"]'))
const own = (box: Element) => box.querySelector<HTMLTextAreaElement>('[data-testid="org-thread-box-reply-field"] textarea')
async function type(field: HTMLTextAreaElement, words: string) {
  let proto: object | null = Object.getPrototypeOf(field)
  let set: ((this: HTMLTextAreaElement, v: string) => void) | undefined
  while (proto && !set) { set = Object.getOwnPropertyDescriptor(proto, 'value')?.set; proto = Object.getPrototypeOf(proto) }
  await act(async () => {
    set!.call(field, words)
    field.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
  })
}

describe('every drawn box has a Reply', () => {
  it('every status and every kind of box has a card here (a new one fails until it has)', () => {
    expect(Object.keys(STATUSES).sort()).toEqual([...MESSAGE_STATUSES5].sort())
    expect(Object.keys(KINDS).sort()).toEqual([...BOX_KINDS].sort())
    for (const [status, row] of Object.entries(STATUSES)) expect(Object.values(status5Of(row as never, NOW).messages), status).toContain(status)
  })

  const ROWS = [...Object.entries(STATUSES).map(([k, r]) => [`status ${k}`, r, null] as const), ...Object.entries(KINDS).map(([k, r]) => [`kind ${k}`, r, k] as const), ...Object.entries(MORE).map(([k, r]) => [k, r, null] as const)]
  it.each(CARDS.flatMap((c) => ROWS.map(([what, row, kind]) => [c, what, row, kind] as const)))('%s, %s: its key, and a press gives that box one field, focused', async (which, _what, row, kind) => {
    await draw(which, row)
    if (kind) expect(boxes().map((b) => b.dataset.kind), 'the kind is drawn').toContain(kind)
    expect(boxes().length).toBeGreaterThan(0)
    for (const box of boxes()) {
      const at = `${box.dataset.kind} ${box.dataset.entry}`
      const keys = keysOf(box)
      expect(keys.map((k) => k.textContent), at).toEqual(['Reply'])
      expect(keys[0]!.closest('.org-thread-box-end'), `${at}: in its foot`).toBeTruthy()
      await press(keys[0]!)
      const field = document.activeElement as HTMLTextAreaElement
      expect(field.localName, `${at}: a field has the focus`).toBe('textarea')
      expect(box.querySelectorAll('textarea').length, `${at}: never two fields`).toBeLessThanOrEqual(1)
      // Its own field, in it: the decision's where its box draws that one already.
      expect(box.contains(field), `${at}: the field is in its own message`).toBe(true)
      if (field !== own(box)) expect(box.dataset.kind, `${at}: the decision's own field`).toBe('decision')
    }
  })

  it('the switch off: no box has one', async () => {
    flags.threads_box_input = false
    for (const which of CARDS) { await draw(which, STATUSES.decide); expect(keysOf(host), which).toEqual([]) }
  })
})

describe('a reply from a box while the card waits on his decision', () => {
  it.each(CARDS)('%s: it names that box, never the decision, and what he typed is kept until sent', async (which) => {
    await draw(which, STATUSES.decide)
    await press(keysOf(boxOf(OLD))[0]!)
    await type(own(boxOf(OLD))!, 'And for the tulips?')
    await vi.waitFor(() => expect(readDraft(boxReplyDraftKey(ID, OLD))).toBe('And for the tulips?'))
    // Drawn again (news, a fold): the field is there with his words, and takes no focus.
    active = null
    await draw(which, STATUSES.decide)
    await vi.waitFor(() => expect(own(boxOf(OLD))?.value).toBe('And for the tulips?'))
    expect(document.activeElement).toBe(document.body)
    // A press on the key goes to words begun, never closes them away.
    await press(keysOf(boxOf(OLD))[0]!)
    expect(document.activeElement).toBe(own(boxOf(OLD)))
    await press(boxOf(OLD).querySelector('[data-testid="org-thread-box-follow-send"]')!)
    await vi.waitFor(() => expect(own(boxOf(OLD)), 'sent: its field closes').toBeNull())
    // The focus stays on this box, never the resting field, where his next words would answer the decision.
    expect(document.activeElement).toBe(keysOf(boxOf(OLD))[0]!)
    if (which === CARDS[0]) expect(sent).toEqual([{ text: 'And for the tulips?', box: { re: OLD, reply: expect.stringMatching(/^rp-/), at: expect.any(String) }, seen: undefined }])
    else {
      expect(writes).toHaveLength(1)
      expect(writes[0]!.body).toMatchObject({ text: 'And for the tulips?', thread: ID, threadRe: OLD, threadReply: expect.stringMatching(/^rp-/), owner: BELOW.task_id })
      expect(Object.keys(writes[0]!.body).filter((k) => k === 'ask_id' || k === 'card_seen')).toEqual([])
    }
  })

  it('with the keys at the bottom (threads_keys_below) the decision\'s Reply opens a field in its own message, as every other one does', async () => {
    flags.threads_keys_below = true
    for (const which of CARDS) {
      await draw(which, STATUSES.decide)
      const box = boxes().find((b) => b.dataset.kind === 'decision')!
      await press(keysOf(box)[0]!)
      expect(box.querySelectorAll('textarea'), which).toHaveLength(1)
      expect(document.activeElement, which).toBe(box.querySelector('textarea'))
    }
  })

  // 2026-12-23: he sent and typed on; the send's focus was on the key, and his next letter was lost there.
  it.each([['while it is on its way', false], ['once its field closed', true]] as const)('he types on right after his send, %s: into this box\'s Reply again, never the decision\'s field', async (_when, closed) => {
    const rects = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'getClientRects')
    Object.defineProperty(window.HTMLElement.prototype, 'getClientRects', { configurable: true, value: () => [{}] })
    const stop = initComposerCaretKeep({ doc: document, now: () => performance.now() })
    try {
      await draw(CARDS[0], STATUSES.decide)
      const key = keysOf(boxOf(MINE))[0]!
      await press(key)
      await type(own(boxOf(MINE))!, 'And for the tulips?')
      const enter = boxOf(MINE).querySelector('[data-testid="org-thread-box-follow-send"]')!
      if (closed) { await press(enter); await vi.waitFor(() => expect(own(boxOf(MINE))).toBeNull()) } else enter.dispatchEvent(new window.Event('click', { bubbles: true }))
      expect(document.activeElement).toBe(key)
      await act(async () => { key.dispatchEvent(Object.assign(new window.Event('keydown', { bubbles: true }), { key: 'O' })) })
      expect(own(boxOf(MINE)), 'its field is open').toBeTruthy()
      expect(document.activeElement).toBe(own(boxOf(MINE)))
      await type(own(boxOf(MINE))!, 'Or')
      await vi.waitFor(() => expect(sent).toHaveLength(1))
      await act(async () => {})
      expect(own(boxOf(MINE))?.value, 'the send taken: his next words stay').toBe('Or')
    } finally {
      stop()
      if (rects) Object.defineProperty(window.HTMLElement.prototype, 'getClientRects', rects)
      else delete (window.HTMLElement.prototype as unknown as Record<string, unknown>).getClientRects
    }
  })

  it('he answers the decision from its own Reply and sends more before that is taken: one answer, the rest a reply to its box', async () => {
    flags.threads_keys_below = true
    await draw(CARDS[0], STATUSES.decide)
    const field = () => own(boxes().find((b) => b.dataset.kind === 'decision')!)!
    const enter = () => field().closest('[data-testid="org-thread-box-reply-field"]')!.querySelector('[data-testid="org-thread-box-follow-send"]')!
    await press(keysOf(boxes().find((b) => b.dataset.kind === 'decision')!)[0]!)
    let take = () => {}
    taken = new Promise<void>((r) => { take = r })
    try {
      await type(field(), 'After the rain.')
      await press(enter())
      await vi.waitFor(() => expect(sent).toHaveLength(1))
      await type(field(), 'And bring the rake.')
      await press(enter())
      await vi.waitFor(() => expect(sent).toHaveLength(2))
      // An answer names no box; a reply names the one it is for.
      expect(sent.map((s) => [s.text, !!s.box])).toEqual([['After the rain.', false], ['And bring the rake.', true]])
    } finally { taken = null; take(); await act(async () => {}) }
  })

  // 2026-12-25: By conversation draws the answer his words had by the key the decision has in the List, so its draft opens in the decision's field there.
  it('words begun as a reply to another box, open again in the decision\'s field, are a reply there too, never its answer', async () => {
    await draw(CARDS[0], STATUSES.decide)
    await press(keysOf(boxOf(OLD))[0]!)
    await type(own(boxOf(OLD))!, 'And for the tulips?')
    const begun = () => readDraftJson(`${boxReplyDraftKey(ID, OLD)}:for`)
    await vi.waitFor(() => expect(begun()).toEqual({ to: 'reply' }))
    const decision = () => boxes().find((b) => b.dataset.kind === 'decision')!
    const key = boxReplyDraftKey(ID, decision().dataset.entry!)
    writeDraft(key, 'And for the tulips?')
    writeDraftJson(`${key}:for`, begun())
    active = null
    flags.threads_keys_below = true
    await draw(CARDS[0], STATUSES.decide)
    await press(own(decision())!.closest('[data-testid="org-thread-box-reply-field"]')!.querySelector('[data-testid="org-thread-box-follow-send"]')!)
    await vi.waitFor(() => expect(sent.map((s) => [s.text, !!s.box])).toEqual([['And for the tulips?', true]]))
  })

  it('an empty field closes on a second press, the focus back on the key', async () => {
    await draw(CARDS[0], STATUSES.decide)
    const key = keysOf(boxOf(MINE))[0]!
    await press(key)
    expect(own(boxOf(MINE))).toBeTruthy()
    await press(key)
    expect(own(boxOf(MINE))).toBeNull()
    expect(document.activeElement).toBe(key)
  })

  it('a server that takes no box from a card of a task below gets nothing: his words stay, and the box says why', async () => {
    server.takes = ['thread-box-v1']
    writeDraft(boxReplyDraftKey(ID, MINE), 'Bark or straw?')
    await draw(CARDS[1], STATUSES.decide)
    await vi.waitFor(() => expect(own(boxOf(MINE))?.value).toBe('Bark or straw?'))
    await press(boxOf(MINE).querySelector('[data-testid="org-thread-box-follow-send"]')!)
    await vi.waitFor(() => expect(boxOf(MINE).textContent).toContain('Not sent: Walnut is updating'))
    expect(writes).toEqual([])
    expect(own(boxOf(MINE))?.value).toBe('Bark or straw?')
  })
})

describe('words he began on a card the AI merged into this one', () => {
  const FROM = 'th-0b1c2d3e4f99', THEIRS = 'tm-0b1c2d3e4f91', LATER = 'tm-0b1c2d3e4f92'
  const wall = (id: string, min: number, text: string, more: Row = {}) => asked(id, 3, min, text, { mergedFrom: FROM, ...more })
  const merged = card({ was: [FROM], messages: [acknowledged, read(), wall(THEIRS, 12, 'Is the wall wired?', { answer: { text: 'Three wires.', at: at(8), part: true }, replies: [reply(3, 8, 'Three wires.')] })] })
  const boxWith = (words: string) => boxes().find((b) => Array.from(b.querySelectorAll('textarea')).some((f) => f.value === words))

  it('are in the Reply of the message he wrote them on, go to it, and read what he had before him there', async () => {
    const key = cardDraftKey(FROM)
    writeDraft(key, 'Add a fourth wire')
    noteBegun(key, 'Add a fourth wire', { key: THEIRS, ack: { id: THEIRS, at: at(8) } })
    await draw(CARDS[0], merged)
    await vi.waitFor(() => expect(boxWith('Add a fourth wire')?.textContent).toContain('Three wires.'))
    expect(host.querySelectorAll('[data-testid="org-thread-box-reply-field"]').length).toBe(1)
    await press(boxWith('Add a fourth wire')!.querySelector('[data-testid="org-thread-box-follow-send"]')!)
    await vi.waitFor(() => expect(sent).toEqual([expect.objectContaining({ text: 'Add a fourth wire', box: { re: THEIRS, at: at(8), reply: expect.stringMatching(/^rp-/) } })]))
    await vi.waitFor(() => expect(readDraft(key)).toBe(''))
  })
  it('under a question that waits beside another one in one box: in that box, for that question', async () => {
    writeDraft(boxReplyDraftKey(FROM, THEIRS), 'Only the low branch')
    await draw(CARDS[0], card({ was: [FROM], state: 'working', messages: [acknowledged, wall(THEIRS, 12, 'Is the apple tree pruned?'), asked(LATER, 4, 11, 'Is the pear tree staked?')] }))
    await vi.waitFor(() => expect(boxWith('Only the low branch')).toBeTruthy())
    await press(boxWith('Only the low branch')!.querySelector('[data-testid="org-thread-box-follow-send"]')!)
    await vi.waitFor(() => expect(sent).toEqual([expect.objectContaining({ text: 'Only the low branch', box: { re: THEIRS } })]))
  })
  it('saved only after the card was drawn: they come into that Reply then', async () => {
    await draw(CARDS[0], merged)
    expect(boxWith('Add a fourth wire')).toBeUndefined()
    writeDraft(cardDraftKey(FROM), 'Add a fourth wire')
    await act(async () => { draftKeysChanged() })
    expect(boxWith('Add a fourth wire')?.textContent).toContain('Three wires.')
  })
  it('beside words he has in that Reply already: both, each in a field of its own', async () => {
    writeDraft(boxReplyDraftKey(ID, THEIRS), 'And paint it')
    writeDraft(boxReplyDraftKey(FROM, THEIRS), 'Add a fourth wire')
    await draw(CARDS[0], merged)
    await vi.waitFor(() => expect(boxWith('And paint it')).toBeTruthy())
    expect(boxWith('Add a fourth wire')).toBe(boxWith('And paint it'))
  })
})
