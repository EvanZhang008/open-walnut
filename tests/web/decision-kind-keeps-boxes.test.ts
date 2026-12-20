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
 * Since 2026-12-19 (the user: exactly one usable reply place per card) a card waiting on his decision
 * draws its one field in the decision box, none in his box beside it (thread-card-boxes-model.ts
 * inputBoxes). Each kind's place: a held ask its ask card's answer row; a step behind and the thread's
 * own decision the decision's own field (one element for both); a Board choice its own answer row; a
 * letter its letter's answer (none drawn here, its letter not read in this DOM); no decision his box's.
 *
 * Rendered with real React on a DOM: one card drawn as each kind in turn; the card's one field stays the
 * same element, keeps the focus and his words, through every flip between kinds that share it (behind
 * and needs, the class). A flip to or from a kind with a place of its own draws that kind's place: held
 * and behind are two fields (the ask card's row, the decision's own). The kinds are read from
 * DECISION_KINDS: a new kind fails until it has a drawing here. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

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

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { DECISION_KINDS } = await import('../../web/src/components/org/thread-card-decision')
const { REPLY_IS_CARD_NEEDS } = await import('../../src/core/org/thread-reply-view')
const { applyApprovalEvent, approvalsSnapshot, resetApprovalsForTest } = await import('../../web/src/components/approvals/approvals-store')
type Kind = (typeof DECISION_KINDS)[number] | 'none'

const NOW = Date.parse('2026-12-17T12:00:00.000Z')
const at = (minAgo: number) => new Date(NOW - minAgo * 60_000).toISOString()
const ID = 'th-0b1c2d3e4f01'
const TASK = 'task-mulch-1'
const ASK_ID = 'ask-mulch-1'
const ASK = 'Mulch the roses now, or after the rain?'
const OPTIONS = [{ id: 'now', label: 'Mulch now', recommended: true }, { id: 'rain', label: 'After the rain' }]
/** His follow-up, answered and unread: a box with its own Follow up field. */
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
let active: Element | null = null
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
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
})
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
const boxField = () => host.querySelector<HTMLTextAreaElement>(`[data-testid="org-thread-entry"][data-entry="${MINE}"] [data-testid="org-thread-box-follow-input"]`)
/** The card's fields he can type in. */
const fields = () => Array.from(host.querySelectorAll<HTMLTextAreaElement>('[data-testid="org-thread"] textarea'))
/** The card's one field (2026-12-19: exactly one usable reply place per card): the decision's on a decision card, else his box's. */
const oneField = () => {
  const all = fields()
  expect(all, 'one field on the card').toHaveLength(1)
  return all[0]!
}
/** Each kind's one field, by its test id, in the decision box or in his box (null: no field drawn here). */
const PLACE: Record<Kind, { id: string; in: 'decision' | 'box' } | null> = {
  held: { id: 'org-answer-input', in: 'decision' },
  behind: { id: 'org-thread-follow-input', in: 'decision' },
  needs: { id: 'org-thread-follow-input', in: 'decision' },
  letter: null,
  choice: { id: 'org-answer-input', in: 'decision' },
  none: { id: 'org-thread-box-follow-input', in: 'box' },
}
/** The kinds whose one field is the same element: the decision's own (DecisionChoices). */
const SHARED: Kind[] = ['behind', 'needs']
const decisionBox = () => host.querySelector('[data-testid="org-thread-entry"][data-kind="decision"]')
/** His words typed into the field, as the browser hands them to React (its input event). */
async function type(field: HTMLTextAreaElement, words: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')?.set
    if (set) set.call(field, words)
    else field.value = words
    field.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('input', { bubbles: true }))
  })
}

describe('a boxed card keeps every box and its field while its decision kind changes in place', () => {
  it('every decision kind has a drawing here (a new kind fails until it has one)', () => {
    expect(Object.keys(KINDS).filter((k) => k !== 'none').sort()).toEqual([...DECISION_KINDS].sort())
  })

  it('each kind draws the card it names: its decision box, or none', async () => {
    for (const kind of Object.keys(KINDS) as Kind[]) {
      await draw(kind)
      // The card's one field: in the decision box on a decision card (his box draws none beside it), else his box's.
      expect(!!boxField(), `${kind}: his box has its field`).toBe(kind === 'none')
      expect(!!decisionBox(), `${kind}: a decision box`).toBe(kind !== 'none')
      const place = PLACE[kind]
      expect(fields().map((f) => f.getAttribute('data-testid')), `${kind}: its one field`).toEqual(place ? [place.id] : [])
      if (place) expect(!!fields()[0]!.closest(place.in === 'box' ? `[data-entry="${MINE}"]` : '[data-kind="decision"]'), `${kind}: where the one field is`).toBe(true)
      // Held: the ask card's own parts (its item, its foot); behind: the ask a step behind, no item of it.
      expect(!!host.querySelector(`[data-ask-id="${ASK_ID}"]`), `${kind}: the held ask's box`).toBe(kind === 'held' || kind === 'behind')
      expect(!!host.querySelector(`[data-item-id="${ASK_ID}"]`), `${kind}: the ask card's item`).toBe(kind === 'held')
      expect(!!host.querySelector('[data-testid="org-thread-held-foot"]'), `${kind}: the ask's own foot`).toBe(kind === 'held')
    }
  })

  it('behind to needs and back while he types, no Follow up: the decision\'s own field, his focus and his words in it', async () => {
    await draw('behind')
    const field = oneField()
    field.focus()
    await type(field, TYPED)
    for (const kind of ['needs', 'behind', 'needs', 'behind'] as const) {
      await draw(kind)
      expect(oneField(), `${kind}: the same field, never mounted anew`).toBe(field)
      expect(document.activeElement, `${kind}: the focus in it`).toBe(field)
      expect(field.value, `${kind}: his words in it`).toBe(TYPED)
    }
  })

  it('held to behind and back while he types: his words and his focus stay in the card\'s one field (2026-12-19)', async () => {
    // Two fields (the ask card's answer row, the thread's own): the decision box carries his words and focus over (decision-field-carry.ts).
    await draw('held')
    const field = oneField()
    field.focus()
    await type(field, TYPED)
    for (const kind of ['behind', 'held', 'behind', 'needs', 'held'] as const) {
      await draw(kind)
      await act(async () => { await Promise.resolve() })
      const now = oneField()
      expect(now.value, `${kind}: his words in it`).toBe(TYPED)
      expect(document.activeElement, `${kind}: the focus in it`).toBe(now)
    }
    // Typed on in the step-behind field, then back to held: the newer words, never the older ones.
    await draw('behind')
    await type(oneField(), `${TYPED} and pine bark`)
    await draw('held')
    await act(async () => { await Promise.resolve() })
    expect(oneField().value).toBe(`${TYPED} and pine bark`)
    expect(document.activeElement).toBe(oneField())
    localStorage.clear()
  })

  it('after his Follow up the focus in the decision\'s field: the task\'s state changing at any time later keeps it there', async () => {
    // His words on a slow server: the card holds the thread's ask a step behind, the focus in the
    // decision's field; minutes on, the task's state changes, and changes back.
    await draw('behind')
    const field = oneField()
    field.focus()
    for (const kind of ['needs', 'behind'] as const) {
      await draw(kind)
      expect(oneField(), kind).toBe(field)
      expect(document.activeElement, kind).toBe(field)
    }
  })

  it('a card that asks no approval is not re-drawn when the approvals store changes (his typing on the Threads page)', async () => {
    // Another task's approval comes and goes: only a card whose decision is that approval reads it.
    const approval = { id: 'appr-hose-1', status: 'pending', what: 'Run the hose timer script', createdAt: at(1), expiresAt: new Date(NOW + 3_600_000).toISOString(), requester: { taskId: 'task-hose-1', local: true } }
    for (const kind of Object.keys(KINDS) as Kind[]) {
      await draw(kind)
      const before = boxDraws.n
      await act(async () => { applyApprovalEvent(approval as never) })
      expect(approvalsSnapshot().items.has(approval.id), `${kind}: the store holds it`).toBe(true)
      await act(async () => { applyApprovalEvent({ ...approval, status: 'approved' } as never) })
      expect(boxDraws.n - before, `${kind}: the boxes not re-drawn`).toBe(0)
      await act(async () => { resetApprovalsForTest() })
    }
  })

  it('every kind sharing the decision\'s own field, entered from another, keeps it (the class)', async () => {
    const kinds = SHARED
    for (const from of kinds) {
      for (const to of kinds) {
        if (from === to) continue
        await draw(from)
        const field = oneField()
        field.focus()
        await draw(to)
        expect(oneField(), `${from} to ${to}: the same field`).toBe(field)
        expect(document.activeElement, `${from} to ${to}: the focus in it`).toBe(field)
      }
    }
  })
})
