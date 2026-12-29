/**
 * His Clear all lets go a card whose write is still on its way to the server only once it is answered (experiment
 * threads_ack_clear: web/src/components/org/ack-stay-draw.ts clearPast, stay-clear-all.ts `sending`), and
 * the focus after it never lands on a card that leaves in it (ack-stay-focus.ts clearFocusOf):
 *  - the model: with nothing out, a clear is the timer's release; a card named out and a press on a
 *    last box not answered (`pending`) keep their stays, the list's timer and their presses' ends;
 *  - the hook, with real React on a DOM and fake clocks: an Undo in flight (the card is not told to
 *    the close motion, then comes back live once the server answers; on the Threads list it keeps its
 *    grey till then, on the old cards it is live at once); a press in flight that then
 *    fails (still greyed after the clear, then live again as without the key); a press made in the
 *    same frame as the click (it stays greyed, its write answered);
 *  - the focus: the card he pressed in when it stays, else the next one that stays, else the last
 *    before, else the list's first group head; never a card that leaves, never a copy.
 * Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act, useContext } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/hooks/useExperimental', () => ({
  useExperimentalFlags: () => ({}),
  useExperimental: (id: string) => id === 'threads_ack_stays' || id === 'threads_ack_clear',
  experimentalOn: () => false,
}))

const { ACK_STAY_MS, NO_STAYS, cardGreyed, pressKey, stayAcked, stayBoxes, stayLastBox } = await import('../../web/src/components/org/ack-stay')
const { clearPast, releaseAll } = await import('../../web/src/components/org/ack-stay-draw')
const { releasedAt } = await import('../../web/src/components/org/ack-stay-release')
const { AckUndoContext, useAckStay, useStayClear } = await import('../../web/src/components/org/useAckStay')
const { useListClear } = await import('../../web/src/components/org/stay-clear-all')
const { clearFocusOf } = await import('../../web/src/components/org/ack-stay-focus')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread
type Clear = import('../../web/src/components/org/ack-stay-release').StayClear
type All = import('../../web/src/components/org/stay-clear-all').ListClear
type Stays = import('../../web/src/components/org/ack-stay').AckStays
type AckStayOpts = import('../../web/src/components/org/useAckStay').AckStayOpts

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
const MOSS = row('th-moss00000001', 'moss on the path')

describe('the model: a clear keeps what is still out', () => {
  it('with nothing out it is the timer\'s release', () => {
    let m = stayAcked(NO_STAYS, BEANS, T0)
    m = stayBoxes(m, SHED, ['tm-shed00000001'], T0 + 1)
    const all = releaseAll(m)
    expect(clearPast(m, new Set())).toEqual(all)
  })
  it('a card named out and a press on a last box not answered keep their stays, the timer and their presses\' ends', () => {
    let m = stayAcked(NO_STAYS, BEANS, T0)
    m = stayAcked(m, SHED, T0 + 1)
    m = stayLastBox(m, GATE, 'tm-gate00000001', T0 + 2)
    m = stayAcked(m, PEAS, T0 + 3)
    const c = clearPast(m, new Set([SHED.id]))
    expect(c.ids, 'only what is not out is told to the close motion').toEqual([BEANS.id, PEAS.id])
    expect(c.boxes).toEqual([])
    expect([...c.next.stays.keys()]).toEqual([SHED.id, GATE.id])
    expect(c.next.stays.get(SHED.id)).toBe(m.stays.get(SHED.id))
    expect(c.next.deadline, 'the list keeps its timer for them').toBe(m.deadline)
    expect([...c.next.presses.keys()].sort()).toEqual([pressKey(SHED.id), pressKey(GATE.id, ['tm-gate00000001'])].sort())
  })
})

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement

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
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('the hook: Hide all while a write is out', () => {
  /** Writes the page holds until the test answers them; every other write is answered at once. */
  const held: Array<{ id: string; patch: Record<string, unknown>; answer: (ok: boolean) => void }> = []
  let holdWrites = (_patch: Record<string, unknown>) => false
  const update = vi.fn((id: string, patch: Record<string, unknown>, _card?: string, opts?: { saved?: (t: Thread | undefined) => void }) => {
    // The server's record of a card's own press, what its Undo names.
    if (patch.close === 'acked') opts?.saved?.({ ...rows.find((t) => t.id === id)!, ackUndo: [{ at: iso(1), boxes: [] }] } as unknown as Thread)
    if (!holdWrites(patch)) return Promise.resolve(true)
    return new Promise<boolean>((answer) => { held.push({ id, patch, answer }) })
  })
  const rows = [BEANS, SHED, GATE, PEAS, HEDGE, MOSS]
  const given = { threads: rows, error: null, update, split: async () => true, heard: vi.fn() } as unknown as State
  let list: { state: State; greyed: Stays; clear: Clear | null; all: All | null; undo: ((id: string) => void) | null } = { state: given, greyed: NO_STAYS, clear: null, all: null, undo: null }
  function Probe() {
    list.clear = useStayClear()
    list.all = useListClear()
    list.undo = useContext(AckUndoContext)
    return null
  }
  // The list's options (none: a list that holds only his Acknowledge).
  let opts: AckStayOpts | undefined
  function One() {
    const l = useAckStay(given, 'node-beds', opts)
    list = { state: l.state, greyed: l.greyed, clear: null, all: null, undo: null }
    return l.provide(createElement(Probe)) as never
  }
  const ACK = { close: 'acked' as const }
  async function draw() { await act(async () => { root!.render(createElement(One)) }) }
  async function ack(id: string) { await act(async () => { await list.state.update(id, ACK, 'card-1') }) }
  beforeEach(() => { held.length = 0; holdWrites = () => false; update.mockClear(); opts = undefined })

  it('an Undo in flight: the card is not let go, then comes back live once the server answers, with no leave told', async () => {
    await draw()
    await ack(BEANS.id)
    await ack(SHED.id)
    holdWrites = (patch) => 'unack' in patch
    await act(async () => { list.undo!(BEANS.id) })
    expect(held.map((w) => w.id), 'his Undo is on its way').toEqual([BEANS.id])
    await act(async () => { list.clear!.run() })
    expect(releasedAt([SHED.id]), 'the other leaves, told to the close motion').not.toBeNull()
    expect(releasedAt([BEANS.id]), 'the card he took back is not played leaving').toBeNull()
    expect(cardGreyed(list.greyed, BEANS.id), 'it keeps its stay until the answer').toBe(true)
    expect(cardGreyed(list.greyed, SHED.id)).toBe(false)
    await act(async () => { held[0]!.answer(true) })
    expect(list.greyed.stays.has(BEANS.id), 'the Undo answered: live again in its place').toBe(false)
    expect(releasedAt([BEANS.id])).toBeNull()
    expect(list.state.threads).toEqual(rows)
  })

  // Round 2's live Undo (undoAtOnce) reached the Threads list too and ended this grey at once (thread-ack-stays.spec.ts
  // "Clear all while his Undo is on its way" red): it is the old cards' alone (useAckStay `liveUndo`).
  it('an Undo in flight on the Threads list (every press held): its grey kept through the clear, live in place once answered', async () => {
    opts = { every: true, placeTillInput: true, seen: () => true }
    await draw()
    await ack(BEANS.id)
    await ack(SHED.id)
    holdWrites = (patch) => 'unack' in patch
    await act(async () => { list.undo!(BEANS.id) })
    expect(held.map((w) => w.id), 'his Undo is on its way').toEqual([BEANS.id])
    expect(cardGreyed(list.greyed, BEANS.id), 'its grey kept while the Undo is out').toBe(true)
    await act(async () => { list.clear!.run() })
    expect(releasedAt([SHED.id])).not.toBeNull()
    expect(releasedAt([BEANS.id]), 'the card he took back is not played leaving').toBeNull()
    expect(cardGreyed(list.greyed, BEANS.id), 'still greyed after the clear').toBe(true)
    await act(async () => { held[0]!.answer(true) })
    expect(cardGreyed(list.greyed, BEANS.id), 'answered: live again').toBe(false)
    expect(list.greyed.stays.has(BEANS.id), 'in its place').toBe(true)
    expect(releasedAt([BEANS.id])).toBeNull()
  })

  it('an Undo in flight on the old cards (liveUndo): live at once, kept in its place through the clear, never played leaving', async () => {
    opts = { every: true, seen: () => false, folds: true, liveUndo: true }
    await draw()
    await ack(BEANS.id)
    await ack(SHED.id)
    holdWrites = (patch) => 'unack' in patch
    await act(async () => { list.undo!(BEANS.id) })
    expect(held.map((w) => w.id)).toEqual([BEANS.id])
    expect(cardGreyed(list.greyed, BEANS.id), 'live at once, its write still out').toBe(false)
    expect(list.greyed.stays.get(BEANS.id)?.undoOut).toBe(true)
    expect(list.clear?.n, 'Hide all names only the card still greyed').toBe(1)
    await act(async () => { list.clear!.run() })
    expect(releasedAt([SHED.id])).not.toBeNull()
    expect(releasedAt([BEANS.id])).toBeNull()
    expect(list.greyed.stays.has(BEANS.id), 'its place kept while the Undo is out').toBe(true)
    await act(async () => { held[0]!.answer(true) })
    expect(cardGreyed(list.greyed, BEANS.id)).toBe(false)
    expect(list.greyed.stays.get(BEANS.id)?.undoOut).toBeUndefined()
    expect(releasedAt([BEANS.id])).toBeNull()
  })

  it('a press in flight that then fails: still greyed after the clear, then live again as without the key', async () => {
    await draw()
    await ack(HEDGE.id)
    holdWrites = (patch) => patch.close === 'acked'
    let wrote: Promise<boolean> | undefined
    await act(async () => { wrote = list.state.update(GATE.id, ACK, 'card-1') })
    expect(cardGreyed(list.greyed, GATE.id)).toBe(true)
    await act(async () => { list.clear!.run() })
    expect(releasedAt([HEDGE.id])).not.toBeNull()
    expect(releasedAt([GATE.id]), 'its write is out: not let go').toBeNull()
    expect(cardGreyed(list.greyed, GATE.id), 'still drawn greyed').toBe(true)
    expect(list.clear?.n, 'Hide all still names it').toBe(1)
    await act(async () => { held[0]!.answer(false); await wrote })
    expect(list.greyed.stays.has(GATE.id), 'refused: the card is back live, as today').toBe(false)
    expect(releasedAt([GATE.id])).toBeNull()
    expect(list.greyed).toBe(NO_STAYS)
  })

  it('a press in flight that is then taken: it goes the moment it is answered, and one Undo puts back all of that clear', async () => {
    await draw()
    await ack(HEDGE.id)
    holdWrites = (patch) => patch.close === 'acked'
    let wrote: Promise<boolean> | undefined
    await act(async () => { wrote = list.state.update(GATE.id, ACK, 'card-1') })
    await act(async () => { list.clear!.run() })
    expect(cardGreyed(list.greyed, GATE.id), 'not before the answer').toBe(true)
    await act(async () => { held[0]!.answer(true); await wrote })
    expect(releasedAt([GATE.id]), 'told to the close motion').not.toBeNull()
    expect(list.greyed, 'his press was not lost').toBe(NO_STAYS)
    expect(list.all!.back!.n).toBe(2)
    await act(async () => { list.all!.back!.run() })
    expect([HEDGE.id, GATE.id].every((id) => cardGreyed(list.greyed, id))).toBe(true)
  })

  it('pressed while the only greyed card is on its way: the same, with nothing let go at the press', async () => {
    await draw()
    holdWrites = (patch) => patch.close === 'acked'
    let wrote: Promise<boolean> | undefined
    await act(async () => { wrote = list.state.update(BEANS.id, ACK, 'card-1') })
    expect(list.all!.ready(), 'the menu says a press takes it').toBe(1)
    await act(async () => { list.clear!.run() })
    expect(cardGreyed(list.greyed, BEANS.id)).toBe(true)
    await act(async () => { held[0]!.answer(true); await wrote })
    expect(list.greyed).toBe(NO_STAYS)
  })

  it('a newer press of his on the card that waits keeps it', async () => {
    await draw()
    holdWrites = (patch) => patch.close === 'acked' || 'unack' in patch
    let wrote: Promise<boolean> | undefined
    await act(async () => { wrote = list.state.update(MOSS.id, ACK, 'card-1') })
    await act(async () => { list.clear!.run() })
    await act(async () => { void list.state.update(MOSS.id, { snooze: '' } as never, 'card-1') })
    await act(async () => { held[0]!.answer(true); await wrote })
    expect(cardGreyed(list.greyed, MOSS.id)).toBe(true)
  })

  it('a press made in the same frame as the click stays greyed, its write answered', async () => {
    await draw()
    await ack(MOSS.id)
    const clear = list.clear!
    await act(async () => {
      void list.state.update(PEAS.id, ACK, 'card-1')
      clear.run()
    })
    expect(releasedAt([MOSS.id])).not.toBeNull()
    expect(releasedAt([PEAS.id])).toBeNull()
    expect(cardGreyed(list.greyed, PEAS.id), 'his newer press keeps its stay').toBe(true)
    expect(list.greyed.deadline, 'and its timer').toBe(T0 + ACK_STAY_MS)
    // No clock takes it away where he has the key: it leaves at his next Clear all.
    await act(async () => { vi.advanceTimersByTime(ACK_STAY_MS + 50) })
    expect(cardGreyed(list.greyed, PEAS.id)).toBe(true)
    await act(async () => { list.clear!.run() })
    expect(list.greyed).toBe(NO_STAYS)
  })

  it('counts by box what a press folds: never the one his words are on, and every other one of that card', async () => {
    const DONE = 'data-done-open=""'
    const card = (id: string, entries: string[], field = '') => {
      const el = document.createElement('div')
      el.setAttribute('data-testid', 'org-thread')
      el.setAttribute('data-thread-id', id)
      el.innerHTML = `<ol>${entries.join('')}</ol><div><textarea>${field}</textarea></div>`
      document.body.appendChild(el)
    }
    const entry = (words = '', mark = DONE) => `<li data-testid="org-thread-entry" ${mark}>Done with<textarea>${words}</textarea></li>`
    await draw()
    const count = () => { const n = list.all!.ready(); document.body.querySelectorAll('[data-testid="org-thread"]').forEach((x) => x.remove()); return n }
    card(HEDGE.id, [entry()])
    expect(count(), 'read before, no words').toBe(1)
    card(HEDGE.id, [entry()], 'Plant it on Sunday')
    expect(count(), 'his words in the card\'s field are on its newest box').toBe(0)
    card(HEDGE.id, [entry(), entry()], 'Plant it on Sunday')
    expect(count(), 'the box before that one folds').toBe(1)
    card(HEDGE.id, [entry('And the gate?')])
    expect(count(), 'his words in the box').toBe(0)
    card(HEDGE.id, [entry(), entry('And the gate?'), entry()])
    expect(count(), 'the boxes beside it fold').toBe(1)
    card(HEDGE.id, [entry('And the gate?', 'data-done-in=""')])
    expect(count(), 'what he has handled in the box he writes in folds').toBe(1)
    card(HEDGE.id, [entry(), entry()])
    document.querySelector('[data-testid="org-thread"]')!.insertAdjacentHTML('beforeend', '<i class="mic-recording"></i>')
    expect(count(), 'he speaks in it: it is left as it is').toBe(0)
    // His press of now greyed two, and he writes in one: that one stays, and is not counted.
    card(BEANS.id, [entry()])
    card(SHED.id, [entry()], 'Plant it on Sunday')
    await ack(BEANS.id)
    await ack(SHED.id)
    expect(list.all!.ready()).toBe(1)
    await act(async () => { list.all!.run() })
    expect(cardGreyed(list.greyed, SHED.id)).toBe(true)
    expect(list.all!.back!.n).toBe(1)
  })
})

describe('the focus after a clear', () => {
  function listOf(ids: string[], copy?: string): HTMLElement {
    const list = document.createElement('div')
    list.setAttribute('data-testid', 'org-threads')
    list.innerHTML = `<div data-testid="org-thread-group"><button data-testid="org-thread-group-head">Known</button>${ids.map((id) => `<div data-testid="org-thread" data-thread-id="${id}"${id === copy ? ' data-copy=""' : ''}><button data-testid="org-thread-head">${id}</button></div>`).join('')}</div>`
    document.body.appendChild(list)
    return list
  }
  const card = (list: HTMLElement, id: string) => list.querySelector<HTMLElement>(`[data-thread-id="${id}"]:not([data-copy])`)!
  const headOf = (el: HTMLElement | null) => el?.closest<HTMLElement>('[data-thread-id]')?.dataset.threadId ?? el?.dataset.testid
  it('the card he pressed in when only its box leaves', () => {
    const list = listOf(['a', 'b', 'c'])
    expect(headOf(clearFocusOf(card(list, 'b'), list, new Set(['a'])))).toBe('b')
  })
  it('else the next card that stays, past every one that leaves and a copy', () => {
    const list = listOf(['a', 'b', 'c', 'c2', 'd'], 'c2')
    expect(headOf(clearFocusOf(card(list, 'a'), list, new Set(['a', 'b', 'c'])))).toBe('d')
  })
  it('else the last one before it, else the list\'s first group head', () => {
    const list = listOf(['a', 'b', 'c'])
    expect(headOf(clearFocusOf(card(list, 'b'), list, new Set(['b', 'c'])))).toBe('a')
    expect(headOf(clearFocusOf(card(list, 'b'), list, new Set(['a', 'b', 'c'])))).toBe('org-thread-group-head')
  })
})
