/**
 * A card he replied on is one stay, kept where it was drawn (experiment threads_ack_stays with
 * threads_fold_by_state; web/src/components/org/useAckStay.tsx, ack-stay-draw.ts settleStays, turn-groups.ts
 * useTurnGroups `placed`). News never moves it (2026-12-12: the answer took the card from Needs you to the
 * list's end, 7,870 px under him). The answer ends its grey only when the card needs him again (the server
 * has it in one of his groups): then it is drawn live where it stands; else it stays greyed there, the
 * answer drawn on it (the user, 2026-12-23: "what I clicked is clicked, grey it out"; before, a card that
 * did not need him stood live in Needs you with no word).
 * What lets it go: where he has the Clear all key (threads_ack_clear) only that key, never his input
 * elsewhere and never the clock; without the key, as before: a card drawn live after news at his next
 * input outside it, a greyed one at the list's timer.
 * Real React on a DOM; frames run by hand. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const page = vi.hoisted(() => ({ read: new Map<string, unknown>(), changed: null as ((data: unknown) => void) | null, clear: false }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays' || (id === 'threads_ack_clear' && page.clear), experimentalOn: () => false }))
vi.mock('../../web/src/hooks/useSessionStatus', () => ({ useSessionStatusOf: (_sid: unknown, select: (s: unknown) => unknown) => select(null) }))
vi.mock('../../web/src/hooks/useWebSocket', () => ({ useEvent: (name: string, cb: (data: unknown) => void) => { if (name === 'org-threads:changed') page.changed = cb } }))
vi.mock('../../web/src/api/org-threads', () => ({ fetchOrgThread: async (_node: string, id: string) => page.read.get(id) ?? null }))

const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { useTurnGroups, keepTurnGroups, drawnAt } = await import('../../web/src/components/org/turn-groups')
const { ACK_STAY_MS, cardGreyed } = await import('../../web/src/components/org/ack-stay')
const { heldIds } = await import('../../web/src/components/org/ack-stay-draw')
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
/** The node's own decision and its answer, unread: his again (To read), where the task's above is not listed for him. */
const OWN = { ...ASKS, owner: undefined } as unknown as Thread
const OWN_ANSWERED = { ...ANSWERED, owner: undefined } as unknown as Thread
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
/** Every message of it is put aside: the server says it waits, and files it so. */
const waits = (t: Thread) => (t as { status5?: { thread: string } }).status5?.thread === 'wait'
function List({ given }: { given: State }) {
  const list = useAckStay(given, NODE, { every: true, placeTillInput: true })
  out = list
  const rows = list.state.threads ?? []
  const groups = { needs: rows.filter((t) => t.state === 'needs'), read: rows.filter((t) => t.state === 'answered' && !waits(t)), working: [], waiting: rows.filter(waits), known: [], finished: [], done: [], archived: [] }
  // Every card a stay holds, greyed or live (as OrgThreads reads them from the list's stays).
  const placed = new Set(heldIds(list.greyed))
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
  page.clear = false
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

const SAME = { needs: [ASKS.id, CHIVES.id], read: [PEAS.id] }
/** His reply on `asks` at the top of Needs you, then the answer to it on the list. */
async function answeredInList(asks: Thread, answered: Thread): Promise<Record<string, string[]>> {
  expect(await draw([asks, CHIVES, PEAS])).toEqual(SAME)
  await replyOn(asks.id)
  expect(cardGreyed(out!.greyed, asks.id), 'greyed whole at his reply').toBe(true)
  expect(await draw([asks, CHIVES, PEAS])).toEqual(SAME)
  return draw([answered, CHIVES, PEAS])
}
const drawn = (id: string) => out!.state.threads!.find((t) => t.id === id)!
const answerOn = (id: string) => drawn(id).messages.some((m) => m.answer?.text === 'Done: the bark is down.')

describe('the answer to his reply never moves the card', () => {
  it('the card needs him again: the grey ends, drawn live first in Needs you, the answer on it', async () => {
    expect(await answeredInList(OWN, OWN_ANSWERED)).toEqual(SAME)
    expect(cardGreyed(out!.greyed, OWN.id), 'the answer ends the grey').toBe(false)
    expect(drawn(OWN.id), 'drawn live').toBe(OWN_ANSWERED)
    // Read again, the same: nothing moves by itself.
    expect(await draw([OWN_ANSWERED, CHIVES, PEAS])).toEqual(SAME)
  })

  it('the card does not need him and he has no Clear all key: nothing would end a grey, so it ends, the card live in its place, the answer on it', async () => {
    expect(await answeredInList(ASKS, ANSWERED)).toEqual(SAME)
    expect(cardGreyed(out!.greyed, ASKS.id), 'not greyed: his next input elsewhere lets its place go').toBe(false)
    expect(out!.greyed.stays.has(ASKS.id), 'its place still held').toBe(true)
    expect(answerOn(ASKS.id), 'the answer is readable').toBe(true)
    expect(await draw([ANSWERED, CHIVES, PEAS])).toEqual(SAME)
  })

  it('the card does not need him, with the Clear all key: it stays greyed where it stands, the answer drawn on it', async () => {
    page.clear = true
    expect(await answeredInList(ASKS, ANSWERED)).toEqual(SAME)
    expect(cardGreyed(out!.greyed, ASKS.id), 'still greyed').toBe(true)
    expect(answerOn(ASKS.id), 'the answer is readable').toBe(true)
    expect(await draw([ANSWERED, CHIVES, PEAS])).toEqual(SAME)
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
    expect(out!.greyed.stays.has(ASKS.id), 'still held').toBe(true)
    expect(answerOn(ASKS.id), 'the answer on it').toBe(true)
  })
})

for (const clear of [false, true]) describe(clear ? 'where he has the Clear all key, nothing but it lets a held card go' : 'without the Clear all key, his next input elsewhere in a Threads list lets a card drawn live go', () => {
  beforeEach(() => { page.clear = clear })

  it('the list\'s timer does not move a card drawn live after news', async () => {
    await answeredInList(OWN, OWN_ANSWERED)
    await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS + 1_000) })
    expect(await draw([OWN_ANSWERED, CHIVES, PEAS])).toEqual(SAME)
  })

  it(clear ? 'a press inside the card and a press in another card both keep it, live in its place' : 'a press inside the card keeps it; a press in another card lets it go the frame after its end, never at its start', async () => {
    await answeredInList(OWN, OWN_ANSWERED)
    const keys = cardsOf(OWN.id, CHIVES.id)
    await pressOn(keys[OWN.id]!)
    expect(await draw([OWN_ANSWERED, CHIVES, PEAS]), 'his press inside it').toEqual(SAME)
    await fire(keys[CHIVES.id]!, 'pointerdown')
    await fire(keys[CHIVES.id]!, 'pointerup')
    expect(await draw([OWN_ANSWERED, CHIVES, PEAS]), 'never under his press').toEqual(SAME)
    await run(flush)
    if (clear) {
      expect(await draw([OWN_ANSWERED, CHIVES, PEAS]), 'still where it was drawn').toEqual(SAME)
      expect(out!.greyed.stays.has(OWN.id), 'its stay is kept').toBe(true)
      return
    }
    expect(await draw([OWN_ANSWERED, CHIVES, PEAS]), 'where its state puts it').toEqual({ needs: [CHIVES.id], read: [OWN.id, PEAS.id] })
    expect(out!.greyed.stays.has(OWN.id), 'no stay is left of it').toBe(false)
  })

  it(clear ? 'a card with no news: greyed in place through his input elsewhere and past the timer' : 'a card with no news: greyed in place through his input elsewhere, and it leaves at the timer', async () => {
    expect(await draw([ASKS, CHIVES, PEAS])).toEqual(SAME)
    await replyOn(ASKS.id)
    const keys = cardsOf(ASKS.id, CHIVES.id)
    await pressOn(keys[CHIVES.id]!)
    expect(await draw([ASKS, CHIVES, PEAS])).toEqual(SAME)
    expect(cardGreyed(out!.greyed, ASKS.id), 'still greyed').toBe(true)
    await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS + 1_000) })
    if (clear) expect(cardGreyed(out!.greyed, ASKS.id), 'no clock takes it').toBe(true)
    else expect(out!.greyed.stays.size, 'the timer let it go').toBe(0)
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

describe('he puts the last message of a card aside, from its own menu', () => {
  const ASIDE = { ...PEAS, id: PEAS.id, status5: { thread: 'wait', messages: {}, boxes: {} } } as unknown as Thread
  const put = (how: '10m' | null) => act(async () => { await out!.state.update(PEAS.id, { snooze_replies: [{ id: 'rp-peas00000011', for: how }] } as never) })

  it('holds the card where it stands, live, while its thread waits, and through the end of the snooze', async () => {
    expect(await draw([ASKS, CHIVES, PEAS])).toEqual(SAME)
    await put('10m')
    expect(await draw([ASKS, CHIVES, ASIDE]), 'the list files it under Waiting, the card stays').toEqual(SAME)
    expect(cardGreyed(out!.greyed, PEAS.id), 'the message greys, never the card').toBe(false)
    await put(null)
    expect(await draw([ASKS, CHIVES, PEAS]), 'back').toEqual(SAME)
  })

  it('put aside on a card live again after his Acknowledge, it greys no card, and the card asks him again as the snooze ends', async () => {
    const READ = { ...PEAS, status5: { thread: 'done', messages: {}, boxes: {} } } as unknown as Thread
    const NEWS = { ...PEAS, updatedAt: iso(4), replyAt: iso(4), reply: 'The net is up.', status5: { thread: 'read', messages: { 'rp-peas00000011': 'read' }, boxes: {} } } as unknown as Thread
    const waiting = { ...NEWS, updatedAt: iso(5), status5: { thread: 'wait', messages: {}, boxes: {} } } as unknown as Thread
    await draw([ASKS, CHIVES, PEAS])
    await act(async () => { await out!.state.update(PEAS.id, { ack: true } as never) })
    await draw([ASKS, CHIVES, READ])
    await draw([ASKS, CHIVES, NEWS])
    expect(cardGreyed(out!.greyed, PEAS.id), 'a new reply: live again in its place').toBe(false)
    await put('10m')
    await draw([ASKS, CHIVES, waiting])
    expect(cardGreyed(out!.greyed, PEAS.id), 'one message is aside, not the card').toBe(false)
    await draw([ASKS, CHIVES, { ...NEWS, updatedAt: iso(15) } as unknown as Thread])
    expect(cardGreyed(out!.greyed, PEAS.id), 'the snooze is over').toBe(false)
    expect(shown).toEqual(SAME)
  })

  it('goes where its state puts it at his next input elsewhere, without the Clear all key', async () => {
    const keys = cardsOf(ASKS.id, CHIVES.id, PEAS.id)
    await draw([ASKS, CHIVES, PEAS])
    await put('10m')
    await draw([ASKS, CHIVES, ASIDE])
    await pressOn(keys[PEAS.id]!)
    expect(shown, 'a press inside it keeps it').toEqual(SAME)
    await pressOn(keys[CHIVES.id]!)
    expect(shown).toEqual({ needs: SAME.needs, waiting: [PEAS.id] })
  })

  it('holds nothing when the server refused it', async () => {
    await draw([ASKS, CHIVES, PEAS])
    update.mockResolvedValueOnce(false)
    await put('10m')
    expect(heldIds(out!.greyed)).toEqual([])
  })
})
