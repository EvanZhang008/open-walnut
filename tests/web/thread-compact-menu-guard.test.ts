/**
 * Guard: every kind of thread card that draws a combined box (experiment threads_compact) has the
 * manual Compact and Undo in its own menu, calls the server with the node whose list draws it (the server combines it where the thread lives), and
 * says a call that did not go on its own line (web/src/components/org/ThreadCardMenu.tsx,
 * useThreadCompact.ts). 2026-12-16: the card of a task below on a lead's list drew combined boxes but
 * had no menu, so Compact and Undo could not be reached there.
 *
 * The class, read from the source of the web (comments left out):
 *  - a combined box is drawn only by the card's boxes (`useThreadCompact(` is called in
 *    thread-card-boxes.tsx alone), so a card draws one only where it draws `<ThreadCardBoxes`;
 *  - every file that draws `<ThreadCardBoxes` is in BOXES_IN with the kind of card it belongs to; a
 *    new file fails until it is listed;
 *  - every kind named there has a case below that draws it as a list draws it (ThreadItem), with
 *    real React on a DOM, and walks its menu: two unread replies offer "Compact replies", which calls
 *    the server with the node whose list draws it; a combined box offers "Undo compact", which names
 *    the record drawn; a call the server fails is said on the card in plain words; the switch off, the
 *    card has no menu at all (nothing else in it here).
 *
 * Invented garden data.
 */
import fs from 'node:fs'
import path from 'node:path'
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'
import { blankComments } from '../helpers/source-literals'

const flags: Record<string, boolean> = {}
vi.mock('../../web/src/api/ws', () => ({ wsClient: new Proxy({}, { get: () => () => () => {} }) }))
vi.mock('../../web/src/cache/session-cache', () => ({ getStreamState: () => undefined, trackSession: () => {} }))
vi.mock('../../web/src/stores/session-status-store', () => ({ sessionStatusStore: { getStatus: () => null, subscribe: () => () => {} } }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => flags, useExperimental: (k: string) => !!flags[k], experimentalOn: (k: string) => !!flags[k] }))
const plain = (text: string) => `<p>${String(text ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`
vi.mock('@/utils/markdown', async (orig) => ({ ...(await orig<Record<string, unknown>>()), renderMarkdownWithRefs: plain, renderMarkdown: plain }))
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
/** The Compact calls the cards make, answered by the test: `fail` makes the next one a server failure. */
const calls: Array<{ how: 'run' | 'undo'; node: string; thread: string | undefined; at?: string }> = []
let fail = false
vi.mock('../../web/src/api/org-threads-compact', async (orig) => {
  const real = await orig<Record<string, unknown>>()
  const { ApiError } = await import('../../web/src/api/api-error')
  const answer = <T,>(v: T): Promise<T> => (fail ? Promise.reject(new ApiError(500, 'The server could not do that.', {})) : Promise.resolve(v))
  return {
    ...real,
    runThreadsCompact: (node: string, thread?: string) => { calls.push({ how: 'run', node, thread }); return answer({ compacted: [], skipped: [], asked: { agents: 1, cards: 1, unreached: [], failed: [], at: '2026-12-14T09:00:00.000Z', sent: [{ task: node, title: 'Garden lead', session: 'session-garden', cards: 1 }] } }) },
    undoThreadsCompact: (node: string, thread: string, at?: string) => { calls.push({ how: 'undo', node, thread, ...(at ? { at } : {}) }); return answer({ undone: true }) },
  }
})

const { MemoryRouter } = await import('../../web/node_modules/react-router-dom')
const { ThreadItem } = await import('../../web/src/components/org/OrgThreads')
const { AckStayContext } = await import('../../web/src/components/org/useAckStay')
const { AckStaysStoreContext } = await import('../../web/src/components/org/ack-stay-store')
const { NO_STAYS } = await import('../../web/src/components/org/ack-stay')
const { COMPACT_ASKED_WORDS, COMPACT_FAILED_WORDS, COMPACT_WORDS, UNDO_COMPACT_WORDS } = await import('../../web/src/components/org/thread-compact-model')
const { setChoiceReadsRead, setHoldingAckRead, setReadsNothingRead } = await import('../../src/core/org/thread-view')

// ── The class, from the source ──

function walk(dir: string, out: string[] = []): string[] {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name)
    if (e.isDirectory()) walk(p, out)
    else if (/\.tsx?$/.test(e.name) && !/\.test\./.test(e.name)) out.push(p.split(path.sep).join('/'))
  }
  return out.sort()
}
const FILES = walk('web/src')
const code = (f: string) => blankComments(fs.readFileSync(f, 'utf8'))

type Kind = 'ThreadCard' | 'PoppedThreadCard'
/** Every file that draws a card's boxes, and the kind of card they are drawn in (a ThreadCard draws them through CardDecisionBoxes alone, for every decision kind and none). */
const BOXES_IN: Record<string, Kind> = {
  'web/src/components/org/thread-card-decision.tsx': 'ThreadCard',
  'web/src/components/org/PoppedThreadCard.tsx': 'PoppedThreadCard',
  // One box of the node's own card, by itself (the Time view by conversation): the same row and menu, its id given by the item (ThreadCardId).
  'web/src/components/org/ThreadTimeList.tsx': 'ThreadCard',
}

// ── Drawing a card as a list draws it ──

const NOW = Date.parse('2026-12-14T12:00:00.000Z')
const at = (hhmm: string) => `2026-12-14T${hhmm}:00.000Z`
const TH = 'th-00000000e1a1'
const Q = ['tm-0000000e1a01', 'tm-0000000e1a02', 'tm-0000000e1a03']
const ASKED = ['Why does the heater trip at night?', 'Is it the thermostat?', 'Is it fixed now?']
const SAID = ['It trips at about 3 am.', 'The breaker trips when the heater and the pump start together.', 'Fixed: the pump now starts 10 minutes after the heater.']
const RECORD_AT = at('08:00')
const msg = (i: number) => ({ id: Q[i]!, at: at(`0${3 + i}:00`), text: ASKED[i]!, via: 'chat', readsNothing: true, answer: { text: SAID[i]!, at: at(`0${3 + i}:05`), part: true } })
/** The heater thread: `n` unread replies; `record`: the three combined. */
const heater = (n: number, record: boolean) => ({
  id: TH, title: 'Greenhouse heater trips at night', titled: true, state: 'answered', createdAt: at('03:00'), updatedAt: at('07:45'),
  messages: Array.from({ length: n }, (_, i) => msg(i)),
  ...(record ? { compact: { text: 'Fixed. The breaker tripped when the heater and the pump started together.', parts: [0, 1, 2].map((i) => ({ id: Q[i]!, at: at(`0${3 + i}:05`) })), at: RECORD_AT, by: 'human' } } : {}),
})
const LEAD = { id: 'task-garden-lead', title: 'Garden lead' }
const BELOW = { task_id: 'task-garden-wiring', title: 'Check the heater wiring' }

/** Each kind of card: how its thread is made, and the node its Compact calls name (the server finds where the thread lives). */
const CASES: Record<Kind, { thread: (n: number, record: boolean) => Record<string, unknown>; node: string }> = {
  ThreadCard: { thread: heater, node: LEAD.id },
  // A thread kept by a task below: called with the node whose list he reads, which combines it where it lives.
  PoppedThreadCard: { thread: (n, record) => ({ ...heater(n, record), owner: BELOW, can_answer_now: true }), node: LEAD.id },
}

const ON = { threads_reply_is_card: true, threads_card_boxes: true, threads_compact: true, threads: true }

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Element = (dom as unknown as { Element: unknown }).Element
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.ResizeObserver = class { observe() {} unobserve() {} disconnect() {} }
  ;(g.Element as { prototype: Record<string, unknown> }).prototype.getBoundingClientRect = () => ({ top: 100, bottom: 400, left: 0, right: 600, width: 600, height: 300, x: 0, y: 100 })
  Object.defineProperty(dom.window, 'innerHeight', { value: 900, configurable: true })
  Object.defineProperty(dom.window, 'innerWidth', { value: 1440, configurable: true })
  g.IntersectionObserver = class { observe() {} disconnect() {} }
  g.getComputedStyle = () => new Proxy({}, { get: (_o, k) => (k === 'getPropertyValue' ? () => '' : '') })
  // The menu is placed and its focus moved on the next frame: a frame here is the next turn.
  g.requestAnimationFrame = (fn: (t: number) => void) => setTimeout(() => fn(0), 0) as unknown as number
  g.cancelAnimationFrame = (id: number) => clearTimeout(id)
  g.fetch = async () => new Response('{}', { status: 200, headers: { 'content-type': 'application/json' } })
  setReadsNothingRead(() => true); setChoiceReadsRead(() => true); setHoldingAckRead(() => '2026-12-01T00:00:00.000Z')
})
afterAll(() => { setReadsNothingRead(() => false); setChoiceReadsRead(() => false); setHoldingAckRead(() => undefined) })
beforeEach(() => {
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
  calls.length = 0
  fail = false
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  for (const k of Object.keys(flags)) delete flags[k]
})

const stateOf = (t: unknown) => ({ threads: [t], error: null, update: async () => true, split: async () => true, heard: () => {} }) as never
async function draw(t: Record<string, unknown>, on: Record<string, boolean>) {
  Object.assign(flags, on)
  const card = createElement(ThreadItem, { t: t as never, all: [t as never], shared: new Set(), tasks: [], state: stateOf(t), onFollowUp: null, name: LEAD.title, now: NOW, snoozed: false, owner: LEAD as never, foldable: false })
  const tree = createElement(AckStaysStoreContext.Provider, { value: { get: () => NO_STAYS as never, subscribe: () => () => {} } }, createElement(AckStayContext.Provider, { value: NO_STAYS as never }, card))
  await act(async () => { root!.render(createElement(MemoryRouter, null, tree)) })
}
const words = (el: Element | null) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim()
const click = async (el: Element) => { await act(async () => { el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event('click', { bubbles: true })) }) }
const menuButton = () => host.querySelector('[data-testid="org-thread-menu-btn"]')
/** The card's menu opened from its button: its rows by their words. */
async function openMenu(): Promise<Element[]> {
  await click(menuButton()!)
  const menu = document.querySelector('[data-testid="org-thread-menu"]')
  expect(menu, 'the menu opens from its button').not.toBeNull()
  return Array.from(menu!.querySelectorAll('[role="menuitem"]'))
}
const rowOf = (rows: Element[], label: string) => rows.find((r) => words(r).startsWith(label))
const settle = async () => { await act(async () => { await new Promise((r) => setTimeout(r, 0)) }) }

describe('every kind of card that draws a combined box has Compact and Undo in its menu', () => {
  it('a combined box is drawn only by the card\'s boxes', () => {
    const callers = FILES.filter((f) => f !== 'web/src/components/org/useThreadCompact.ts' && /\buseThreadCompact\(/.test(code(f)))
    expect(callers).toEqual(['web/src/components/org/thread-card-boxes.tsx'])
  })

  it('every file that draws a card\'s boxes is listed with its kind of card, and every kind has a case', () => {
    const drawers = FILES.filter((f) => f !== 'web/src/components/org/thread-card-boxes.tsx' && /<ThreadCardBoxes\b/.test(code(f)))
    expect(drawers, 'a new file drawing <ThreadCardBoxes: list it in BOXES_IN with its kind, and give a new kind a case in CASES').toEqual(Object.keys(BOXES_IN).sort())
    expect([...new Set(Object.values(BOXES_IN))].sort()).toEqual(Object.keys(CASES).sort())
  })

  it('each kind of card is drawn only where it is known, so every one is reached through ThreadItem (which gives it the id its menu needs)', () => {
    const PARENTS: Record<string, string[]> = {
      ThreadCard: ['web/src/components/org/OrgThreads.tsx'],
      PoppedThreadCard: ['web/src/components/org/OrgThreads.tsx'],
      // ThreadDecisionOnly draws the decision's box alone (no open or earlier box): it has no combined box to compact.
      CardDecisionBoxes: ['web/src/components/org/OrgThreads.tsx', 'web/src/components/org/ThreadDecisionOnly.tsx'],
    }
    for (const [name, parents] of Object.entries(PARENTS)) {
      const at = FILES.filter((f) => new RegExp(`<${name}\\b`).test(code(f)))
      expect(at, `<${name} drawn outside its known parent: draw it through ThreadItem, or list the new surface here with a case`).toEqual(parents)
    }
  })

  for (const [kind, c] of Object.entries(CASES) as Array<[Kind, (typeof CASES)[Kind]]>) {
    describe(kind, () => {
      it('two unread replies: "Compact replies" asks the agent through the node whose list draws it, and says so', async () => {
        await draw(c.thread(2, false), ON)
        if (kind === 'PoppedThreadCard') expect(host.querySelector('.org-thread.is-popped')).not.toBeNull()
        const rows = await openMenu()
        expect(rowOf(rows, UNDO_COMPACT_WORDS)).toBeUndefined()
        const row = rowOf(rows, COMPACT_WORDS)
        expect(row, 'the menu offers Compact replies').toBeDefined()
        await click(row!)
        await settle()
        expect(calls).toEqual([{ how: 'run', node: c.node, thread: TH }])
        // The page says whom it asked, quietly: the two replies stay until that agent writes.
        const line = host.querySelector('[data-testid="org-thread-write-failed"]')
        expect([words(line), line!.getAttribute('role'), line!.hasAttribute('data-said')]).toEqual([COMPACT_ASKED_WORDS, 'status', true])
        expect(host.querySelectorAll('[data-testid="org-thread-entry"]').length).toBeGreaterThanOrEqual(2)
      })

      it('a combined box: "Undo compact" names the record drawn', async () => {
        await draw(c.thread(3, true), ON)
        expect(host.querySelector('[data-testid="org-thread-entry"][data-combined="3"]')).not.toBeNull()
        const rows = await openMenu()
        expect(rowOf(rows, COMPACT_WORDS)).toBeUndefined()
        await click(rowOf(rows, UNDO_COMPACT_WORDS)!)
        await settle()
        expect(calls).toEqual([{ how: 'undo', node: c.node, thread: TH, at: RECORD_AT }])
      })

      it('a call the server fails is said on the card in plain words', async () => {
        await draw(c.thread(2, false), ON)
        fail = true
        await click(rowOf(await openMenu(), COMPACT_WORDS)!)
        await settle()
        const line = host.querySelector('[data-testid="org-thread-write-failed"]')
        expect(words(line)).toBe(COMPACT_FAILED_WORDS)
        expect(line!.getAttribute('role')).toBe('alert')
      })

      if (kind === 'PoppedThreadCard') it('a card that draws its replies otherwise than the server\'s rule (a completed task\'s decision: no decision box here) offers no Compact the server would refuse', async () => {
        // Waiting on his decision, from a completed task: listed for its unread reply alone, so this card draws no decision box;
        // the server's rule on the task's record keeps the newest reply as the decision's, and would take one reply.
        await draw({ ...c.thread(2, false), state: 'needs', above: ['reply_unread'] }, ON)
        expect(host.querySelectorAll('[data-testid="org-thread-entry-ack"]').length, 'the card draws both replies with their own key').toBe(2)
        expect(menuButton(), 'no Compact offered, so no menu').toBeNull()
      })

      it('the switch off: no menu, and nothing is called', async () => {
        await draw(c.thread(2, false), { ...ON, threads_compact: false })
        expect(menuButton()).toBeNull()
        expect(calls).toEqual([])
      })
    })
  }
})
