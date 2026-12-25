/**
 * A greyed card he is writing in keeps its stay past the list's timer (experiment threads_ack_stays;
 * web/src/components/org/useAckStay.tsx letGo, stay-writing.ts; 2026-12-18 review r2, finding 2). After his
 * Acknowledge or Follow up the greyed card keeps a usable reply field (the task owner, 2026-12-18). Before:
 * at the timer's end the card left for its group while he typed in it, his focus dropped to the page. Now
 * while its field has the focus or words not sent the timer leaves it; his leaving the field empty, or his
 * next input elsewhere in the list, lets it go; an input inside it never does. A card he is not writing in
 * leaves at the timer as before. Real React on a DOM; frames run by hand. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { createElement as h, act } from '../../web/node_modules/react/index.js'
import { createRoot } from '../../web/node_modules/react-dom/client.js'

vi.mock('../../web/src/hooks/useExperimental', () => ({ useExperimentalFlags: () => ({}), useExperimental: (id: string) => id === 'threads_ack_stays', experimentalOn: () => false }))
vi.mock('../../web/src/hooks/useSessionStatus', () => ({ useSessionStatusOf: (_sid: unknown, select: (s: unknown) => unknown) => select(null) }))
vi.mock('../../web/src/hooks/useWebSocket', () => ({ useEvent: () => {} }))
vi.mock('../../web/src/api/org-threads', () => ({ fetchOrgThread: async () => null }))

const { useAckStay } = await import('../../web/src/components/org/useAckStay')
const { ACK_STAY_MS, cardGreyed } = await import('../../web/src/components/org/ack-stay')
const { cardsWriting, writingIn } = await import('../../web/src/components/org/stay-writing')
type State = import('../../web/src/components/org/useOrgThreads').OrgThreadsState
type Thread = import('../../web/src/api/org-threads').OrgThread

const T0 = Date.parse('2026-12-11T09:00:00.000Z')
const iso = (min: number) => new Date(T0 + min * 60_000).toISOString()
const NODE = 'node-garden'
const answered = (id: string, title: string): Thread => ({
  id, title, state: 'answered', createdAt: iso(-60), updatedAt: iso(-10),
  messages: [{ id: `tm-${id}`, at: iso(-20), text: `Is the ${title} fed?`, via: 'follow-up', readAt: iso(-15), answer: { text: `The ${title} is fed with compost.`, at: iso(-12) } }],
} as unknown as Thread)
const PEAR = answered('th-pear000000001', 'pear tree')
const PLUM = answered('th-plum000000001', 'plum tree')

const frames: Array<() => void> = []
const flush = () => { for (const f of frames.splice(0)) f() }
const run = async (f: () => void) => { await act(async () => { f() }) }

let out: { state: State; greyed: import('../../web/src/components/org/ack-stay').AckStays } | null = null
const stateOf = (threads: Thread[]): State => ({ threads, error: null, update: vi.fn(async () => true), split: async () => true, heard: vi.fn() }) as unknown as State
function List({ given }: { given: State }) {
  const list = useAckStay(given, NODE, { every: true, placeTillInput: true })
  out = list
  return list.provide(h('div', null)) as never
}

let root: { render: (n: unknown) => void; unmount: () => void } | null = null
const given = stateOf([PEAR, PLUM])
const draw = () => act(async () => { root!.render(h(List, { given })) })
/** His Follow up on the card: on a list that holds every press it greys whole in place (useAckStay hold). */
const followUp = async (id: string) => {
  await act(async () => { out!.state.hold!(id, 'follow-up', 'Did the frost get the buds?')?.(true) })
  // The list hears of it once the frame of his press is painted (ack-stay-store.tsx press).
  await run(() => { flush(); vi.advanceTimersByTime(0) })
}
const timerEnds = () => act(async () => { vi.advanceTimersByTime(ACK_STAY_MS + 1_000) })

/** A Threads list with a card element per id, each with its reply field and a key. */
function cardsOf(...ids: string[]): Record<string, { field: HTMLTextAreaElement; key: HTMLElement }> {
  const l = document.createElement('div'); l.setAttribute('data-testid', 'org-threads')
  const parts: Record<string, { field: HTMLTextAreaElement; key: HTMLElement }> = {}
  for (const id of ids) {
    const li = document.createElement('li'); li.setAttribute('data-testid', 'org-thread'); li.setAttribute('data-thread-id', id)
    const field = document.createElement('textarea') as HTMLTextAreaElement
    const key = document.createElement('button')
    li.appendChild(field); li.appendChild(key); l.appendChild(li)
    parts[id] = { field, key }
  }
  document.body.appendChild(l)
  return parts
}
/** Where the focus is (this DOM keeps none of its own). */
let focused: Element | null = null
const fire = (el: Element, type: string) => run(() => { const W = el.ownerDocument.defaultView as unknown as { Event: typeof Event }; el.dispatchEvent(new W.Event(type, { bubbles: true })) })
/** His press: its start, its end, then the frame after it. */
const pressOn = async (el: Element) => { await fire(el, 'pointerdown'); await fire(el, 'pointerup'); await run(flush) }
/** He leaves the field: the focus goes to the page, then the frame after it. */
const blurFrom = async (el: Element) => { focused = null; await fire(el, 'focusout'); await run(flush) }
const words = (f: HTMLTextAreaElement, text: string) => { f.textContent = text; if ('value' in f) { try { f.value = text } catch { /* a DOM without value */ } } }

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window
  g.document = dom.document
  g.Node = dom.window.Node
  g.IS_REACT_ACT_ENVIRONMENT = true
  g.requestAnimationFrame = (f: () => void) => frames.push(f)
  g.cancelAnimationFrame = (n: number) => { if (n > 0) frames[n - 1] = () => {} }
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused ?? dom.document.body })
})
beforeEach(() => {
  vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] })
  frames.length = 0
  focused = null
  const host = document.createElement('div')
  document.body.appendChild(host)
  root = createRoot(host)
})
afterEach(async () => {
  if (root) { await act(async () => { root!.unmount() }); root = null }
  document.body.innerHTML = ''
  vi.useRealTimers()
})

describe('the field he is writing in, read off the page', () => {
  it('a card is written in when its field has the focus or words not sent; a copy of it never counts', () => {
    const c = cardsOf(PEAR.id, PLUM.id)
    expect([...cardsWriting([PEAR.id, PLUM.id])]).toEqual([])
    words(c[PEAR.id]!.field, 'Did the frost get the buds?')
    focused = c[PLUM.id]!.field
    expect([...cardsWriting([PEAR.id, PLUM.id])].sort()).toEqual([PEAR.id, PLUM.id].sort())
    expect(writingIn(c[PLUM.id]!.key.parentElement!, null), 'an empty field without the focus').toBe(false)
    words(c[PEAR.id]!.field, '   ')
    expect(cardsWriting([PEAR.id]).has(PEAR.id), 'blanks are no words').toBe(false)
    const copy = c[PEAR.id]!.key.parentElement!.cloneNode(true) as HTMLElement
    copy.setAttribute('data-copy', 'leaving'); words(copy.querySelector('textarea') as HTMLTextAreaElement, 'Words on a copy')
    document.body.appendChild(copy)
    expect(cardsWriting([PEAR.id]).has(PEAR.id), 'the close motion\'s copy').toBe(false)
  })
})

describe('a greyed card he is writing in stays past the timer', () => {
  it('words in its field: the timer lets the other card go and leaves this one greyed; an input inside it keeps it; his next input elsewhere lets it go', async () => {
    const c = cardsOf(PEAR.id, PLUM.id)
    await draw()
    await followUp(PEAR.id)
    await followUp(PLUM.id)
    expect(cardGreyed(out!.greyed, PEAR.id) && cardGreyed(out!.greyed, PLUM.id), 'both greyed by his Follow up').toBe(true)
    words(c[PEAR.id]!.field, 'And the cherry?')
    await timerEnds()
    expect(cardGreyed(out!.greyed, PEAR.id), 'he is writing in it: still greyed in place').toBe(true)
    expect(cardGreyed(out!.greyed, PLUM.id), 'the other one left at the timer').toBe(false)
    // He goes on in it: a press and a key inside the card.
    await pressOn(c[PEAR.id]!.field)
    await fire(c[PEAR.id]!.field, 'keyup')
    await blurFrom(c[PEAR.id]!.field)
    expect(cardGreyed(out!.greyed, PEAR.id), 'inside it, and a blur with words left: kept').toBe(true)
    // His next input elsewhere in the list lets it go, as a card holding its place.
    await pressOn(c[PLUM.id]!.key)
    expect(cardGreyed(out!.greyed, PEAR.id), 'his input elsewhere lets it go').toBe(false)
    expect(out!.greyed.stays.size).toBe(0)
  })

  it('the focus in its empty field: kept at the timer; his leaving the field empty lets it go', async () => {
    const c = cardsOf(PEAR.id)
    await draw()
    await followUp(PEAR.id)
    focused = c[PEAR.id]!.field
    await timerEnds()
    expect(cardGreyed(out!.greyed, PEAR.id), 'the focus in its field: still greyed').toBe(true)
    await blurFrom(c[PEAR.id]!.field)
    expect(cardGreyed(out!.greyed, PEAR.id), 'he left the field empty: it goes').toBe(false)
  })

  // 2026-12-20 (the card's one field keeps the focus after his send): the focus left between the timer's
  // hold and its listener, so no focusout reached it. The hold looks once as it starts: the card goes.
  it('the focus gone before the hold listens: it lets the card go at once, no input elsewhere needed', async () => {
    const c = cardsOf(PEAR.id)
    await draw()
    await followUp(PEAR.id)
    // The timer reads the focus in its field; every read after it finds the page.
    let reads = 0
    Object.defineProperty(document, 'activeElement', { configurable: true, get: () => (reads++ === 0 ? c[PEAR.id]!.field : document.body) })
    try {
      await timerEnds()
      await run(flush)
      expect(cardGreyed(out!.greyed, PEAR.id), 'the focus left before the hold listened: it goes').toBe(false)
    } finally {
      Object.defineProperty(document, 'activeElement', { configurable: true, get: () => focused ?? document.body })
    }
  })

  it('his send from it is a new press: its own stay and timer, then it leaves at that timer', async () => {
    const c = cardsOf(PEAR.id)
    await draw()
    await followUp(PEAR.id)
    focused = c[PEAR.id]!.field
    words(c[PEAR.id]!.field, 'And the cherry?')
    await timerEnds()
    expect(cardGreyed(out!.greyed, PEAR.id)).toBe(true)
    // Sent: the field empties, the focus goes on from it, a new stay is drawn.
    words(c[PEAR.id]!.field, '')
    focused = null
    await followUp(PEAR.id)
    expect(out!.greyed.deadline, 'a timer of its own again').not.toBeNull()
    await timerEnds()
    expect(cardGreyed(out!.greyed, PEAR.id), 'it leaves at that timer').toBe(false)
  })

  it('a card he is not writing in leaves at the timer, as before', async () => {
    cardsOf(PEAR.id)
    await draw()
    await followUp(PEAR.id)
    await timerEnds()
    expect(cardGreyed(out!.greyed, PEAR.id)).toBe(false)
  })
})
