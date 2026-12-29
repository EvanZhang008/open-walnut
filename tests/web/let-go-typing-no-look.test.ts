/**
 * What he types in a field of a Threads list never makes the parts that wait for his next input look at the
 * page (web/src/components/org/let-go-input.ts, turn-groups.ts, shows-new-at-top.ts). 2026-12-28, a list of 42
 * long cards with an agent at work on one of them, which is nearly always: at every key he let go the card in
 * its turn was let go and held again, the list drew twice, and the wait that began anew read the scroll offset
 * of every box over the list; the rule of the very top read the list's box too. Each such read lays the page out.
 *
 * What is let go, and at which input, is as it was: the second half says so. What is counted is what the page is
 * asked, never how long it took. Real React on a DOM; invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act, useRef } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

const page = vi.hoisted(() => ({ live: '' }))
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id !== 'threads_ack_clear', experimentalOn: () => false }))
vi.mock('../../web/src/hooks/useSessionStatus', () => ({ useSessionStatusOf: (_sid: unknown, select: (s: unknown) => unknown) => select(null) }))
vi.mock('../../web/src/components/org/card-stream', async (original) => ({ ...(await original<Record<string, unknown>>()), useLiveForKey: () => page.live, useCardStreamSession: () => undefined }))

const { useTurnGroups } = await import('../../web/src/components/org/turn-groups')
const { useShowsNewAtTop } = await import('../../web/src/components/org/shows-new-at-top')
type Thread = import('../../web/src/api/org-threads').OrgThread

const CARDS = 42
const id = (i: number) => `th-bed${i}`
const row = (i: number, state = 'needs') => ({ id: id(i), title: `bed ${i}`, state, createdAt: '2026-12-24T08:00:00.000Z', updatedAt: '2026-12-24T09:00:00.000Z', messages: [] }) as unknown as Thread
/** Every bed's thread in Needs you, but `moved`, which its node made Working. */
const rowsWith = (moved?: number) => Array.from({ length: CARDS }, (_, i) => row(i, i === moved ? 'working' : 'needs'))

/** Every question the page is asked that can lay it out, by name, and how often the list drew. */
let asked: Record<string, number> = {}
let draws = 0
let focused: Element | null = null
let frames: Array<() => void> = []
let shown: Record<string, string[]> = {}
let rule: { free: () => boolean; turn: number }

function List({ rows }: { rows: Thread[] }) {
  draws++
  rule = useShowsNewAtTop(true, useRef(document.querySelector('[data-testid="org-threads"]') as unknown as HTMLElement))
  const of = (state: string) => rows.filter((t) => t.state === state)
  const groups = { needs: of('needs'), read: [], working: of('working'), waiting: [], known: [], finished: [], done: [], archived: [] }
  const kept = useTurnGroups(groups as never, rows) as unknown as Record<string, Thread[]>
  shown = Object.fromEntries(Object.entries(kept).map(([k, l]) => [k, l.map((t) => t.id)]))
  return null
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let cards: Element[] = []
/** The list as drawn with `rows`, a session writing on the cards of `live`. */
async function draw(rows: Thread[], live: number[] = []) {
  page.live = live.map(id).join(' ')
  await act(async () => { root!.render(h(List, { rows })) })
}
function fire(type: string, at: Element, more: Record<string, unknown> = {}) {
  const { Event } = document.defaultView as unknown as { Event: typeof globalThis.Event }
  act(() => { at.dispatchEvent(Object.assign(new Event(type, { bubbles: true }), { pointerId: 1, pointerType: 'mouse', buttons: 0, ...more })) })
}
const frame = () => act(() => { for (const f of frames.splice(0)) f() })
/** The field of card `i`, the focus in it, a draw's question of the very top answered while he writes there (so an end of it is owed). */
function writeIn(i: number, field = 'textarea'): Element {
  focused = cards[i]!.querySelector(field)!
  expect(rule.free()).toBe(false)
  asked = {}; draws = 0
  return focused
}
/** `n` keys in `field`: down, its letter, up. */
function type(field: Element, n = 10) { for (let k = 0; k < n; k++) for (const t of ['keydown', 'input', 'keyup']) fire(t, field) }

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  Object.assign(g, { window: dom.window, document: dom.document, Node: dom.window.Node, IS_REACT_ACT_ENVIRONMENT: true })
  const count = (what: string) => { asked[what] = (asked[what] ?? 0) + 1 }
  g.getComputedStyle = () => { count('getComputedStyle'); return { overflowY: 'visible' } }
  g.requestAnimationFrame = (f: () => void) => frames.push(f)
  g.cancelAnimationFrame = (n: number) => { if (n > 0 && frames[n - 1]) frames[n - 1] = () => {} }
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused })
  const el = dom.window.HTMLElement.prototype as unknown as object
  for (const p of ['scrollTop', 'scrollLeft', 'offsetTop', 'offsetHeight', 'clientHeight', 'scrollHeight']) Object.defineProperty(el, p, { configurable: true, get: () => { count(p); return 0 }, set: () => {} })
  for (const p of ['getBoundingClientRect', 'getClientRects']) Object.defineProperty(el, p, { configurable: true, value: () => { count(p); return { top: 0, bottom: 100, left: 0, right: 100, width: 100, height: 100 } } })
  for (const on of [el, dom.document] as object[]) {
    const all = (on as { querySelectorAll: (q: string) => unknown }).querySelectorAll
    Object.defineProperty(on, 'querySelectorAll', { configurable: true, value(this: unknown, q: string) { count('querySelectorAll'); return all.call(this, q) } })
  }
})
beforeEach(() => {
  frames = []; focused = null
  document.body.innerHTML = `<div><div><ul data-testid="org-threads">${Array.from({ length: CARDS }, (_, i) =>
    `<li data-testid="org-thread" data-thread-id="${id(i)}"><textarea></textarea><input><div contenteditable="true"></div><button></button></li>`).join('')}</ul></div></div><main></main>`
  cards = [...document.querySelectorAll('li')]
  for (const c of cards) Object.defineProperty(c.querySelector('[contenteditable]')!, 'isContentEditable', { value: true })
  root = createRoot(document.querySelector('main')!)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
})

/** The agent writes on bed 1, which its node has moved to Working: held where he saw it. */
async function atWork() {
  await draw(rowsWith())
  await draw(rowsWith(), [1])
  await draw(rowsWith(1), [1])
  expect(shown.needs).toContain(id(1))
}
/** Its turn over, still held where he saw it, till his next input outside it. */
async function pastTurn() {
  await atWork()
  await draw(rowsWith(1))
  expect(shown.needs).toContain(id(1))
}

describe('his typing in a Threads list asks the page nothing', () => {
  it.each(['textarea', 'input', '[contenteditable]'])('an agent at work on another card, his keys in a %s: no question, and no draw of the list', async (field) => {
    await atWork()
    type(writeIn(5, field))
    expect({ asked, draws }).toEqual({ asked: {}, draws: 0 })
    expect(shown.needs).toContain(id(1))
  })

  it('in the card the agent works on, and in one kept past its turn, the same', async () => {
    await atWork()
    type(writeIn(1))
    expect({ asked, draws }).toEqual({ asked: {}, draws: 0 })
    await draw(rowsWith(1))
    type(writeIn(1))
    expect({ asked, draws }).toEqual({ asked: {}, draws: 0 })
    expect(shown.needs, 'he writes in it: it keeps its place').toContain(id(1))
  })

  it('his wheel while he writes, an agent at work: no question either', async () => {
    await atWork()
    const field = writeIn(5)
    for (let k = 0; k < 10; k++) fire('wheel', field, { clientX: 50, clientY: 50, deltaY: 20 })
    expect({ asked, draws }).toEqual({ asked: {}, draws: 0 })
  })
})

describe('what is let go, and at which input, is as it was', () => {
  it('a card past its turn goes at his first key let up in another card, and the keys after it ask nothing', async () => {
    await pastTurn()
    const field = writeIn(5)
    fire('keydown', field); fire('input', field)
    expect(shown.needs, 'not at the key\'s start').toContain(id(1))
    fire('keyup', field)
    expect(shown.working).toEqual([id(1)])
    asked = {}; draws = 0
    type(field)
    expect({ asked, draws }).toEqual({ asked: {}, draws: 0 })
  })

  it('a card in its turn is let go by no input of his: the turn over, it stands where he saw it till the next one', async () => {
    await atWork()
    type(writeIn(5))
    fire('wheel', cards[5]!)
    await draw(rowsWith(1))
    expect(shown.needs).toContain(id(1))
    fire('wheel', cards[5]!)
    expect(shown.working).toEqual([id(1)])
  })

  it('a turn that ends while a press of his is down: a key let up then lets nothing go before that press ends', async () => {
    await atWork()
    fire('pointerdown', cards[5]!, { buttons: 1 })
    await draw(rowsWith(1))
    fire('keyup', cards[6]!)
    expect(shown.needs, 'nothing moves under his pointer').toContain(id(1))
    fire('pointerup', cards[5]!)
    expect(shown.needs).toContain(id(1))
    frame()
    expect(shown.working).toEqual([id(1)])
  })

  it('his writing is over at the first input that finds him in no field', async () => {
    await atWork()
    const field = writeIn(5), turn = rule.turn
    type(field)
    expect(rule.turn).toBe(turn)
    focused = null
    fire('keyup', cards[5]!)
    expect(rule.turn).toBe(turn + 1)
  })
})
