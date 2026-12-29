/**
 * A card a stay held and let go, by his Clear all, goes where its row puts it at once: no turn holds it a
 * second time (web/src/components/org/turn-groups.ts freedByStay; 2026-12-24, QA on the live build: the node
 * moved a card he looked at to Working while it wrote on it, the card stayed greyed in Needs you, and his Clear
 * all, pressed on the card's own key, did not take it: the press was inside the card, which keeps a card past
 * its turn, so it stood drawn live in Needs you while the other greyed card of the list went). A card past its
 * turn that no stay held keeps its place whatever he does in the list, until he leaves the page or at his Hide all
 * (2026-12-29: his press on the next card moved every card under it up 200 px); without that key, until his press elsewhere. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const page = vi.hoisted(() => ({ live: '', clear: true, sid: undefined as string | undefined }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id !== 'threads_ack_clear' || page.clear, experimentalOn: () => false }))
vi.mock('../../web/src/hooks/useSessionStatus', () => ({ useSessionStatusOf: (_sid: unknown, select: (s: unknown) => unknown) => select(null) }))
vi.mock('../../web/src/components/org/card-stream', async (original) => ({ ...(await original<Record<string, unknown>>()), useLiveForKey: () => page.live, useCardStreamSession: () => page.sid }))

const { foldAll } = await import('../../web/src/components/org/ack-stay-release')
const { useTurnGroups, freedByStay, placesLeft } = await import('../../web/src/components/org/turn-groups')
type Thread = import('../../web/src/api/org-threads').OrgThread

const T0 = Date.parse('2026-12-24T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
/** A decision that waits on him, and the same once its node took the ask back and works on. */
const ASKS = { id: 'th-mulch0000001', title: 'mulch for the roses', state: 'needs', createdAt: iso(-60), updatedAt: iso(-10), messages: [] } as unknown as Thread
const WORKS = { ...ASKS, state: 'working', by: 'task:plot-1', updatedAt: iso(1) } as unknown as Thread
const CHIVES = { ...ASKS, id: 'th-chive0000001', title: 'chives by the door' } as unknown as Thread
const CHIVES_WORKS = { ...CHIVES, state: 'working', by: 'task:plot-1', updatedAt: iso(1) } as unknown as Thread

const frames: Array<() => void> = []
const flush = () => { for (const f of frames.splice(0)) f() }
const run = async (f: () => void) => { await act(async () => { f() }) }

let shown: Record<string, string[]> = {}
/** The groups open on the page; Working is folded as the list starts. */
let open: ReadonlySet<string> = new Set(['needs'])
function List({ rows, placed }: { rows: Thread[]; placed: ReadonlySet<string> }) {
  const groups = { needs: rows.filter((t) => t.state === 'needs'), read: [], working: rows.filter((t) => t.state === 'working'), waiting: [], known: [], finished: [], done: [], archived: [] }
  const kept = useTurnGroups(groups as never, rows, placed, undefined, open as never) as unknown as Record<string, Thread[]>
  shown = Object.fromEntries(Object.entries(kept).filter(([, l]) => l.length).map(([k, l]) => [k, l.map((t) => t.id)]))
  return null
}
let root: { render: (n: unknown) => void; unmount: () => void } | null = null
async function draw(rows: Thread[], placed: ReadonlySet<string>, live = ''): Promise<Record<string, string[]>> {
  page.live = live
  await act(async () => { root!.render(h(List, { rows, placed })) })
  return shown
}
/** A Threads list with a card per id, each with a key: his presses land there. */
function cardsOf(...ids: string[]): Record<string, HTMLElement> {
  const l = document.createElement('div'); l.setAttribute('data-testid', 'org-threads')
  const keys: Record<string, HTMLElement> = {}
  for (const id of ids) { const li = document.createElement('li'); li.setAttribute('data-testid', 'org-thread'); li.setAttribute('data-thread-id', id); const b = document.createElement('button'); li.appendChild(b); l.appendChild(li); keys[id] = b }
  document.body.appendChild(l)
  return keys
}
const fire = (el: Element, type: string) => run(() => { const W = el.ownerDocument.defaultView as unknown as { Event: typeof Event }; el.dispatchEvent(new W.Event(type, { bubbles: true })) })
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
  frames.length = 0
  page.clear = true
  page.sid = undefined
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
})

const NONE: ReadonlySet<string> = new Set()
const BOTH_IN_NEEDS = { needs: [ASKS.id, CHIVES.id] }

describe('his Hide all on a card the node moved while it wrote on it', () => {
  /** Both cards written to Working in a turn of the node while he looks, each greyed in its place by a stay. */
  async function movedInTurn(): Promise<ReadonlySet<string>> {
    expect(await draw([ASKS, CHIVES], NONE)).toEqual(BOTH_IN_NEEDS)
    const live = `${ASKS.id} ${CHIVES.id}`
    expect(await draw([ASKS, CHIVES], NONE, live)).toEqual(BOTH_IN_NEEDS)
    const stays = new Set([ASKS.id, CHIVES.id])
    expect(await draw([WORKS, CHIVES_WORKS], stays, live), 'greyed where they stood').toEqual(BOTH_IN_NEEDS)
    return stays
  }

  it('the turn over, his press on the key of one card: both leave Needs you at once, the one he pressed in too', async () => {
    const stays = await movedInTurn()
    expect(await draw([WORKS, CHIVES_WORKS], stays), 'the turn ended: still in their places').toEqual(BOTH_IN_NEEDS)
    const keys = cardsOf(ASKS.id, CHIVES.id)
    // His Clear all: the press is inside the first card, and the list's stays let both go in the same frame.
    await fire(keys[ASKS.id]!, 'pointerdown')
    await fire(keys[ASKS.id]!, 'pointerup')
    expect(await draw([WORKS, CHIVES_WORKS], NONE)).toEqual({ working: [ASKS.id, CHIVES.id] })
    await run(flush)
    expect(await draw([WORKS, CHIVES_WORKS], NONE), 'and the frame after his press').toEqual({ working: [ASKS.id, CHIVES.id] })
  })

  it('the node still writing on them: both leave at his Hide all all the same', async () => {
    const stays = await movedInTurn()
    const live = `${ASKS.id} ${CHIVES.id}`
    expect(stays.size).toBe(2)
    expect(await draw([WORKS, CHIVES_WORKS], NONE, live)).toEqual({ working: [ASKS.id, CHIVES.id] })
    expect(await draw([WORKS, CHIVES_WORKS], NONE), 'and when the turn ends').toEqual({ working: [ASKS.id, CHIVES.id] })
  })

  it('without the Hide all key a stay that ends takes no card its session still writes on', async () => {
    page.clear = false
    const stays = await movedInTurn()
    const live = `${ASKS.id} ${CHIVES.id}`
    expect(stays.size).toBe(2)
    expect(await draw([WORKS, CHIVES_WORKS], NONE, live), 'still in its turn: where it was drawn').toEqual(BOTH_IN_NEEDS)
  })

  /** The card's turn is over: its row is Working, and it stands in Needs you, where he saw it. */
  const pastItsTurn = async () => {
    await draw([ASKS, CHIVES], NONE)
    await draw([ASKS, CHIVES], NONE, ASKS.id)
    expect(await draw([WORKS, CHIVES], NONE, ASKS.id), 'written to Working in its turn').toEqual(BOTH_IN_NEEDS)
    expect(await draw([WORKS, CHIVES], NONE), 'the turn over').toEqual(BOTH_IN_NEEDS)
    return cardsOf(ASKS.id, CHIVES.id)
  }
  const GONE = { needs: [CHIVES.id], working: [ASKS.id] }
  it('a card in a folded group stands nowhere he sees: one that comes to need him in its turn is in Needs you at once', async () => {
    const asks = { ...ASKS, latest_at: iso(3), updatedAt: iso(3) } as unknown as Thread
    await draw([WORKS, CHIVES], NONE)
    expect(await draw([WORKS, CHIVES], NONE, ASKS.id), 'its turn begins').toEqual(GONE)
    for (const live of [ASKS.id, '']) expect(await draw([asks, CHIVES], NONE, live), live ? 'in its turn' : 'after it').toEqual(BOTH_IN_NEEDS)
  })
  it('a card first drawn in its turn (the page opened mid-turn) is held in its place like any other', async () => {
    expect(await draw([ASKS, CHIVES], NONE, ASKS.id), 'the page opens while its session writes').toEqual(BOTH_IN_NEEDS)
    expect(await draw([WORKS, CHIVES], NONE, ASKS.id), 'written to Working in that turn').toEqual(BOTH_IN_NEEDS)
    const keys = cardsOf(ASKS.id, CHIVES.id)
    expect(await draw([WORKS, CHIVES], NONE), 'the turn over').toEqual(BOTH_IN_NEEDS)
    await pressOn(keys[CHIVES.id]!)
    expect(await draw([WORKS, CHIVES], NONE), 'his press on another card').toEqual(BOTH_IN_NEEDS)
  })
  it('the same card with its group open before him stays where he sees it', async () => {
    const asks = { ...ASKS, latest_at: iso(3), updatedAt: iso(3) } as unknown as Thread
    open = new Set(['needs', 'working'])
    await draw([WORKS, CHIVES], NONE)
    await draw([WORKS, CHIVES], NONE, ASKS.id)
    expect(await draw([asks, CHIVES], NONE, ASKS.id)).toEqual(GONE)
    open = new Set(['needs'])
  })
  it('without the key, a card past its turn that no stay held keeps its group at a press inside it, and goes at a press in another card', async () => {
    page.clear = false
    const keys = await pastItsTurn()
    await pressOn(keys[ASKS.id]!)
    expect(await draw([WORKS, CHIVES], NONE), 'his press inside it').toEqual(BOTH_IN_NEEDS)
    await pressOn(keys[CHIVES.id]!)
    expect(await draw([WORKS, CHIVES], NONE), 'his press in another card').toEqual(GONE)
  })
  for (const [how, go] of [
    ['he leaves the page', () => { Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true }); document.dispatchEvent(new (document.defaultView as unknown as { Event: typeof Event }).Event('visibilitychange')) }],
    ['his Hide all', () => foldAll()],
  ] as const) {
    it(`with it, no press, key or wheel of his in the list moves such a card: it goes as ${how}`, async () => {
      const keys = await pastItsTurn()
      await pressOn(keys[CHIVES.id]!)
      for (const kind of ['keyup', 'wheel', 'touchmove']) await fire(keys[CHIVES.id]!, kind)
      await run(flush)
      expect(await draw([WORKS, CHIVES], NONE), 'his input in another card').toEqual(BOTH_IN_NEEDS)
      const more = { ...WORKS, latest: 'the bark is on its way', latest_at: iso(2), replyAt: iso(2), updatedAt: iso(2) } as unknown as Thread
      expect(await draw([more, CHIVES], NONE), 'the node writes on it once more').toEqual(BOTH_IN_NEEDS)
      await run(go)
      expect(await draw([more, CHIVES], NONE), how).toEqual(GONE)
      Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true })
    })
  }
})

/**
 * Each hold of this list on its own keeps the card where he saw it; his Clear all then takes it where its row puts it.
 * The stay draws the card as it was at his press (`drawn`), so what the other hold reads may come only as the stay ends.
 */
describe('every hold ends at his Hide all', () => {
  const MINE = { id: 'tm-mulch000001', at: iso(1), text: 'Pine bark, please.', via: 'chat' }
  /** His words on it, no answer yet: Working. */
  const ASKED = { ...WORKS, by: 'human', messages: [MINE] } as unknown as Thread
  const HOLDS = {
    'in a turn: its answer is being written': { row: ASKED, live: ASKS.id },
    'past its turn: written on by the node, the turn over': { row: WORKS, live: ASKS.id, over: true },
    'just written on: his message filed, no turn yet': { row: ASKED, live: '' },
  } as const
  const IN_NEEDS = { needs: [ASKS.id, CHIVES.id] }
  const GONE = { needs: [CHIVES.id], working: [ASKS.id] }
  for (const [name, hold] of Object.entries(HOLDS)) {
    const over = 'over' in hold
    /** The hold with no stay, then what it is once more with nothing new. */
    const held = async (placed: ReadonlySet<string>, row: Thread) => {
      page.sid = 'sess-1'
      await draw([ASKS, CHIVES], NONE)
      await draw([ASKS, CHIVES], NONE, hold.live)
      const drawn = await draw([row, CHIVES], placed, hold.live)
      return over ? await draw([row, CHIVES], placed) : drawn
    }
    it(`${name}: with no Hide all it keeps its place`, async () => {
      expect(await held(NONE, hold.row)).toEqual(IN_NEEDS)
      expect(await draw([hold.row, CHIVES], NONE, over ? '' : hold.live)).toEqual(IN_NEEDS)
    })
    for (const [what, drawn] of [['drawn as at his press', ASKS], ['drawn as it is', hold.row]] as const) {
      it(`${name}: greyed, ${what}, it goes at his Hide all and does not come back`, async () => {
        const live = over ? '' : hold.live
        expect(await held(new Set([ASKS.id]), drawn)).toEqual(IN_NEEDS)
        expect(await draw([hold.row, CHIVES], NONE, live)).toEqual(GONE)
        expect(await draw([hold.row, CHIVES], NONE, live), 'at the next draw').toEqual(GONE)
        // Its answer starts later: he sees it where it is now.
        expect(await draw([hold.row, CHIVES], NONE, ASKS.id), 'its turn starts').toEqual(GONE)
        expect(await draw([hold.row, CHIVES], NONE), 'and ends').toEqual(GONE)
      })
    }
  }
})

describe('freedByStay', () => {
  const A = 'th-a', B = 'th-b'
  it('a card the stays held and hold no more is freed; one still held is not', () => {
    expect([...freedByStay(NONE, new Set([A, B]), new Set([B]), new Set([A]))]).toEqual([A])
  })
  it('it is forgotten once nothing here wants it, and when a stay holds it again', () => {
    const placed = new Set<string>()
    const freed = new Set([A])
    expect(freedByStay(freed, placed, placed, new Set([A])), 'still wanted').toBe(freed)
    expect(freedByStay(freed, placed, placed, NONE).size).toBe(0)
    expect(freedByStay(freed, placed, new Set([A]), new Set([A])).size).toBe(0)
  })
  it('a new set of the same cards at each render frees none', () => {
    expect(freedByStay(NONE, new Set([A]), new Set([A]), new Set([A]))).toBe(NONE)
  })
  it('nothing changed: the same set', () => {
    const placed = new Set([A])
    expect(freedByStay(NONE, placed, placed, new Set([A]))).toBe(NONE)
  })
})

describe('his Undo of a Hide all', () => {
  const NONE: ReadonlySet<string> = new Set()
  const at = (group: string, index: number) => ({ group, index }) as never
  const was = new Map([['a', at('needs', 0)], ['b', at('needs', 1)], ['c', at('known', 0)]])

  it('a card brought back stands where it stood before the clear, whatever group its row was drawn in meanwhile', () => {
    const cleared = placesLeft({ seen: new Set(['a', 'b']), left: new Map() }, NONE, NONE, was)
    expect(cleared.was, 'a clear moves no place').toBe(was)
    expect(cleared.left.get('a')).toEqual({ group: 'needs', index: 0 })
    const since = new Map([['a', at('known', 0)], ['b', at('known', 1)], ['c', at('known', 2)]])
    const back = placesLeft({ seen: NONE, left: cleared.left }, new Set(['a', 'b']), new Set(['a', 'b']), since)
    expect(back.was.get('a')).toEqual({ group: 'needs', index: 0 })
    expect(back.was.get('b')).toEqual({ group: 'needs', index: 1 })
    expect(back.was.get('c')).toEqual({ group: 'known', index: 2 })
    expect(back.left.size).toBe(0)
  })

  it('a card he presses anew after the clear stays where it is drawn now', () => {
    const since = new Map([['a', at('known', 0)]])
    const next = placesLeft({ seen: NONE, left: new Map([['a', at('needs', 0)]]) }, new Set(['a']), NONE, since)
    expect(next.was).toBe(since)
    expect(next.left.size).toBe(0)
  })
})
