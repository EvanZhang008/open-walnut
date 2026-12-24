/**
 * His Clear all on a greyed card or box (experiment threads_ack_clear: web/src/components/org/
 * ack-stay-draw.ts releaseAll, useAckStay.tsx, stay-label.tsx StayLabel `clear`):
 *  - the model: every greyed card and box of the list lets go, a card that holds only its place and
 *    one kept by his words too, and the list then holds none; another list's model is untouched;
 *  - the hook, with real React on a DOM and fake clocks: Clear all in one list lets its greyed cards
 *    go now, through the timer's own release (the close motion is told, as at the timer's end), writes
 *    nothing, and leaves the other list's greyed cards and timer as they were; with the switch off
 *    no list offers it;
 *  - the label: "Clear all" after Undo on the side away from the row's edge (so Undo keeps its place),
 *    named with how many it clears; none drawn without a clear.
 * Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

let clearOn = true
vi.mock('../../web/src/hooks/useExperimental', () => ({
  useExperimentalFlags: () => ({}),
  useExperimental: (id: string) => id === 'threads_ack_stays' || (id === 'threads_ack_clear' && clearOn),
  experimentalOn: () => false,
}))

const { ACK_STAY_MS, NO_STAYS, placeOf, stayAcked, stayBoxes, stayFollowed } = await import('../../web/src/components/org/ack-stay')
const { greyedCount, releaseAll, releaseBoxes, releaseIds } = await import('../../web/src/components/org/ack-stay-draw')
const { releasedAt } = await import('../../web/src/components/org/ack-stay-release')
const { useAckStay, useStayClear } = await import('../../web/src/components/org/useAckStay')
const { StayLabel } = await import('../../web/src/components/org/stay-label')
const { CLEAR_ALL_WORD, UNDO_WORD, clearAllName } = await import('../../web/src/components/org/stay-words')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread
type Clear = import('../../web/src/components/org/ack-stay-release').StayClear

const T0 = Date.parse('2026-12-06T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
function row(id: string, title: string): Thread {
  return {
    id, title, state: 'answered', createdAt: iso(-30), updatedAt: iso(-5),
    messages: [{ id: `tm-${id.slice(3)}`, at: iso(-10), text: `How is the ${title}?`, via: 'chat', answer: { text: `The ${title} is fine.`, at: iso(-5) } }],
  } as unknown as Thread
}
const BEANS = row('th-beans0000001', 'bean poles')
const SHED = row('th-shed00000001', 'shed roof')
const GATE = row('th-gate00000001', 'garden gate')
const PEAS = row('th-peas00000001', 'pea netting')
const HEDGE = row('th-hedge0000001', 'hedge trim')

describe('the model: a clear lets the whole list go', () => {
  it('every greyed card and box, a card holding only its place and one kept by his words too; the list then holds none', () => {
    let m = stayAcked(NO_STAYS, BEANS, T0)
    m = stayBoxes(m, SHED, ['tm-shed00000001'], T0 + 1)
    m = stayFollowed(m, GATE, 'tm-gate00000001', T0 + 2, true)
    m = stayAcked(m, PEAS, T0 + 3)
    m = { ...m, stays: new Map(m.stays).set(PEAS.id, placeOf(PEAS, m.stays.get(PEAS.id)!)) }
    const before = new Map(m.stays)
    const all = releaseAll(m)
    expect(all.ids).toEqual([BEANS.id, GATE.id, PEAS.id])
    expect(all.boxes).toEqual([[SHED.id, 'tm-shed00000001'], [GATE.id, 'tm-gate00000001']])
    // The same as what the timer's end lets go.
    expect(all.ids).toEqual(releaseIds(m))
    expect(all.boxes).toEqual(releaseBoxes(m))
    expect(all.next).toBe(NO_STAYS)
    expect(m.stays, 'the model it read is not changed').toEqual(before)
    // Its name counts the cards drawn greyed: the one holding only its place is live.
    expect(greyedCount(m)).toBe(3)
  })
  it('nothing of another list: each list is its own model', () => {
    const beds = stayAcked(NO_STAYS, BEANS, T0)
    const orchard = stayAcked(NO_STAYS, HEDGE, T0)
    const all = releaseAll(beds)
    expect(all.ids).not.toContain(HEDGE.id)
    expect(releaseIds(orchard)).toEqual([HEDGE.id])
    expect(orchard.deadline).toBe(T0 + ACK_STAY_MS)
  })
})

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
const update = vi.fn(async () => true)
const stateOf = (threads: Thread[]): State => ({ threads, error: null, update, split: async () => true, heard: vi.fn() }) as unknown as State
const ACK = { close: 'acked' as const }

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.Element = dom.window.Element
  g.HTMLElement = dom.window.HTMLElement
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  clearOn = true
  update.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('the hook: Clear all in one list', () => {
  const lists = new Map<string, { state: State; clear: Clear | null }>()
  function Probe({ node }: { node: string }) {
    lists.get(node)!.clear = useStayClear()
    return null
  }
  function One({ given, node }: { given: State; node: string }) {
    const list = useAckStay(given, node)
    lists.set(node, { state: list.state, clear: null })
    return list.provide(createElement(Probe, { node })) as never
  }
  const drawn = (node: string) => lists.get(node)!.state.threads
  async function draw(beds: Thread[], orchard: Thread[]) {
    await act(async () => { root!.render(createElement('div', null, createElement(One, { given: stateOf(beds), node: 'node-beds' }), createElement(One, { given: stateOf(orchard), node: 'node-orchard' }))) })
  }
  async function ack(node: string, id: string) { await act(async () => { await lists.get(node)!.state.update(id, ACK, 'card-1') }) }
  /** The Clear all a list's labels are offered (useStayClear), none while nothing is greyed. */
  const offered = (node: string) => lists.get(node)!.clear

  it('lets every greyed card of that list go now, told to the close motion as at the timer, writes nothing, and leaves the other list as it was', async () => {
    await draw([BEANS, SHED, GATE], [HEDGE])
    expect(offered('node-beds'), 'nothing greyed: no Clear all').toBeNull()
    await ack('node-beds', BEANS.id)
    await ack('node-beds', SHED.id)
    await ack('node-orchard', HEDGE.id)
    expect(offered('node-beds')?.n).toBe(2)
    expect(offered('node-orchard')?.n).toBe(1)
    const writes = update.mock.calls.length
    await act(async () => { offered('node-beds')!.run() })
    expect(update.mock.calls.length, 'nothing is written').toBe(writes)
    expect(releasedAt([BEANS.id]), 'the close motion was told, as at the timer').not.toBeNull()
    expect(releasedAt([SHED.id])).not.toBeNull()
    expect(releasedAt([HEDGE.id]), 'nothing of the other list').toBeNull()
    expect(offered('node-beds'), 'none greyed is left there').toBeNull()
    expect(offered('node-orchard')?.n).toBe(1)
    expect(drawn('node-beds'), 'the list draws its own rows again, none held').toEqual([BEANS, SHED, GATE])
    // No clock takes the other list's card away: it leaves at its own Clear all.
    await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS + 50) })
    expect(offered('node-orchard')?.n).toBe(1)
    await act(async () => { offered('node-orchard')!.run() })
    expect(offered('node-orchard')).toBeNull()
  })

  it('with the switch off no list offers it', async () => {
    clearOn = false
    await draw([BEANS], [HEDGE])
    await ack('node-beds', BEANS.id)
    expect(offered('node-beds')).toBeNull()
  })
})

describe('the label', () => {
  async function label(props: Record<string, unknown>): Promise<HTMLElement> {
    await act(async () => { root!.render(createElement('div', { className: 'org-thread' }, createElement(StayLabel as never, { on: true, scope: '.org-thread', ...props }))) })
    return host
  }
  const run = vi.fn()
  it('draws Clear all after Undo at a row\'s start, named with how many it clears', async () => {
    const el = await label({ place: 'start', undo: () => {}, clear: { n: 3, run } })
    const keys = Array.from(el.querySelectorAll('button'))
    expect(keys.map((k) => k.textContent)).toEqual([UNDO_WORD, CLEAR_ALL_WORD])
    const all = keys[1]!
    expect(all.getAttribute('aria-label')).toBe(clearAllName(3))
    expect(all.getAttribute('aria-label')).toContain('3')
    expect(all.getAttribute('aria-label')!.startsWith(CLEAR_ALL_WORD), 'the name starts with the visible words').toBe(true)
    expect(all.className).toContain('btn')
    expect(all.className).toContain('btn-sm')
    expect(all.className, 'the same key as Undo').toBe(`${keys[0]!.className} is-clear`)
    all.dispatchEvent(new (all.ownerDocument.defaultView as unknown as typeof globalThis).Event('click', { bubbles: true }))
    expect(run).toHaveBeenCalledTimes(1)
  })
  it('draws it before Undo at a row\'s end, so Undo keeps the place it has at the edge', async () => {
    const el = await label({ place: 'end', undo: () => {}, clear: { n: 1, run } })
    expect(Array.from(el.querySelectorAll('button')).map((k) => k.textContent)).toEqual([CLEAR_ALL_WORD, UNDO_WORD])
    expect(el.querySelector('[data-testid="thread-ack-stay-clear"]')!.getAttribute('aria-label')).toBe(clearAllName(1))
    expect(clearAllName(1).startsWith(CLEAR_ALL_WORD), 'for one card too').toBe(true)
  })
  it('draws it on a label with no Undo too, and none without a clear', async () => {
    const alone = await label({ place: 'start', clear: { n: 2, run } })
    expect(Array.from(alone.querySelectorAll('button')).map((k) => k.textContent)).toEqual([CLEAR_ALL_WORD])
    const none = await label({ place: 'start', undo: () => {}, clear: null })
    expect(Array.from(none.querySelectorAll('button')).map((k) => k.textContent)).toEqual([UNDO_WORD])
  })
})
