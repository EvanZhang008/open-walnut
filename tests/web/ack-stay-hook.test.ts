/**
 * A list's hold of the cards he acknowledges (web/src/components/org/useAckStay.tsx, experiment
 * threads_ack_stays), with real React on a DOM and the timer on fake clocks: the server hears the
 * Acknowledge at once and the card is never taken away in his frame, the greyed card is drawn from
 * its row at his click, each card leaves one minute after its own last press and a press on another card
 * changes nothing of it, news takes one card out without moving the others' end, a refused write brings
 * the card back, unmounting or another node drops every greyed card,
 * a hidden tab or a sleep past the end lets them go at once with no motion when the page is shown,
 * two lists on one page keep a clock each, his words from a box's own field grey that box and never
 * the card whole (from its last box the card keeps its place until its minute is over), and with the switch
 * off the list's own state is passed on untouched. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

let flagOn = true
vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays' && flagOn, experimentalOn: () => false }))

const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { ACK_STAY_MS } = await import('../../web/src/components/org/ack-stay')
const { releasedAt, releasedBoxAt } = await import('../../web/src/components/org/ack-stay-release')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread

const T0 = Date.parse('2026-12-06T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
function row(id: string, title: string): Thread {
  return {
    id, title, state: 'answered', createdAt: iso(-30), updatedAt: iso(-5),
    messages: [{ id: `tm-${id.slice(3)}`, at: iso(-10), text: `How is the ${title}?`, via: 'chat', answer: { text: `The ${title} is fine.`, at: iso(-5) } }],
  } as unknown as Thread
}
const acked = (t: Thread): Thread => ({ ...t, closed: { how: 'acked', at: iso(1), by: 'human' }, updatedAt: iso(1) })
const ACK = { close: 'acked' as const }

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
let host: HTMLElement
let out: { state: State } | null = null
let ok = true
const update = vi.fn(async () => ok)
const heard = vi.fn()

function Harness({ given, node }: { given: State; node: string }) {
  const list = useAckStay(given, node)
  out = list
  return list.provide(createElement('div', null)) as never
}
const stateOf = (threads: Thread[]): State => ({ threads, error: null, update, split: async () => true, heard }) as unknown as State
async function draw(threads: Thread[], node = 'node-garden'): Promise<State> {
  const given = stateOf(threads)
  await act(async () => { root!.render(createElement(Harness, { given, node })) })
  return given
}
const drawn = (id: string) => out!.state.threads!.find((t) => t.id === id)!
async function ackOn(id: string) { await act(async () => { await out!.state.update(id, ACK, 'card-1') }) }
async function advance(ms: number) { await act(async () => { vi.advanceTimersByTime(ms) }) }

const BEANS = row('th-beans0000001', 'bean poles')
const SHED = row('th-shed00000001', 'shed roof')
const GATE = row('th-gate00000001', 'garden gate')

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
})
beforeEach(() => {
  vi.useFakeTimers({ now: T0 })
  flagOn = true
  ok = true
  update.mockClear()
  heard.mockClear()
  host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
/** The page hidden or shown, as a browser tells it (visibilityState, then visibilitychange). */
async function pageShown(shown: boolean) {
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (shown ? 'visible' : 'hidden') })
  await act(async () => { document.dispatchEvent(new window.Event('visibilitychange')) })
}

afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'visible' })
  vi.useRealTimers()
  document.body.innerHTML = ''
})

describe('switch off', () => {
  it('passes the list\'s own state on untouched, the card he acted on named as before', async () => {
    flagOn = false
    const given = await draw([BEANS, SHED])
    expect(out!.state).toBe(given)
    await ackOn(BEANS.id)
    expect(update).toHaveBeenCalledWith(BEANS.id, ACK, 'card-1')
  })
})

describe('switch on', () => {
  it('hears the Acknowledge at once and draws the card from its row at his click, never taken away in his frame', async () => {
    await draw([BEANS, SHED])
    await ackOn(BEANS.id)
    expect(update).toHaveBeenCalledTimes(1)
    // Its card is not passed on; the write is asked for the server's record of the press (its Undo, filedPress).
    expect(update).toHaveBeenCalledWith(BEANS.id, ACK, undefined, expect.objectContaining({ saved: expect.any(Function) }))
    await draw([acked(BEANS), SHED])
    expect(drawn(BEANS.id)).toBe(BEANS)
  })
  it('a Snooze is not held: it goes as before', async () => {
    await draw([BEANS])
    await act(async () => { await out!.state.update(BEANS.id, { snooze: iso(60) }, 'card-1') })
    expect(update).toHaveBeenCalledWith(BEANS.id, { snooze: iso(60) }, 'card-1', undefined)
  })
  it('the timer lets the card go at its end, and not before, telling the close motion first', async () => {
    await draw([GATE, SHED])
    await ackOn(GATE.id)
    await draw([acked(GATE), SHED])
    await advance(ACK_STAY_MS - 1)
    expect(drawn(GATE.id)).toBe(GATE)
    expect(releasedAt([GATE.id])).toBeNull()
    await advance(1)
    expect(releasedAt([GATE.id])).not.toBeNull()
    expect(drawn(GATE.id).closed).toBeTruthy()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('a second card acknowledged at 50 s leaves the first its own end, and goes at its own', async () => {
    await draw([BEANS, SHED])
    await ackOn(BEANS.id)
    await advance(50_000)
    await ackOn(SHED.id)
    await draw([acked(BEANS), acked(SHED)])
    await advance(ACK_STAY_MS - 50_000 - 1)
    expect(drawn(BEANS.id)).toBe(BEANS)
    await advance(1)
    expect(drawn(BEANS.id).closed).toBeTruthy()
    expect(drawn(SHED.id), 'its own minute runs on').toBe(SHED)
    await advance(50_000 - 1)
    expect(drawn(SHED.id)).toBe(SHED)
    await advance(1)
    expect(drawn(SHED.id).closed).toBeTruthy()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('news takes one card out, the other keeps its end', async () => {
    await draw([BEANS, SHED])
    await ackOn(BEANS.id)
    await ackOn(SHED.id)
    await draw([acked(BEANS), acked(SHED)])
    const news = { ...acked(BEANS), messages: [...BEANS.messages, { id: 'tm-beans0000002', at: iso(2), text: 'And the twine?', via: 'chat', answer: { text: 'Tied twice.', at: iso(2) } }] } as Thread
    await draw([news, acked(SHED)])
    expect(drawn(BEANS.id)).toBe(news)
    expect(drawn(SHED.id)).toBe(SHED)
    await advance(ACK_STAY_MS)
    expect(drawn(SHED.id).closed).toBeTruthy()
  })
  it('a refused write brings the card back as the list holds it', async () => {
    await draw([BEANS])
    ok = false
    await ackOn(BEANS.id)
    await draw([acked(BEANS)])
    expect(drawn(BEANS.id).closed).toBeTruthy()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('unmounting drops every greyed card and its timer', async () => {
    await draw([BEANS])
    await ackOn(BEANS.id)
    expect(vi.getTimerCount()).toBeGreaterThan(0)
    await act(async () => { root!.unmount() })
    root = null
    expect(vi.getTimerCount()).toBe(0)
  })
  it('another node shown in the list starts with none greyed', async () => {
    await draw([BEANS])
    await ackOn(BEANS.id)
    await draw([acked(BEANS)], 'node-orchard')
    expect(drawn(BEANS.id).closed).toBeTruthy()
  })
  it('a refused write on another card changes nothing of the first one\'s end', async () => {
    await draw([BEANS, SHED])
    await ackOn(BEANS.id)
    await advance(20_000)
    ok = false
    await ackOn(SHED.id)
    await draw([acked(BEANS), SHED])
    expect(drawn(SHED.id)).toBe(SHED)
    await advance(ACK_STAY_MS - 20_000 - 1)
    expect(drawn(BEANS.id)).toBe(BEANS)
    await advance(1)
    expect(drawn(BEANS.id).closed, 'gone at the end of its own press').toBeTruthy()
  })
})

describe('a hidden tab or a sleep', () => {
  // Their own rows: the close motion's note of a release is kept by thread id (ack-stay-release.ts).
  const BED = row('th-bed000000001', 'seed bed')
  const HOSE = row('th-hose00000001', 'hose reel')
  const POT = row('th-pot000000001', 'pot shelf')
  it('hidden past the end, then shown: the greyed cards go at once, with no motion', async () => {
    await draw([BED, SHED])
    await ackOn(BED.id)
    await draw([acked(BED), SHED])
    await pageShown(false)
    // The clock moves past the end and its timeout never ran (a sleep, a throttled tab).
    vi.setSystemTime(T0 + ACK_STAY_MS + 90_000)
    expect(drawn(BED.id)).toBe(BED)
    await pageShown(true)
    expect(drawn(BED.id).closed).toBeTruthy()
    expect(releasedAt([BED.id]), 'told as let go, so it gets no leaving line').not.toBeNull()
    expect(vi.getTimerCount()).toBe(0)
  })
  it('its timeout firing while the page is hidden lets them go', async () => {
    await draw([HOSE])
    await ackOn(HOSE.id)
    await draw([acked(HOSE)])
    await pageShown(false)
    await advance(ACK_STAY_MS)
    expect(drawn(HOSE.id).closed).toBeTruthy()
    expect(releasedAt([HOSE.id])).not.toBeNull()
  })
  it('shown again before the end: it waits for the rest only', async () => {
    await draw([POT])
    await ackOn(POT.id)
    await draw([acked(POT)])
    await pageShown(false)
    vi.setSystemTime(T0 + ACK_STAY_MS - 30_000)
    await pageShown(true)
    expect(drawn(POT.id)).toBe(POT)
    await advance(30_000 - 1)
    expect(drawn(POT.id)).toBe(POT)
    await advance(1)
    expect(drawn(POT.id).closed).toBeTruthy()
    expect(releasedAt([POT.id])).not.toBeNull()
  })
})

describe('a box he acknowledges while its card stays', () => {
  const PLOT = { ...row('th-plot00000001', 'herb plot'), messages: [
    { id: 'tm-plot0000001', at: iso(-20), text: 'Is the basil up?', via: 'chat', answer: { text: 'It is up.', at: iso(-8) } },
    { id: 'tm-plot0000002', at: iso(-12), text: 'And the thyme?', via: 'chat', answer: { text: 'Not yet.', at: iso(-4) } },
  ] } as unknown as Thread
  const BOX1 = { ack_answers: [{ id: 'tm-plot0000001', at: iso(-8) }] }
  const BOX2 = { ack_answers: [{ id: 'tm-plot0000002', at: iso(-4) }] }
  // The list as the server files box 1 read (core/org/thread-answer-ack.ts: readAt on its message).
  const read1 = { ...PLOT, messages: PLOT.messages.map((m, i) => (i === 0 ? { ...m, readAt: iso(0) } : m)) } as Thread
  it('hears it at once, the card drawn as it stood (its box greyed in it) until its minute is over, which lets the box go', async () => {
    await draw([PLOT])
    await act(async () => { await out!.state.update(PLOT.id, BOX1, 'card-1') })
    // Never taken away in his frame (no card); told the row the server files (boxPressMoved).
    expect(update).toHaveBeenCalledWith(PLOT.id, BOX1, undefined, expect.objectContaining({ saved: expect.any(Function) }))
    await draw([read1])
    expect(drawn(PLOT.id)).toEqual(PLOT)
    await advance(ACK_STAY_MS - 1)
    expect(drawn(PLOT.id)).toEqual(PLOT)
    await advance(1)
    expect(drawn(PLOT.id)).toBe(read1)
    expect(releasedBoxAt(PLOT.id, 'tm-plot0000001'), 'the close motion is told the box goes').not.toBeNull()
  })
  it('a box press the server files as taking the card from its group greys the card whole, drawn as at the press, until its minute is over', async () => {
    await draw([PLOT])
    // The server read both (a reply shared them) and filed the card as his Acknowledge: closed.
    const filed = acked({ ...PLOT, messages: PLOT.messages.map((m) => ({ ...m, readAt: iso(0) })) } as Thread)
    update.mockImplementationOnce(async (...a: unknown[]) => { (a[3] as { saved?: (t: Thread) => void } | undefined)?.saved?.(filed); return true })
    await act(async () => { await out!.state.update(PLOT.id, BOX1, 'card-1') })
    await draw([filed])
    const greyed = (out as unknown as { greyed: import('../../web/src/components/org/ack-stay').AckStays }).greyed
    expect(greyed.stays.get(PLOT.id)?.whole, 'greyed whole, not one box').toBe(true)
    expect(drawn(PLOT.id)).toBe(PLOT)
    await advance(ACK_STAY_MS - 1)
    expect(drawn(PLOT.id)).toBe(PLOT)
    await advance(1)
    expect(drawn(PLOT.id)).toBe(filed)
    expect(releasedAt([PLOT.id]), 'it leaves at its end').not.toBeNull()
  })
  it('a box press the server files as moving the card with an answer still unread on it keeps the card live in its place', async () => {
    await draw([PLOT])
    const moved = { ...read1, state: 'working', updatedAt: iso(0) } as Thread
    update.mockImplementationOnce(async (...a: unknown[]) => { (a[3] as { saved?: (t: Thread) => void } | undefined)?.saved?.(moved); return true })
    await act(async () => { await out!.state.update(PLOT.id, BOX1, 'card-1') })
    await draw([moved])
    const greyed = (out as unknown as { greyed: import('../../web/src/components/org/ack-stay').AckStays }).greyed
    expect(greyed.stays.get(PLOT.id)?.whole).toBe(false)
    expect(greyed.stays.get(PLOT.id)?.kept, 'kept in the place it had').toBe(true)
    expect(drawn(PLOT.id).state, 'drawn where it stood').toBe(PLOT.state)
  })
  it('its second box, pressed later, starts the minute of the card again', async () => {
    await draw([PLOT])
    await act(async () => { await out!.state.update(PLOT.id, BOX1, 'card-1') })
    await draw([read1])
    await advance(50_000)
    await act(async () => { await out!.state.update(PLOT.id, BOX2, 'card-1') })
    await advance(ACK_STAY_MS - 1)
    expect(drawn(PLOT.id)).toEqual(PLOT)
    await advance(1)
    expect(drawn(PLOT.id)).not.toEqual(PLOT)
  })
  it('his press on the last box, the first read on the list already, greys the card whole', async () => {
    await draw([PLOT])
    await act(async () => { await out!.state.update(PLOT.id, BOX1, 'card-1') })
    await draw([read1])
    await act(async () => { await out!.state.update(PLOT.id, BOX2, 'card-1') })
    const greyed = (out as unknown as { greyed: import('../../web/src/components/org/ack-stay').AckStays }).greyed
    expect(greyed.stays.get(PLOT.id)?.whole, 'one greyed card').toBe(true)
  })
  it('his press on the last box before the list shows the first one read still greys the card whole', async () => {
    await draw([PLOT])
    await act(async () => { await out!.state.update(PLOT.id, BOX1, 'card-1') })
    await act(async () => { await out!.state.update(PLOT.id, BOX2, 'card-1') })
    const greyed = (out as unknown as { greyed: import('../../web/src/components/org/ack-stay').AckStays }).greyed
    expect(greyed.stays.get(PLOT.id)?.whole, 'one greyed card, not two greyed boxes').toBe(true)
  })
  it('a box press the server took reading nothing (read already) keeps its box greyed with an Undo of the page\'s own', async () => {
    await draw([PLOT])
    // Taken, nothing read: the answer named back as read already, the row as it was, no record of the press.
    update.mockImplementationOnce(async (...a: unknown[]) => {
      const o = a[3] as { skipped?: (s: Array<{ id: string; code: string }>) => void; saved?: (t: Thread) => void } | undefined
      o?.skipped?.([{ id: 'tm-plot0000001', code: 'already_read' }])
      o?.saved?.(PLOT)
      return true
    })
    await act(async () => { await out!.state.update(PLOT.id, BOX1, 'card-1', { box: 'tm-plot0000001' }) })
    const { boxGreyed, undoOf } = await import('../../web/src/components/org/ack-stay')
    const greyed = (out as unknown as { greyed: import('../../web/src/components/org/ack-stay').AckStays }).greyed
    expect(boxGreyed(greyed, PLOT.id, 'tm-plot0000001')).toBe(true)
    expect(undoOf(greyed, PLOT.id, 'tm-plot0000001'), 'its Undo, recorded on the page').toMatchObject({ boxes: ['tm-plot0000001'], local: true })
  })
  it('a refused box press brings the card back as the list holds it', async () => {
    await draw([PLOT])
    ok = false
    await act(async () => { await out!.state.update(PLOT.id, BOX1, 'card-1') })
    await draw([read1])
    expect(drawn(PLOT.id)).toBe(read1)
  })
  it('the keyboard goes on to the card\'s other box with an Acknowledge, and never on to the next card', async () => {
    const list = document.createElement('ul')
    list.setAttribute('data-testid', 'org-threads')
    list.innerHTML = `<li data-testid="org-thread" data-thread-id="${PLOT.id}">`
      + '<button data-testid="org-thread-head"></button>'
      + '<ol><li data-entry="a" data-ack-id="tm-plot0000001"><button data-testid="org-thread-entry-ack"></button></li>'
      + '<li data-entry="b" data-ack-id="tm-plot0000002"><button data-testid="org-thread-entry-ack"></button></li></ol></li>'
      + `<li data-testid="org-thread" data-thread-id="${SHED.id}"><button data-testid="org-thread-head"></button></li>`
    document.body.appendChild(list)
    const [key1, key2] = Array.from(list.querySelectorAll<HTMLElement>('[data-testid="org-thread-entry-ack"]'))
    const nextHead = list.querySelector<HTMLElement>(`[data-thread-id="${SHED.id}"] [data-testid="org-thread-head"]`)!
    const focused = vi.fn()
    key2!.focus = () => focused('box 2')
    nextHead.focus = () => focused('next card')
    let active: Element = key1!
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => active })
    await draw([PLOT, SHED])
    await act(async () => { await out!.state.update(PLOT.id, BOX1, 'card-1') })
    expect(focused).toHaveBeenLastCalledWith('box 2')
    // Box 2 pressed with box 1 greyed: no live box is left. The focus stays in the card he greyed, never on to
    // the next card's head (2026-12-24: a second Enter there opened a card far below and took the view to it).
    list.querySelector('[data-ack-id="tm-plot0000001"]')!.setAttribute('data-ack-stay-box', '')
    active = key2!
    await draw([read1, SHED])
    await act(async () => { await out!.state.update(PLOT.id, BOX2, 'card-1') })
    expect(focused).not.toHaveBeenCalledWith('next card')
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => document.body })
  })
  it('a quiet seen write is no press of his: nothing stays', async () => {
    await draw([PLOT])
    await act(async () => { await out!.state.update(PLOT.id, BOX1, undefined, { quiet: true }) })
    await draw([read1])
    expect(drawn(PLOT.id)).toBe(read1)
  })
})

// 2026-12-07 (found by the phone port): his words from the card's last unread box greyed the card
// whole "Acknowledged" and froze it, his new question nowhere on it.
describe('his words from a box\'s own field (threads_box_input)', () => {
  const PLOT = { ...row('th-plot00000001', 'herb plot'), messages: [
    { id: 'tm-plot0000001', at: iso(-20), text: 'Is the basil up?', via: 'chat', answer: { text: 'It is up.', at: iso(-8) } },
    { id: 'tm-plot0000002', at: iso(-12), text: 'And the thyme?', via: 'chat', answer: { text: 'Not yet.', at: iso(-4) } },
  ] } as unknown as Thread
  const read1 = { ...PLOT, messages: PLOT.messages.map((m, i) => (i === 0 ? { ...m, readAt: iso(0) } : m)) } as Thread
  const BOX2 = { re: 'tm-plot0000002', seen: { id: 'tm-plot0000002', at: iso(-4) } }
  // As the server files his words from box 2: that box read, his question last, the node's turn.
  const filed = { ...read1, state: 'working', updatedAt: iso(1), messages: [...read1.messages.map((m, i) => (i === 1 ? { ...m, readAt: iso(1) } : m)), { id: 'tm-plot0000003', at: iso(1), text: 'Is the mint up too?', via: 'follow-up', re: 'tm-plot0000002', inBox: true, notLive: true, readsNothing: true }] } as unknown as Thread
  const greyed = () => (out as unknown as { greyed: import('../../web/src/components/org/ack-stay').AckStays }).greyed
  const words = async () => { await act(async () => { out!.state.heard(PLOT.id, undefined, 'Is the mint up too?', BOX2) }) }

  it('from the last unread box: never greyed whole; its box greys "Replied", the card in its place drawn live, and the timer lets it go', async () => {
    await draw([read1])
    await words()
    expect(heard).toHaveBeenCalledWith(PLOT.id, undefined, 'Is the mint up too?', BOX2, undefined)
    const s = greyed().stays.get(PLOT.id)!
    expect(s.whole, 'never the card greyed whole').toBe(false)
    expect(s.kept, 'kept in its place').toBe(true)
    expect([...s.followed!]).toEqual(['tm-plot0000002'])
    await draw([filed])
    // His question drawn at once (main's rule; the task owner's decision 2026-12-13 took back the
    // 2026-12-10 hold); the card's place (its state) and its greyed box as at his press.
    expect(drawn(PLOT.id).messages.at(-1)!.text).toBe('Is the mint up too?')
    expect(drawn(PLOT.id).state).toBe('answered')
    expect(drawn(PLOT.id).messages[1]!.readAt).toBeUndefined()
    await advance(ACK_STAY_MS - 1)
    expect(drawn(PLOT.id).state).toBe('answered')
    await advance(1)
    expect(drawn(PLOT.id)).toBe(filed)
    expect(releasedAt([PLOT.id]), 'the close motion is told the card leaves its place').not.toBeNull()
    expect(releasedBoxAt(PLOT.id, 'tm-plot0000002')).not.toBeNull()
  })
  it('from the last box with the other greyed by its Acknowledge a moment before: that one stays "Acknowledged", this one "Replied", the card not greyed whole', async () => {
    await draw([PLOT])
    await act(async () => { await out!.state.update(PLOT.id, { ack_answers: [{ id: 'tm-plot0000001', at: iso(-8) }] }, 'card-1') })
    await words()
    const s = greyed().stays.get(PLOT.id)!
    expect(s.whole).toBe(false)
    expect(s.kept).toBe(true)
    expect([...s.boxes].sort()).toEqual(['tm-plot0000001', 'tm-plot0000002'])
    expect([...s.followed!]).toEqual(['tm-plot0000002'])
  })
  it('from a box with another still unread: that box greys, the card is not held in its place', async () => {
    await draw([PLOT])
    await act(async () => { out!.state.heard(PLOT.id, undefined, 'And the sage?', { re: 'tm-plot0000001', seen: { id: 'tm-plot0000001', at: iso(-8) } }) })
    const s = greyed().stays.get(PLOT.id)!
    expect(s.whole).toBe(false)
    expect(s.kept).toBeUndefined()
  })
  it('words with no box, or from a box that drew no Acknowledge (his words join its waiting question): nothing stays', async () => {
    await draw([PLOT])
    await act(async () => { out!.state.heard(PLOT.id, undefined, 'Thanks') })
    await act(async () => { out!.state.heard(PLOT.id, undefined, 'And the dill?', { re: 'tm-plot0000002', seen: null }) })
    expect(greyed().stays.size).toBe(0)
  })
})

describe('two lists on one page', () => {
  const lists = new Map<string, { state: State }>()
  function One({ given, node }: { given: State; node: string }) {
    const list = useAckStay(given, node)
    lists.set(node, list)
    return list.provide(createElement('div', null)) as never
  }
  const rows = (node: string) => lists.get(node)!.state.threads!
  it('keep a clock each: an Acknowledge in one starts neither the other\'s nor ends it', async () => {
    const draw2 = async (a: Thread[], b: Thread[]) => {
      await act(async () => { root!.render(createElement('div', null, createElement(One, { given: stateOf(a), node: 'node-beds' }), createElement(One, { given: stateOf(b), node: 'node-orchard' }))) })
    }
    await draw2([BEANS], [GATE])
    await act(async () => { await lists.get('node-beds')!.state.update(BEANS.id, ACK, 'card-1') })
    await advance(20_000)
    await act(async () => { await lists.get('node-orchard')!.state.update(GATE.id, ACK, 'card-2') })
    await draw2([acked(BEANS)], [acked(GATE)])
    await advance(ACK_STAY_MS - 20_000)
    expect(rows('node-beds')[0]!.closed, 'the first list goes at its own end').toBeTruthy()
    expect(rows('node-orchard')[0], 'the other is still greyed').toBe(GATE)
    await advance(20_000)
    expect(rows('node-orchard')[0]!.closed).toBeTruthy()
  })
})

