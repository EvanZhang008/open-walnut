/**
 * The focus after his Undo of a card's own press on the old cards (web/src/components/org/useAckStay.tsx
 * undo, ack-stay-focus.ts focusAfterUndo): every such Undo makes the card live at once, so its Undo key
 * goes in that frame, and the focus goes to the card's own label (the list's `home`), never the page.
 * QA 1215e: after Close's (his x) Undo the focus fell to the page at every width and engine, while his
 * Snooze's and Acknowledge's Undo kept it in the card. Every Undo kind the old cards offer on a card is
 * played here (UNDO_KINDS); a new one joins the list. Real React on a DOM, invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useContext } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays', experimentalOn: () => false }))

const { useAckStay, AckUndoContext, AckFoldContext } = await import('../../web/src/components/org/useAckStay')
const { cardGreyed } = await import('../../web/src/components/org/ack-stay')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread
type FocusOnward = import('../../web/src/components/org/ack-stay-focus').FocusOnward

const T0 = Date.parse('2026-12-15T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const ID = 'th-trellis00001'
/** A card popped up from a task below, its result for his thread: his Acknowledge, Snooze and x each grey it whole. */
const CARD = {
  id: ID, title: 'Trellis for the beans', titled: true, state: 'answered', createdAt: iso(-30), updatedAt: iso(-5),
  owner: { task_id: 'task-garden-01', title: 'Build the trellis' },
  messages: [{ id: 'tm-trellis01', at: iso(-10), text: 'Is the trellis up?', via: 'chat', answer: { text: 'It stands by the bean row.', at: iso(-5) } }],
} as unknown as Thread

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
let active: Element | null = null
let out: { state: State; greyed: import('../../web/src/components/org/ack-stay').AckStays } | null = null
let undo: ((threadId: string, ackId?: string) => void) | null = null
let fold: ((threadId: string, show: () => void) => void) | null = null
const home = vi.fn()
/** The old cards' way on (oldCardsOnward), its home a spy: the card's own label is where it would put the focus. */
const onward: FocusOnward = { keys: '[data-testid="org-thread-entry-ack"]', list: '[data-testid=org-request-old]', cards: '[data-testid="org-thread"][data-thread-id]', head: '[data-testid=org-thread-head]', seen: true, home, pressedIn: () => null }
/** The server files each press as the old cards' fake server does: his Acknowledge with its record, which its Undo names. */
const update = vi.fn(async (_id: string, patch: Record<string, unknown>, _card?: string, o?: { saved?: (t: Thread) => void }) => {
  if (patch.close === 'acked') o?.saved?.({ ...CARD, closed: { how: 'acked', at: iso(1), by: 'human' }, ackUndo: [{ at: iso(1), boxes: [] }] } as unknown as Thread)
  return true
})

function Keys() {
  undo = useContext(AckUndoContext)
  fold = useContext(AckFoldContext)
  return null
}
function Harness({ given }: { given: State }) {
  const list = useAckStay(given, 'node-garden|old-cards', { every: true, folds: true, liveUndo: true, node: 'node-garden', seen: () => false, onward })
  out = list
  return list.provide(createElement(Keys, null)) as never
}
const stateOf = (threads: Thread[]): State => ({ threads, error: null, update, split: async () => true, heard: vi.fn() }) as unknown as State

/** The card as drawn, its stay's Undo key holding the focus (his Tab and Enter, or his click in Chromium). */
function drawCard(): HTMLElement {
  const card = document.createElement('li')
  card.setAttribute('data-testid', 'org-thread')
  card.setAttribute('data-thread-id', ID)
  card.innerHTML = '<span data-testid="thread-ack-stay-label"><button data-testid="thread-ack-stay-undo">Undo</button></span>'
  host.parentElement!.appendChild(card)
  return card
}

/** Each Undo of the card's own press the old cards offer: the press that greys it whole, then its Undo. */
const UNDO_KINDS: Record<string, () => Promise<void>> = {
  'his x': async () => { await act(async () => { fold!(ID, () => {}) }) },
  'his Snooze': async () => { await act(async () => { await out!.state.update(ID, { snooze: iso(120) }) }) },
  'his Acknowledge': async () => { await act(async () => { await out!.state.update(ID, { close: 'acked' }, 'card-1') }) },
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  Object.defineProperty(dom.document, 'activeElement', { get: () => active ?? dom.document.body, configurable: true })
})
beforeEach(async () => {
  vi.useFakeTimers({ now: T0 })
  active = null
  home.mockClear()
  update.mockClear()
  const page = document.createElement('div')
  page.setAttribute('data-testid', 'org-request-old')
  document.body.appendChild(page)
  host = document.createElement('div')
  page.appendChild(host)
  root = createRoot(host)
  await act(async () => { root!.render(createElement(Harness, { given: stateOf([CARD]) })) })
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('every Undo of a card\'s own press on the old cards keeps the focus in the card', () => {
  for (const [kind, press] of Object.entries(UNDO_KINDS)) {
    it(`${kind}: its Undo hands the focus to the card's own label`, async () => {
      // His press with the focus nowhere (a click in WebKit): nothing to move on from, so no home yet.
      await press()
      expect(cardGreyed(out!.greyed, ID), 'greyed whole by his press').toBe(true)
      home.mockClear()
      const card = drawCard()
      active = card.querySelector('[data-testid="thread-ack-stay-undo"]')
      await act(async () => { undo!(ID) })
      expect(cardGreyed(out!.greyed, ID), 'live again').toBe(false)
      expect(home, 'the focus taken to the card\'s own label, never left to fall to the page').toHaveBeenCalledTimes(1)
      expect(home.mock.calls[0]![0]).toBe(card)
    })
  }
})
