/**
 * Every conversation of a thread card has a Reply, whatever its status, an acknowledged one too: a status
 * says where a conversation stands and never closes it to an answer (web/src/components/org/thread-box-reply.tsx).
 * Rendered with real React on a DOM, on both cards: the node's own and a card of a task below. The tables
 * read MESSAGE_STATUSES5 (src/core/org/thread-status5.ts) and BOX_KINDS: a new status or kind of box fails
 * until it has a card here, and a drawn box without the key fails on any. Then what a press opens, that no
 * box ever has two fields, and what a send names: that box, never the open decision. Invented garden data.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { NO_REPLY } from '../../src/core/org/box-ref'
import { createElement, act, useEffect, useRef, useState } from '../../web/node_modules/react/index.js'
import { acknowledged, asked, at, BELOW, card, DECIDE, ID, KINDS, LEAD, MINE, MORE, NOW, OLD, read, reply, STATUSES, type Row } from './helpers/garden-thread'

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
const { boxReplyDraftKey, cardDraftKey } = await import('../../web/src/components/org/thread-box-draft')
const { noteBegun } = await import('../../web/src/components/org/words-begun')
const { draftKeysChanged, readDraft, readDraftJson, writeDraft, writeDraftJson } = await import('../../web/src/utils/drafts')
const { _forgetServerSends } = await import('../../web/src/utils/server-sends')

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
  Object.assign(flags, { threads: true }, { threads_reply_is_card: true, threads_card_boxes: true, threads_box_input: true, threads_one_card: true, threads_conversation_status: true, threads_requests: true })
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
async function draw(which: Which, row: Row, inPlace = false) {
  if (!inPlace) {
    await clear()
    host = document.createElement('div')
    document.body.appendChild(host)
    root = createRoot(host)
  }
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
      // A decision that waits: his own answer is the last of its options, and there is no second way to give it.
      if (box.dataset.kind === 'decision') { expect(keys, at).toEqual([]); expect(box.querySelectorAll('textarea').length, at).toBe(1); continue }
      expect(keys.map((k) => k.textContent), at).toEqual(['Reply'])
      expect(keys[0]!.closest('.org-thread-box-end'), `${at}: in its foot`).toBeTruthy()
      await press(keys[0]!)
      const field = document.activeElement as HTMLTextAreaElement
      expect(field.localName, `${at}: a field has the focus`).toBe('textarea')
      expect(box.querySelectorAll('textarea').length, `${at}: never two fields`).toBeLessThanOrEqual(1)
      expect(field, `${at}: the field is in its own message`).toBe(own(box))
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
    await vi.waitFor(() => expect(own(boxOf(OLD))?.value).toBe(''))
    // The focus stays in this box's field, never the resting one, where his next words would answer the decision.
    expect(document.activeElement).toBe(own(boxOf(OLD)))
    if (which === CARDS[0]) expect(sent).toEqual([{ text: 'And for the tulips?', box: { re: OLD, reply: expect.stringMatching(/^rp-/), at: expect.any(String) }, seen: undefined }])
    else {
      expect(writes).toHaveLength(1)
      expect(writes[0]!.body).toMatchObject({ text: 'And for the tulips?', thread: ID, threadRe: OLD, threadReply: expect.stringMatching(/^rp-/), owner: BELOW.task_id })
      expect(Object.keys(writes[0]!.body).filter((k) => k === 'ask_id' || k === 'card_seen')).toEqual([])
    }
  })

  // Typing can go on right after a send: the focus must stay in the field, since a send that moves it to a key loses the next sentence.
  it.each([['while it is on its way', false], ['once it is taken', true]] as const)('the focus stays in the field a reply was sent from, unseen under the sent words, %s: what comes into it shows it again, the same field', async (_when, over) => {
    flags.threads_keys_below = true
    const rects = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'getClientRects')
    Object.defineProperty(window.HTMLElement.prototype, 'getClientRects', { configurable: true, value: () => [{}] })
    const stop = initComposerCaretKeep({ doc: document, now: () => performance.now() })
    try {
      await draw(CARDS[0], STATUSES.decide)
      const key = keysOf(boxOf(MINE))[0]!
      await press(key)
      await type(own(boxOf(MINE))!, 'And for the tulips?')
      const enter = boxOf(MINE).querySelector('[data-testid="org-thread-box-follow-send"]')!
      const field = own(boxOf(MINE))!, place = field.closest<HTMLElement>('[data-testid="org-thread-box-reply-field"]')!
      if (over) { await press(enter); await vi.waitFor(() => expect(sent).toHaveLength(1)); await act(async () => {}) } else await act(async () => { enter.dispatchEvent(new window.Event('click', { bubbles: true })) })
      expect(document.activeElement).toBe(field)
      expect([place.hasAttribute('data-stays'), place.querySelector('.org-thread-box-field')!.hasAttribute('inert'), key.getAttribute('aria-expanded')], 'its key says the field with the focus is there').toEqual([true, false, 'true'])
      // A paste (this DOM composes nothing: type-on-after-send.spec.ts): the field shows before a word is in it.
      await act(async () => { field.dispatchEvent(new window.Event('paste', { bubbles: true })) })
      expect(place.hasAttribute('data-sent')).toBe(false)
      expect([own(boxOf(MINE)), document.activeElement]).toEqual([field, field])
      await type(field, 'Or')
      await vi.waitFor(() => expect(sent).toHaveLength(1))
      await act(async () => {})
      expect(own(boxOf(MINE))?.value, 'the send taken: his next words stay').toBe('Or')
    } finally {
      stop()
      if (rects) Object.defineProperty(window.HTMLElement.prototype, 'getClientRects', rects)
      else delete (window.HTMLElement.prototype as unknown as Record<string, unknown>).getClientRects
    }
  })

  it('with no words kept in its place (threads_keys_below off) the empty field closes as he leaves it after a send', async () => {
    await draw(CARDS[0], STATUSES.decide)
    await press(keysOf(boxOf(MINE))[0]!)
    const field = own(boxOf(MINE))!
    await act(async () => { field.dispatchEvent(new window.Event('focusin', { bubbles: true })) })
    await type(field, 'Straw, then.')
    await press(boxOf(MINE).querySelector('[data-testid="org-thread-box-follow-send"]')!)
    await vi.waitFor(() => expect(readDraft(boxReplyDraftKey(ID, MINE))).toBe(''))
    await act(async () => {})
    expect(own(boxOf(MINE)), 'he may type on').toBe(field)
    active = null
    await act(async () => { field.dispatchEvent(new window.Event('focusout', { bubbles: true })) })
    expect(own(boxOf(MINE))).toBeNull()
  })

  it('left by him once it is taken, the field closes under his words; Escape puts the focus on its key', async () => {
    flags.threads_keys_below = true
    await draw(CARDS[0], STATUSES.decide)
    const key = keysOf(boxOf(MINE))[0]!
    for (const how of ['Escape', 'away'] as const) {
      await press(key)
      const field = own(boxOf(MINE))!
      await type(field, `Straw, then ${how}.`)
      await press(boxOf(MINE).querySelector('[data-testid="org-thread-box-follow-send"]')!)
      await vi.waitFor(() => expect(readDraft(boxReplyDraftKey(ID, MINE))).toBe(''))
      expect(own(boxOf(MINE)), how).toBe(field)
      if (how === 'Escape') await act(async () => { field.dispatchEvent(Object.assign(new window.Event('keydown', { bubbles: true, cancelable: true }), { key: 'Escape' })) })
      else { active = null; await act(async () => { field.dispatchEvent(new window.Event('focusout', { bubbles: true })) }) }
      expect(own(boxOf(MINE)), how).toBeNull()
      expect(Array.from(boxOf(MINE).querySelectorAll('[data-testid="org-thread-box-reply-sent"]')).at(-1)?.textContent, how).toBe(`Straw, then ${how}.`)
      if (how === 'Escape') expect(document.activeElement).toBe(key)
    }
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

// 2026-12-26: by conversation his second sentence on a decision went into the chat box under the list; on a card of a task below
// it answered a question asked since. The whole list, the real keeper of the focus, and every field with it.
describe('he types on after a send, a question on the card or one that comes', () => {
  const VIEWS = ['List', 'Time by thread', 'Time by conversation'] as const
  let undo = () => {}
  beforeEach(() => {
    Object.assign(flags, Object.fromEntries(['threads_keys_below', 'threads_time_view', 'threads_ack_stays', 'threads_leave_at_once', 'threads_choice_reads_box', 'threads_requests', 'threads_request_response', 'ask_threads', 'threads_pop_up'].map((k) => [k, true])))
    const rects = Object.getOwnPropertyDescriptor(window.HTMLElement.prototype, 'getClientRects')
    Object.defineProperty(window.HTMLElement.prototype, 'getClientRects', { configurable: true, value: () => [{}] })
    vi.stubGlobal('MutationObserver', (window as unknown as { MutationObserver: unknown }).MutationObserver)
    const stop = initComposerCaretKeep({ doc: document, now: () => performance.now() })
    undo = () => {
      stop()
      vi.unstubAllGlobals()
      if (rects) Object.defineProperty(window.HTMLElement.prototype, 'getClientRects', rects)
      else delete (window.HTMLElement.prototype as unknown as Record<string, unknown>).getClientRects
    }
  })
  afterEach(() => undo())

  const list = async (which: Which, row: Row, again = false) => {
    const { OrgThreads } = await import('../../web/src/components/org/OrgThreads')
    if (!again) {
      await clear()
      host = document.createElement('div')
      host.setAttribute('data-session-id', 'sess-garden-1')
      document.body.appendChild(host)
      root = createRoot(host)
    }
    const t = { ...row, status5: status5Of(row as never, NOW), ...(which === CARDS[1] ? { owner: BELOW } : {}) } as never
    const state = { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {}, leave: () => () => {} } as never
    const onFollowUp = async (_id: string, text: string, _images?: unknown, box?: unknown) => { sent.push({ text, box }); return true }
    const threads = createElement(OrgThreads, { name: 'Garden', state, owner: LEAD, tasks: [LEAD], onFollowUp, place: 'chat-pane' } as never)
    await act(async () => { root!.render(createElement(MemoryRouter, null, threads, createElement('textarea', { 'data-draft-key': 'chat:s', id: 'chat' }))) })
  }
  // The switch by its keys: this DOM has no radio a click picks.
  const pick = (id: string, key: 'Home' | 'End' | 'Enter') => act(async () => { host.querySelector(`[data-testid="${id}"]`)?.dispatchEvent(Object.assign(new window.Event('keydown', { bubbles: true, cancelable: true }), { key })) })
  const view = async (which: (typeof VIEWS)[number]) => {
    // Enter on Time itself: it is not the last view where the Card view is on.
    await pick('org-threads-view-time', 'Enter')
    if (which !== 'List') await pick('org-threads-time-conversation', which === 'Time by thread' ? 'Home' : 'End')
    else await pick('org-threads-view-time', 'Home')
  }
  const decision = () => host.querySelector<HTMLElement>('[data-decision-box]')!
  const sendOf = (field: Element) => field.closest('[data-testid="reply-composer"]')!.querySelector('[data-testid$="-send"]')!
  /** What went, on either card: his words, and the box they name (none: the answer). */
  const went = () => [...sent.map((s) => [s.text, (s.box as { re?: string } | undefined)?.re ?? null]), ...writes.filter((w) => 'text' in w.body).map((w) => [w.body.text, w.body.threadRe ?? null])]
  const focused = () => document.activeElement as HTMLTextAreaElement

  it.each(CARDS.flatMap((which) => VIEWS.map((v) => [which, v] as const)))('%s, %s: he answers a decision in its own field; the focus is in its Reply, unseen till he writes, and what he writes is a reply there', async (which, v) => {
    await list(which, STATUSES.decide)
    await view(v)
    await vi.waitFor(() => expect(decision()).toBeTruthy())
    const first = decision().querySelector<HTMLTextAreaElement>('textarea')!
    first.focus()
    await type(first, 'Now, please.')
    await press(sendOf(first))
    await vi.waitFor(() => expect(went()).toEqual([['Now, please.', null]]))
    await vi.waitFor(() => expect(document.activeElement).not.toBe(first))
    await act(async () => { await new Promise((r) => { requestAnimationFrame(r) }) })
    const field = focused()
    expect([field.id, decision().contains(field), !!field.closest('[data-ready]')], 'in the decision, never the chat box').toEqual(['', true, true])
    expect(decision().querySelectorAll('[data-testid="org-thread-box-reply-field"]')).toHaveLength(1)
    // Another question comes meanwhile: the same field, and his words are no answer to it.
    await list(which, card({ ...DECIDE, ask: 'Burn the old bark?', askId: 'ask-mulch-2', needsAt: at(1) }), true)
    expect(focused()).toBe(field)
    await type(field, 'And water it')
    expect([focused(), field.closest('[data-ready]')]).toEqual([field, null])
    await press(sendOf(field))
    await vi.waitFor(() => expect(went()).toEqual([['Now, please.', null], ['And water it', expect.any(String)]]))
  })

  it.each(CARDS.flatMap((which) => [true, false].map((below) => [which, below] as const)))('%s, keys below %s: he sends from the field at the end, a question comes, he types on: a reply, and the question waits; once he presses its field, his words answer it', async (which, below) => {
    Object.assign(flags, { threads_keys_below: below, threads_request_response: below })
    await draw(which, card())
    // With Requests the last one has the card's one box at its end.
    if (below) await press([...host.querySelectorAll('[data-testid="org-thread-box-reply"]')].at(-1)!)
    const end = () => Array.from(host.querySelectorAll<HTMLTextAreaElement>('textarea')).filter((f) => f.id !== 'chat').at(-1)!
    end().focus()
    await type(end(), 'Straw, then.')
    await press(sendOf(end()))
    await vi.waitFor(() => expect(went()).toEqual([['Straw, then.', expect.any(String)]]))
    await act(async () => {})
    await draw(which, card({ ...DECIDE, updatedAt: at(1), needsAt: at(1) }), true)
    await vi.waitFor(() => expect(decision()).toBeTruthy())
    expect([focused().localName, focused().id]).toEqual(['textarea', ''])
    await type(focused(), 'And water it')
    await press(sendOf(focused()))
    await vi.waitFor(() => expect(went()[1]).toEqual(['And water it', expect.any(String)]))
    await act(async () => {})
    const his = decision().querySelector<HTMLTextAreaElement>('textarea')!
    await act(async () => { his.dispatchEvent(Object.assign(new window.Event('pointerdown', { bubbles: true, cancelable: true }), { pointerType: 'mouse' })) })
    his.focus()
    await type(his, 'After the rain.')
    await press(sendOf(his))
    await vi.waitFor(() => expect(went()[2]).toEqual(['After the rain.', null]))
  })

  it.each(['in a chat', 'floating over the page'])('the card %s: he answers its decision and types on in its one Reply, in sight, and its key opens no second one', async (where) => {
    const { ThreadDecisionOnly } = await import('../../web/src/components/org/ThreadDecisionOnly')
    const { ThreadFloat } = await import('../../web/src/components/org/ThreadFloat')
    const { useAckStay } = await import('../../web/src/components/org/useAckStay')
    const { CardReplyKey } = await import('../../web/src/components/org/message-keys')
    const { useCardReply } = await import('../../web/src/components/sessions/chat-card-reply')
    const { ChatCardReplyRow } = await import('../../web/src/components/sessions/chat-card-reply-row')
    await clear(); root = createRoot(host = document.body.appendChild(document.createElement('div')))
    const files: unknown[] = [], chat = where === 'in a chat', t = { ...STATUSES.decide, status5: status5Of(STATUSES.decide as never, NOW) }
    const listed = { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {}, leave: () => () => {} } as never
    const common = { t, owner: LEAD, shared: new Set(), now: NOW, tasks: [LEAD], onFollowUp: async (_id: string, text: string, _images?: unknown, box?: unknown) => { sent.push({ text, box }); return true } }
    const Card = () => {
      const { state, provide } = useAckStay(listed, `ref:${ID}`, { rests: () => false })
      // The chat's card (chat-thread-card.tsx): the decision, its own Reply beside what he chose a moment later.
      const [{ chose }, onSays] = useState<{ chose?: string }>({}), card = useRef<HTMLElement>(null), [keyed, setKeyed] = useState(false)
      useEffect(() => { if (chose) setKeyed(true) }, [chose])
      const reply = useCardReply({ card, t: t as never, threads: [t] as never, chat: 'task-garden-1', field: ChatCardReplyRow, target: { threadId: ID }, rowAt: at(5), box: null, cardKey: 'card-1', partThread: ID, chose: chose !== undefined })
      const row = (reply.key as unknown as { props: { children: false | { props: { target: unknown } } } }).props.children
      if (row) files.push(row.props.target)
      if (!chat) return provide(createElement(ThreadItem, { ...common, state, all: [t], name: 'Garden', snoozed: false, focused: false, foldable: false } as never) as never)
      return createElement('section', { ref: card, 'data-testid': 'chat-thread-card', 'data-thread-id': ID },
        createElement(CardReplyKey.Provider, { value: keyed ? reply.key : null }, provide(createElement(ThreadDecisionOnly, { ...common, state, said: '', onSays } as never) as never) as never))
    }
    const around = chat ? createElement(Card) : createElement(ThreadFloat, { testId: 'float', anchorRef: { current: host }, width: 300, threadId: ID, title: 'Mulch', onClose: () => {} } as never, createElement(Card))
    await act(async () => { root!.render(createElement(MemoryRouter, null, around)) })
    const KEY = '[data-testid="org-thread-box-reply"], [data-testid="chat-thread-card-reply"]', FIELDS = '[data-testid="org-thread-box-reply-field"], [data-testid="chat-thread-card-reply-row"]'
    const his = document.querySelector<HTMLTextAreaElement>('[data-decision-box] textarea')!
    his.focus()
    await type(his, 'Now, please.')
    await press(sendOf(his))
    await vi.waitFor(() => expect(went()).toEqual([['Now, please.', null]]))
    await vi.waitFor(() => expect([focused().closest(FIELDS) !== null, focused().closest('[data-ready]') !== null]).toEqual([true, true]))
    await act(async () => { await new Promise((r) => { requestAnimationFrame(r) }) })
    const field = focused(), box = document.querySelector('[data-decision-box]')!
    expect([box.querySelectorAll(KEY).length, document.querySelectorAll(FIELDS).length, field.closest('[data-ready]') !== null]).toEqual([1, 1, true])
    // A press on it: that field, in its place, and no other.
    if (chat) await press(box.querySelector(KEY)!)
    if (chat) expect([document.querySelectorAll(FIELDS).length, focused(), box.querySelector(KEY)!.contains(field)]).toEqual([1, field, true])
    await type(field, 'And water it')
    expect([document.querySelectorAll(FIELDS).length, focused(), field.closest('[data-ready]')]).toEqual([1, field, null])
    if (chat) expect(files.at(-1), 'a reply, never the answer to a question asked since').toEqual({ threadId: ID, box: { re: 'description', replies: [NO_REPLY] } })
    if (!chat) await press(sendOf(field)).then(() => vi.waitFor(() => expect(went()[1]).toEqual(['And water it', expect.any(String)])))
  })
})

describe('a chat card\'s Reply out of sight after his send (chat-card-reply-row.tsx)', () => {
  it('the focus gone and straight back keeps it; words that come with no key of his (its microphone) open it', async () => {
    const { ChatCardReplyRow } = await import('../../web/src/components/sessions/chat-card-reply-row')
    const { chatCardDraftKey } = await import('../../web/src/components/org/thread-box-draft')
    await clear()
    root = createRoot(host = document.body.appendChild(document.createElement('div')))
    const told: unknown[] = []
    const row = createElement(ChatCardReplyRow, { t: STATUSES.read, chat: 'task-garden-1', target: { threadId: ID }, rowAt: at(5), cardKey: 'card-1', open: false, stays: true, opened: 1, focus: { current: { answered: 0, inIt: false } }, onClose: () => {}, onReopen: (later?: boolean) => told.push(['open', later]), onSending: () => {}, onStays: (inIt: boolean) => told.push(inIt), onSettled: () => {} } as never)
    await act(async () => { root!.render(createElement(MemoryRouter, null, row)) })
    const field = host.querySelector('textarea')!
    await act(async () => {
      active = null
      field.dispatchEvent(new window.Event('focusout', { bubbles: true }))
      active = field
      field.dispatchEvent(new window.Event('focusin', { bubbles: true }))
    })
    expect(told).toEqual([true])
    told.length = 0
    // The composer tells its words however they came: this is that road, by a change of the field.
    expect(field.getAttribute('data-draft-key')).toBe(chatCardDraftKey(ID, at(5)))
    await type(field, 'And water it')
    await vi.waitFor(() => expect(told).toContainEqual(['open', true]))
  })
})
