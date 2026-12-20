/**
 * A boxed card keeps every box and its field while its decision kind changes in place (2026-12-17,
 * thread-decision-card.spec.ts Y on a busy host). The kind follows the task's state and the thread's
 * (OrgThreads.tsx decisionKind): his task's ask in (held), a step behind (behind), the thread's own
 * decision (needs), a letter, a Board choice, or none. The held card drew its boxes inside AskCard and
 * the others beside it, so each change of the task's state mounted every box field anew: the field he
 * typed in, or the one his Follow up put the focus in, lost the focus (a 3 s follow gave it back only
 * while it ran). Now every kind draws the boxes through the one door (thread-card-decision.tsx draw()),
 * in one tree.
 *
 * Since 2026-12-19 (the user: exactly one usable reply place per card) and 2026-12-20 (the task owner,
 * after review r1: the one field is the CARD's) every kind draws the card's ONE field at its end, after
 * its boxes, in the same place (thread-card-field.tsx, drawn by thread-card-decision.tsx draw()); no box
 * and no decision draws one of its own, the open decision takes its words from it (card-field-slot.ts).
 *
 * Rendered with real React on a DOM: one card drawn as each kind in turn; the card's one field stays the
 * same element, keeps the focus and his words, through every flip between kinds (the class: every pair).
 * His typing reaches React as a browser hands it (its value setter and an input event, review r1 A4), and
 * the drafts store holds it under the card's one key, also when the kind flips inside the composer's
 * 300 ms save (A3). The kinds are read from DECISION_KINDS: a new kind fails until it has a drawing here.
 * Invented garden data.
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
// Each draw of a card's boxes, counted: a box re-drawn is every box field and its words re-drawn.
const boxDraws = { n: 0 }
vi.mock('../../web/src/components/org/thread-card-boxes', async (orig) => {
  const m = await orig<{ ThreadCardBoxes: (p: unknown) => unknown }>()
  return { ...m, ThreadCardBoxes: (p: unknown) => { boxDraws.n++; return m.ThreadCardBoxes(p) } }
})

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
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  // The focus as a browser keeps it: on the element focused while it is on the page, else on the body
  // (an element taken off the page takes the focus with it).
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => (active?.isConnected ? active : dom.document.body) })
  dom.window.HTMLElement.prototype.focus = function focus(this: Element) { active = this }
  ;(dom.document as unknown as Record<string, unknown>).oninput = null
}
const { createRoot } = await import('../../web/node_modules/react-dom/client.js')
const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { DECISION_KINDS } = await import('../../web/src/components/org/thread-card-decision')
const { REPLY_IS_CARD_NEEDS } = await import('../../src/core/org/thread-reply-view')
const { applyApprovalEvent, approvalsSnapshot, resetApprovalsForTest } = await import('../../web/src/components/approvals/approvals-store')
const { cardDraftKey, decisionDraftKey } = await import('../../web/src/components/org/thread-box-draft')
const { readDraft } = await import('../../web/src/utils/drafts')
type Kind = (typeof DECISION_KINDS)[number] | 'none'

const NOW = Date.parse('2026-12-17T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ID = 'th-0b1c2d3e4f01'
const TASK = 'task-mulch-1'
const ASK_ID = 'ask-mulch-1'
const ASK = 'Mulch the roses now, or after the rain?'
const OPTIONS = [{ id: 'now', label: 'Mulch now', recommended: true }, { id: 'rain', label: 'After the rain' }]
/** His follow-up, answered and unread: a box his words from the card's one field follow up when no decision is open. */
const MINE = 'tm-0b1c2d3e4f01'
const TYPED = 'And the bark chips'

const base = {
  id: ID, title: 'Mulch for the roses', titled: true, createdAt: at(60), updatedAt: at(5), reply: 'The bark is delivered.', replyIs: 'reply', replyAt: at(40),
  messages: [{ id: MINE, at: at(20), text: 'How thick a layer?', via: 'follow-up', readsNothing: true, answer: { text: 'Five centimetres, clear of the stems.', at: at(15), part: true } }],
}
const heldAsk = { id: ASK_ID, ask: ASK, was: 'working' }
/** The thread and its task as each kind draws the card (OrgThreads.tsx decisionKind). */
const KINDS: Record<Kind, { thread: Record<string, unknown>; asks: boolean }> = {
  held: { thread: { state: 'needs', needsAt: at(10), heldAsk }, asks: true },
  // The thread still holds the ask; the task's own read has not got it (yet, or no more).
  behind: { thread: { state: 'needs', needsAt: at(10), heldAsk }, asks: false },
  needs: { thread: { state: 'needs', needsAt: at(10), ask: ASK, options: OPTIONS }, asks: false },
  letter: { thread: { state: 'needs', needsAt: at(10), letter: { id: 'letter-mulch-1', task: TASK, options: [{ id: 'now', label: 'Mulch now' }, { id: 'rain', label: 'After the rain' }] } }, asks: false },
  choice: { thread: { state: 'needs', needsAt: at(10), choice: { board: 'board-mulch', id: 'choice-mulch-1', options: [{ value: 'now', label: 'Mulch now' }, { value: 'rain', label: 'After the rain' }] } }, asks: false },
  none: { thread: { state: 'answered' }, asks: false },
}

function owner(asks: boolean) {
  return {
    id: TASK, title: 'Roses', phase: 'AGENT_COMPLETE', session_id: 'sess-mulch-1', threads_on: true,
    user_status: { state: asks ? 'needs' : 'working', actions: asks ? [{ kind: 'ask', id: ASK_ID, summary: ASK, at: at(10), options: OPTIONS }] : [] },
  } as never
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeEach(() => {
  active = null
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  Object.assign(flags, Object.fromEntries(REPLY_IS_CARD_NEEDS.map((k) => [k, true])), { threads_reply_is_card: true, threads_card_boxes: true, threads_box_input: true, threads_one_card: true, ask_threads: true })
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  resetApprovalsForTest()
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
})

function stateOf(t: unknown) {
  return { threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} } as never
}
async function draw(kind: Kind) {
  const k = KINDS[kind]
  const t = { ...base, ...k.thread } as never
  const task = owner(k.asks)
  const card = createElement(ThreadItem, { t, all: [t], shared: new Set(), tasks: [task], state: stateOf(t), onFollowUp: async () => true, name: 'Garden', now: NOW, snoozed: false, owner: task, foldable: false })
  await act(async () => { root!.render(createElement(MemoryRouter, null, card)) })
}
/** A field in his box (none is drawn: the card's one field is at its end). */
const boxField = () => host.querySelector<HTMLTextAreaElement>(`[data-testid="org-thread-entry"][data-entry="${MINE}"] textarea`)
/** The card's fields he can type in. */
const fields = () => Array.from(host.querySelectorAll<HTMLTextAreaElement>('[data-testid="org-thread"] textarea'))
/** The card's one field (exactly one usable reply place per card): the card's own, at its end. */
const oneField = () => {
  const all = fields()
  expect(all, 'one field on the card').toHaveLength(1)
  expect(all[0]!.closest('.org-thread-follow.is-card-field'), 'the card\'s one field').toBeTruthy()
  return all[0]!
}
/** Where a send from it files now (thread-card-field.tsx `data-files-under`). */
const filesUnder = () => host.querySelector('.org-thread-follow.is-card-field')?.getAttribute('data-files-under')
/** Each kind's send: the open decision's (a letter is not read in this DOM, so it opens none here), else his box's. */
const FILES: Record<Kind, string> = { held: 'decision', behind: 'decision', needs: 'decision', letter: MINE, choice: 'decision', none: MINE }
const decisionBox = () => host.querySelector('[data-testid="org-thread-entry"][data-kind="decision"]')
/** His words typed into the field, as the browser hands them to React: the element's own value setter (never React's tracker on it), then its input event. */
async function type(field: HTMLTextAreaElement, words: string) {
  let proto: object | null = Object.getPrototypeOf(field)
  let set: ((this: HTMLTextAreaElement, v: string) => void) | undefined
  while (proto && !set) { set = Object.getOwnPropertyDescriptor(proto, 'value')?.set; proto = Object.getPrototypeOf(proto) }
  await act(async () => {
    set!.call(field, words)
    field.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
  })
}
/** The composer's debounced save (ChatInput saveDraft, 300 ms) has run. */
const saved = () => act(async () => { await new Promise((r) => setTimeout(r, 350)) })
const KIND_LIST = Object.keys(KINDS) as Kind[]

describe('a boxed card keeps every box and its field while its decision kind changes in place', () => {
  it('every decision kind has a drawing here (a new kind fails until it has one)', () => {
    expect(Object.keys(KINDS).filter((k) => k !== 'none').sort()).toEqual([...DECISION_KINDS].sort())
  })

  it('each kind draws the card it names: its decision box, or none, and the card\'s one field after its boxes', async () => {
    for (const kind of KIND_LIST) {
      await draw(kind)
      expect(boxField(), `${kind}: no field in his box`).toBeNull()
      expect(!!decisionBox(), `${kind}: a decision box`).toBe(kind !== 'none')
      const field = oneField()
      expect(field.closest('[data-testid="org-thread-entry"]'), `${kind}: in no box`).toBeNull()
      expect(host.querySelector('[data-testid="org-thread-boxes"]')!.compareDocumentPosition(field) & 4, `${kind}: after the boxes`).toBe(4)
      expect(filesUnder(), `${kind}: where its send files`).toBe(FILES[kind])
      // Held: the ask card's own parts (its item, its foot); behind: the ask a step behind, no item of it.
      expect(!!host.querySelector(`[data-ask-id="${ASK_ID}"]`), `${kind}: the held ask's box`).toBe(kind === 'held' || kind === 'behind')
      expect(!!host.querySelector(`[data-item-id="${ASK_ID}"]`), `${kind}: the ask card's item`).toBe(kind === 'held')
      expect(!!host.querySelector('[data-testid="org-thread-held-foot"]'), `${kind}: the ask's own foot`).toBe(kind === 'held')
    }
  })

  it('held to a step behind to needs and back while he types, inside the composer\'s save: the same field, his focus, his words, one draft key (review r1 A3)', async () => {
    await draw('held')
    const field = oneField()
    const key = field.getAttribute('data-draft-key')
    expect(key).toBe(cardDraftKey(ID))
    field.focus()
    let words = TYPED
    await type(field, words)
    // Each flip comes inside 300 ms of his last key: the composer's save is still owed.
    for (const kind of ['behind', 'needs', 'held', 'behind', 'held'] as const) {
      await draw(kind)
      expect(oneField(), `${kind}: the same field, never mounted anew`).toBe(field)
      expect(document.activeElement, `${kind}: the focus in it`).toBe(field)
      expect(field.value, `${kind}: his words in it`).toBe(words)
      expect(field.getAttribute('data-draft-key'), `${kind}: one draft key`).toBe(key)
      words = `${words} ${kind}`
      await type(field, words)
    }
    await saved()
    expect(readDraft(cardDraftKey(ID)), 'his words in the card\'s key, through React').toBe(words)
    // Never under a kind's own key (the decision's, the ask's): one place for his words.
    expect(readDraft(decisionDraftKey(ID))).toBe('')
    const others = Array.from({ length: localStorage.length }, (_, i) => localStorage.key(i)!).filter((k) => k !== cardDraftKey(ID) && (localStorage.getItem(k) ?? '').includes(TYPED))
    expect(others, 'no other key holds his words').toEqual([])
    localStorage.clear()
  })

  it('after his Follow up the focus in the card\'s field: the task\'s state changing at any time later keeps it there', async () => {
    // His words on a slow server: the card holds the thread's ask a step behind, the focus in the
    // card's field; minutes on, the task's state changes, and changes back.
    await draw('behind')
    const field = oneField()
    field.focus()
    for (const kind of ['needs', 'behind', 'held', 'behind'] as const) {
      await draw(kind)
      expect(oneField(), kind).toBe(field)
      expect(document.activeElement, kind).toBe(field)
    }
  })

  it('a card that asks no approval is not re-drawn when the approvals store changes (his typing on the Threads page)', async () => {
    // Another task's approval comes and goes: only a card whose decision is that approval reads it.
    const approval = { id: 'appr-hose-1', status: 'pending', what: 'Run the hose timer script', createdAt: at(1), expiresAt: new Date(NOW + 3_600_000).toISOString(), requester: { taskId: 'task-hose-1', local: true } }
    for (const kind of KIND_LIST) {
      await draw(kind)
      const before = boxDraws.n
      await act(async () => { applyApprovalEvent(approval as never) })
      expect(approvalsSnapshot().items.has(approval.id), `${kind}: the store holds it`).toBe(true)
      await act(async () => { applyApprovalEvent({ ...approval, status: 'approved' } as never) })
      expect(boxDraws.n - before, `${kind}: the boxes not re-drawn`).toBe(0)
      await act(async () => { resetApprovalsForTest() })
    }
  })

  it('every kind, entered from every other, keeps the card\'s one field, his focus and his words (the class)', async () => {
    for (const from of KIND_LIST) {
      for (const to of KIND_LIST) {
        if (from === to) continue
        await draw(from)
        const field = oneField()
        field.focus()
        await type(field, `${TYPED} ${from}`)
        await draw(to)
        expect(oneField(), `${from} to ${to}: the same field`).toBe(field)
        expect(document.activeElement, `${from} to ${to}: the focus in it`).toBe(field)
        expect(field.value, `${from} to ${to}: his words in it`).toBe(`${TYPED} ${from}`)
        await act(async () => { root!.render(null) })
        localStorage.clear()
      }
    }
  })
})
