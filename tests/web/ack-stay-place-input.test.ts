/**
 * A card he replied on keeps its place when the answer ends its grey, till his next input elsewhere in a
 * Threads list (experiment threads_ack_stays with threads_fold_by_state; web/src/components/org/useAckStay.tsx
 * letPlacesGo, ack-stay-draw.ts releaseAtTimer, turn-groups.ts useTurnGroups `placed`). Before
 * (2026-12-12): the answer took the card from Needs you to the For your information group at the list's
 * end, 7,870 px under him, for a row the lead's list no longer held, as it was read on its own and
 * appended (stay-row-read.ts). News takes the grey off and is drawn where the card stands; his next
 * input outside the card lets it go where its state puts it, an input inside it never; the timer no
 * longer moves it. A card with no news is unchanged: greyed in place, it leaves at the timer.
 * Real React on a DOM; frames run by hand. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const page = vi.hoisted(() => ({ read: new Map<string, unknown>(), changed: null as ((data: unknown) => void) | null }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays', experimentalOn: () => false }))
vi.mock('../../web/src/hooks/useSessionStatus', () => ({ useSessionStatusOf: (_sid: unknown, select: (s: unknown) => unknown) => select(null) }))
vi.mock('../../web/src/hooks/useWebSocket', () => ({ useEvent: (name: string, cb: (data: unknown) => void) => { if (name === 'org-threads:changed') page.changed = cb } }))
vi.mock('../../web/src/api/org-threads', () => ({ fetchOrgThread: async (_node: string, id: string) => page.read.get(id) ?? null }))

const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { useTurnGroups, keepTurnGroups, drawnAt } = await import('../../web/src/components/org/turn-groups')
const { ACK_STAY_MS, placeOnly, cardGreyed } = await import('../../web/src/components/org/ack-stay')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread

const T0 = Date.parse('2026-12-11T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'node-garden'
/** A decision of a task below waiting on him: which mulch for the roses. */
const ASKS = {
  id: 'th-mulch0000001', title: 'mulch for the roses', state: 'needs', createdAt: iso(-60), updatedAt: iso(-10), needsAt: iso(-10), replyAt: iso(-10), reply: 'Bark or compost?', ask: 'Which mulch?',
  options: [{ id: 'o-bark', label: 'Pine bark' }, { id: 'o-compost', label: 'Leaf compost' }], owner: { id: 'task-mulch-0001', title: 'Mulch the beds' },
  messages: [],
} as unknown as Thread
/** The same once his reply is filed and the task answered it: news for him, For your information. */
const ANSWERED = {
  ...ASKS, state: 'answered', updatedAt: iso(3), options: undefined,
  messages: [{ id: 'tm-mulch000011', at: iso(1), text: 'Pine bark, a hand from the stems.', via: 'follow-up', answer: { text: 'Done: the bark is down.', at: iso(3) } }],
} as unknown as Thread
/** Another decision below it in Needs you, and a result in For your information. */
const CHIVES = { ...ASKS, id: 'th-chive0000001', title: 'chives by the door', updatedAt: iso(-12), needsAt: iso(-12), owner: undefined } as unknown as Thread
const PEAS = { id: 'th-peas00000001', title: 'pea netting', state: 'answered', createdAt: iso(-30), updatedAt: iso(-6), messages: [] } as unknown as Thread

const frames: Array<() => void> = []
const flush = () => { for (const f of frames.splice(0)) f() }
const run = async (f: () => void) => { await act(async () => { f() }) }

/** The list as OrgThreads draws it: the stays, then the groups by state (Needs you, For your information) kept by useTurnGroups. */
let shown: Record<string, string[]> = {}
let out: { state: State; greyed: import('../../web/src/components/org/ack-stay').AckStays } | null = null
const update = vi.fn(async () => true)
const stateOf = (threads: Thread[]): State => ({ threads, error: null, update, split: async () => true, heard: vi.fn() }) as unknown as State
function List({ given }: { given: State }) {
  const list = useAckStay(given, NODE, { every: true, placeTillInput: true })
  out = list
  const rows = list.state.threads ?? []
  const groups = { needs: rows.filter((t) => t.state === 'needs'), read: rows.filter((t) => t.state === 'answered'), working: [], waiting: [], known: [], finished: [], done: [], archived: [] }
  // The cards that hold only their place (as OrgThreads reads them from the list's stays).
  const placed = new Set([...list.greyed.stays].filter(([, s]) => placeOnly(s)).map(([id]) => id))
  const kept = useTurnGroups(groups as never, rows, placed) as unknown as Record<string, Thread[]>
  shown = Object.fromEntries(Object.entries(kept).filter(([, l]) => l.length).map(([k, l]) => [k, l.map((t) => t.id)]))
  return list.provide(h('div', null)) as never
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
async function draw(threads: Thread[]): Promise<Record<string, string[]>> {
  await act(async () => { root!.render(h(List, { given: stateOf(threads) })) })
  return shown
}
/** His reply on the decision of ASKS: the card greys whole where it stands, the write taken. */
async function replyOn(id: string) {
  await act(async () => { out!.state.hold!(id, 'reply', 'Pine bark, a hand from the stems.')?.(true) })
}

/** A Threads list with a card element per id, each with a button: his presses land there. */
function cardsOf(...ids: string[]): Record<string, HTMLElement> {
  const l = document.createElement('div'); l.setAttribute('data-testid', 'org-threads')
  const keys: Record<string, HTMLElement> = {}
  for (const id of ids) { const li = document.createElement('li'); li.setAttribute('data-testid', 'org-thread'); li.setAttribute('data-thread-id', id); const b = document.createElement('button'); li.appendChild(b); l.appendChild(li); keys[id] = b }
  document.body.appendChild(l)
  return keys
}
const fire = (el: Element, type: string) => run(() => { const W = el.ownerDocument.defaultView as unknown as { Event: typeof Event }; el.dispatchEvent(new W.Event(type, { bubbles: true })) })
/** His press: its start, its end, then the frame after it. */
const pressOn = async (el: Element) => { await fire(el, 'pointerdown'); await fire(el, 'pointerup'); await run(flush) }

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.requestAnimationFrame = (f: () => void) => frames.push(f)
  g.cancelAnimationFrame = (n: number) => { if (n > 0) frames[n - 1] = () => {} }
})
beforeEach(() => {
  vi.useFakeTimers({ now: T0 + 5 * 60_000, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  frames.length = 0
  page.read.clear()
  page.changed = null
  update.mockClear()
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  vi.useRealTimers()
})

/** His reply on ASKS at the top of Needs you, then the answer to it on the list: the grey ends. */
async function answeredInList(): Promise<Record<string, string[]>> {
  expect(await draw([ASKS, CHIVES, PEAS])).toEqual({ needs: [ASKS.id, CHIVES.id], read: [PEAS.id] })
  await replyOn(ASKS.id)
  expect(cardGreyed(out!.greyed, ASKS.id), 'greyed whole at his reply').toBe(true)
  expect(await draw([ASKS, CHIVES, PEAS])).toEqual({ needs: [ASKS.id, CHIVES.id], read: [PEAS.id] })
  const after = await draw([ANSWERED, CHIVES, PEAS])
  expect(cardGreyed(out!.greyed, ASKS.id), 'the answer ends the grey').toBe(false)
  expect(out!.state.threads!.find((t) => t.id === ASKS.id), 'drawn live: the answer on it').toBe(ANSWERED)
  return after
}

describe('the answer to his reply ends the grey, never the place', () => {
  it('under the grouped list: the card stays first in Needs you, the answer on it', async () => {
    expect(await answeredInList()).toEqual({ needs: [ASKS.id, CHIVES.id], read: [PEAS.id] })
    // Read again, the same: nothing moves by itself.
    expect(await draw([ANSWERED, CHIVES, PEAS])).toEqual({ needs: [ASKS.id, CHIVES.id], read: [PEAS.id] })
  })

  it('for a row the list no longer holds (read on its own): it stays where the card was, not at the list\'s end', async () => {
    // Last in Needs you, where a row read on its own is drawn while greyed (appended: stay-row-read.ts withHeldRows).
    expect(await draw([CHIVES, ASKS, PEAS])).toEqual({ needs: [CHIVES.id, ASKS.id], read: [PEAS.id] })
    await replyOn(ASKS.id)
    // His reply reached the task: the lead's list holds the thread no more; its own read has it as at his reply.
    page.read.set(ASKS.id, ASKS)
    expect(await draw([CHIVES, PEAS])).toEqual({ needs: [CHIVES.id, ASKS.id], read: [PEAS.id] })
    // The answer comes on its own read, at the node's next change.
    page.read.set(ASKS.id, ANSWERED)
    await act(async () => { page.changed?.({ taskId: NODE }) })
    expect(await draw([CHIVES, PEAS])).toEqual({ needs: [CHIVES.id, ASKS.id], read: [PEAS.id] })
    expect(cardGreyed(out!.greyed, ASKS.id), 'the answer ended the grey').toBe(false)
    expect(out!.state.threads!.find((t) => t.id === ASKS.id), 'the answer on it').toEqual(ANSWERED)
  })

  it('the list\'s timer does not move it: only his input does', async () => {
    await answeredInList()
    await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS + 1_000) })
    expect(await draw([ANSWERED, CHIVES, PEAS])).toEqual({ needs: [ASKS.id, CHIVES.id], read: [PEAS.id] })
  })
})

describe('his next input elsewhere in a Threads list lets it go', () => {
  it('a press inside the card keeps it; a press in another card lets it go the frame after its end, never at its start', async () => {
    await answeredInList()
    const keys = cardsOf(ASKS.id, CHIVES.id)
    await pressOn(keys[ASKS.id]!)
    expect(await draw([ANSWERED, CHIVES, PEAS]), 'his press inside it').toEqual({ needs: [ASKS.id, CHIVES.id], read: [PEAS.id] })
    await fire(keys[CHIVES.id]!, 'pointerdown')
    await fire(keys[CHIVES.id]!, 'pointerup')
    expect(await draw([ANSWERED, CHIVES, PEAS]), 'never under his press').toEqual({ needs: [ASKS.id, CHIVES.id], read: [PEAS.id] })
    await run(flush)
    expect(await draw([ANSWERED, CHIVES, PEAS]), 'where its state puts it').toEqual({ needs: [CHIVES.id], read: [ASKS.id, PEAS.id] })
    expect(out!.greyed.stays.has(ASKS.id), 'no stay is left of it').toBe(false)
  })
})

describe('a card with no news is unchanged', () => {
  it('greyed in place through his input elsewhere, and it leaves at the timer', async () => {
    expect(await draw([ASKS, CHIVES, PEAS])).toEqual({ needs: [ASKS.id, CHIVES.id], read: [PEAS.id] })
    await replyOn(ASKS.id)
    const keys = cardsOf(ASKS.id, CHIVES.id)
    await pressOn(keys[CHIVES.id]!)
    expect(await draw([ASKS, CHIVES, PEAS])).toEqual({ needs: [ASKS.id, CHIVES.id], read: [PEAS.id] })
    expect(cardGreyed(out!.greyed, ASKS.id), 'still greyed').toBe(true)
    await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS + 1_000) })
    expect(out!.greyed.stays.size, 'the timer let it go').toBe(0)
  })
})

describe('keepTurnGroups: a card held exactly keeps its index too', () => {
  const g = (needs: string[], read: string[] = []) => ({ needs: needs.map((id) => ({ id })), read: read.map((id) => ({ id })), working: [], waiting: [], known: [], finished: [], done: [], archived: [] }) as never
  const ids = (x: Record<string, Array<{ id: string }>>) => Object.fromEntries(Object.entries(x).filter(([, l]) => l.length).map(([k, l]) => [k, l.map((t) => t.id)]))
  it('news that only reorders its group (newest first) puts it back at its index', () => {
    const was = drawnAt(g(['chives', 'mulch', 'leeks']))
    expect(ids(keepTurnGroups(g(['mulch', 'chives', 'leeks']), was, new Set(['mulch']), new Set(['mulch'])))).toEqual({ needs: ['chives', 'mulch', 'leeks'] })
    // A card in a turn, not held exactly: only its group is kept (main's rule).
    const now = g(['mulch', 'chives', 'leeks'])
    expect(keepTurnGroups(now, was, new Set(['mulch']))).toBe(now)
  })
})
