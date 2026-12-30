/**
 * The one clock of a list's greyed cards (web/src/components/org/stay-minute.ts, experiment threads_ack_stays) over a page
 * with places: a card whose minute is over stays while the middle line of the list's scroll box runs through it, while a field
 * in it has the focus or holds words not sent, or a mic is at work in it; it goes once he has scrolled on or left it, its
 * minute never started again; the others go at their own ends; a page shown again long after the ends lets all of them go but
 * the one he writes in; one timeout for the list, however many cards; told as leaving with no motion. Its ring's steps and
 * hover words (stay-ring.tsx) are here too. Invented garden data.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import { ACK_STAY_MS, NO_STAYS, stayAcked, type AckStays } from '../../web/src/components/org/ack-stay'
import { endOf } from '../../web/src/components/org/ack-stay-ends'
import { goesStill, releasedAt } from '../../web/src/components/org/ack-stay-release'
import { stayMinutes } from '../../web/src/components/org/stay-minute'
import { readCard } from '../../web/src/components/org/useThreadsHold'
import { SCROLL_REPICK_EVENT } from '../../web/src/hooks/scroll-anchor'
import { HIDES_AS_YOU_LEAVE, hidesInWords } from '../../web/src/components/org/stay-words'
import type { OrgThread } from '../../web/src/api/org-threads'

const T0 = Date.parse('2026-12-30T09:00:00.000Z')
const row = (id: string): OrgThread => ({ id, title: id, state: 'answered', createdAt: new Date(T0 - 60_000).toISOString(), updatedAt: new Date(T0).toISOString(), messages: [] }) as unknown as OrgThread
const [BEANS, SHED, GATE] = ['th-beans0000001', 'th-shed00000001', 'th-gate00000001'] as [string, string, string]

/** Cards of 200 px in a box of 300: the middle line runs at 150. */
const CARD = 200
let BOX = 300
let frames: Array<() => void> = [], focused: Element | null = null
let scrollTop = 0, page = 1_000
let box: HTMLElement, latest: { current: AckStays }, clock: ReturnType<typeof stayMinutes>
const here = () => [...latest.current.stays.keys()]
const card = (id: string) => document.querySelector<HTMLElement>(`[data-thread-id="${id}"]`)!
const fire = (el: EventTarget, type: string) => el.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event(type, { bubbles: true }))
const flush = () => { for (const f of frames.splice(0)) f() }
const pass = (ms: number) => { vi.advanceTimersByTime(ms); flush() }
const scrollTo = (top: number) => { scrollTop = top; fire(box, 'scroll') }
const shown = (is: boolean) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => (is ? 'visible' : 'hidden') }); fire(document, 'visibilitychange') }

/** The list drawn with its cards, and his Acknowledge of each `[id, ms after T0]`. `out`: the cards with a write not answered. */
const out = new Set<string>()
function list(tillInput: boolean, ...pressed: Array<readonly [string, number]>): void {
  document.body.innerHTML = '<div id="box"><div data-testid="org-threads"></div></div>'
  box = document.querySelector('#box')!
  const l = box.firstElementChild as HTMLElement
  let m: AckStays = NO_STAYS
  for (const id of [BEANS, SHED, GATE]) {
    const li = document.createElement('li')
    li.setAttribute('data-testid', 'org-thread'); li.setAttribute('data-thread-id', id)
    li.innerHTML = '<textarea></textarea><button class="mic"></button>'
    l.append(li)
  }
  for (const [id, at] of pressed) m = stayAcked(m, row(id), T0 + at)
  latest = { current: m }
  clock = stayMinutes({ latest, tillInput: () => tillInput, isOut: (id) => out.has(id), set: (f) => { const next = f(latest.current); if (next !== latest.current) { latest.current = next; clock.follow() } } })
  clock.follow()
}

beforeAll(() => {
  const dom = parseHTML('<!DOCTYPE html><html><head></head><body></body></html>')
  const g = globalThis as unknown as Record<string, unknown>
  g.window = dom.window; g.document = dom.document; g.Node = dom.window.Node; g.HTMLElement = dom.window.HTMLElement; g.Event = dom.window.Event
  g.getComputedStyle = (el: Element) => ({ overflowX: 'visible', overflowY: el.id === 'box' ? 'auto' : 'visible' })
  Object.assign(dom.window, { innerWidth: 600, innerHeight: 5_000 })
  g.requestAnimationFrame = (f: () => void) => frames.push(f)
  g.cancelAnimationFrame = (n: number) => { if (n > 0 && frames[n - 1]) frames[n - 1] = () => {} }
  Object.defineProperty(dom.document, 'activeElement', { configurable: true, get: () => focused ?? dom.document.body })
  const P = dom.window.HTMLElement.prototype as unknown as object
  Object.defineProperty(P, 'clientHeight', { configurable: true, get(this: Element) { return this.id === 'box' ? BOX : 0 } })
  Object.defineProperty(P, 'clientWidth', { configurable: true, get(this: Element) { return this.id === 'box' ? 600 : 0 } })
  Object.defineProperty(P, 'getClientRects', { configurable: true, value: () => [1] })
  Object.defineProperty(P, 'scrollTop', { configurable: true, get(this: Element) { return this.id === 'box' ? scrollTop : 0 } })
  Object.defineProperty(P, 'scrollHeight', { configurable: true, get(this: Element) { return this.id === 'box' ? page : 0 } })
  Object.defineProperty(P, 'getBoundingClientRect', { configurable: true, value(this: Element) {
    if (this.id === 'box') return { top: 0, bottom: BOX, height: BOX, left: 0, right: 600, width: 600 }
    const at = [...document.querySelectorAll('[data-thread-id]')].indexOf(this), top = at * CARD - scrollTop
    return { top, bottom: top + CARD, height: CARD, left: 0, right: 600, width: 600 }
  } })
})
beforeEach(() => { vi.useFakeTimers({ now: T0, toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] }); frames = []; focused = null; scrollTop = 0; page = 1_000; BOX = 300 })
afterEach(() => { clock.stop(); shown(true); expect(vi.getTimerCount(), 'no timer left').toBe(0); vi.useRealTimers(); document.body.innerHTML = '' })

describe('a card he is still in', () => {
  it('the one the middle line runs through stays past its minute, the others go; it goes once he scrolled on', () => {
    list(true, [BEANS, 0], [SHED, 0], [GATE, 0])
    pass(ACK_STAY_MS - 1)
    expect(here()).toEqual([BEANS, SHED, GATE])
    pass(1)
    expect(here(), 'the middle line (150 px) is in the first').toEqual([BEANS])
    const end = endOf(latest.current, BEANS)
    pass(300_000)
    expect(here()).toEqual([BEANS])
    expect(endOf(latest.current, BEANS), 'its minute is not started again').toBe(end)
    scrollTo(40)
    expect(here(), 'asked where the scroll ends, not in it').toEqual([BEANS])
    pass(200)
    expect(here(), 'still in it').toEqual([BEANS])
    scrollTo(60)
    pass(200)
    expect(here(), 'past it, and no scroll could make its 200 px good yet').toEqual([BEANS])
    scrollTo(200)
    pass(200)
    expect(here()).toEqual([])
  })
  it('a card he scrolls into before its end is held then, and one already passed is not', () => {
    list(true, [BEANS, 0], [SHED, 0])
    scrollTo(200)
    pass(ACK_STAY_MS)
    expect(here()).toEqual([SHED])
  })
  it('a list with nothing to scroll holds none by its middle line: he could never scroll on', () => {
    page = BOX
    list(true, [BEANS, 0])
    pass(ACK_STAY_MS)
    expect(here()).toEqual([])
  })
  it('a field of it with the focus, then words not sent, then a mic at work', () => {
    list(true, [SHED, 0])
    const field = card(SHED).querySelector('textarea')!
    focused = field
    pass(ACK_STAY_MS)
    expect(here(), 'the focus is in its field').toEqual([SHED])
    ;(field as unknown as { value: string }).value = 'And the gutter?'; field.textContent = 'And the gutter?'
    focused = null; fire(field, 'focusout'); flush()
    expect(here(), 'his words are not sent').toEqual([SHED])
    card(SHED).querySelector('button')!.setAttribute('class', 'mic mic-recording')
    ;(field as unknown as { value: string }).value = ''; field.textContent = ''
    fire(field, 'focusout'); flush()
    expect(here(), 'the mic listens').toEqual([SHED])
    card(SHED).querySelector('button')!.setAttribute('class', 'mic')
    pass(999)
    expect(here(), 'asked at most once a second').toEqual([SHED])
    pass(1)
    expect(here()).toEqual([])
  })
  it('never while he holds a press down: it goes once that has ended', () => {
    list(true, [SHED, 0])
    pass(ACK_STAY_MS - 10)
    fire(card(GATE), 'pointerdown')
    pass(10)
    expect(here(), 'nothing moves under his pointer').toEqual([SHED])
    fire(card(GATE), 'pointerup'); flush(); fire(card(GATE), 'click'); flush()
    pass(1_000)
    expect(here()).toEqual([])
  })
})

describe('its own minute', () => {
  it('a card pressed at 50 s leaves the first its end at 60 s; one timeout for them all', () => {
    list(true, [SHED, 0], [GATE, 50_000])
    expect(vi.getTimerCount()).toBe(1)
    pass(ACK_STAY_MS)
    expect(here()).toEqual([GATE])
    expect(vi.getTimerCount()).toBe(1)
    pass(50_000 - 1)
    expect(here()).toEqual([GATE])
    pass(1)
    expect(here()).toEqual([])
  })
  it('is told to the page as leaving with no motion', () => {
    list(true, [GATE, 0])
    const li = card(GATE)
    pass(ACK_STAY_MS)
    expect(releasedAt([GATE])).not.toBeNull()
    expect(goesStill({ node: li } as unknown as Parameters<typeof goesStill>[0])).toBe(true)
  })
  it('an empty field with the focus keeps its card while the card is in view: scrolled out, it goes', () => {
    BOX = 300; page = 2_000
    list(true, [BEANS, 0])
    focused = card(BEANS).querySelector('textarea')!
    // The first card stands from 0 to 200; with the middle line (150) past it he has scrolled on, some of it still in view.
    scrollTo(120)
    pass(ACK_STAY_MS)
    expect(here(), 'in view').toEqual([BEANS])
    scrollTo(230); pass(200)
    expect(here(), 'out of view').toEqual([])
  })
  it('words not sent keep it wherever it is, the focus on it or not', () => {
    BOX = 300; page = 2_000
    list(true, [BEANS, 0])
    const field = card(BEANS).querySelector('textarea') as HTMLTextAreaElement
    field.value = 'And the peas?'
    scrollTo(230)
    pass(ACK_STAY_MS)
    expect(here()).toEqual([BEANS])
    focused = field; scrollTo(260); pass(200)
    expect(here()).toEqual([BEANS])
    field.value = ''; focused = null; fire(field, 'focusout'); flush()
    expect(here(), 'none left').toEqual([])
  })
  it('a page shown again after the ends lets them go at once, the middle one too, but never one he writes in', () => {
    list(true, [BEANS, 0], [SHED, 0], [GATE, 0])
    const field = card(GATE).querySelector('textarea')!
    ;(field as unknown as { value: string }).value = 'Which hinge?'; field.textContent = 'Which hinge?'
    shown(false)
    vi.setSystemTime(T0 + ACK_STAY_MS + 60_000)
    expect(here()).toHaveLength(3)
    shown(true)
    expect(here()).toEqual([GATE])
    ;(field as unknown as { value: string }).value = ''; field.textContent = ''
    fire(field, 'focusout'); flush()
    expect(here()).toEqual([])
  })
})

/** The list as its page draws it: a card let go is taken out, and the keeper puts the row it held back by the scroll, no further than the top. */
function drawnList(...pressed: Array<readonly [string, number]>): { moved: () => number } {
  let moved = 0, held: Element | null = null, at = 0
  list(true, ...pressed)
  const pick = () => {
    const across = [...document.querySelectorAll('[data-thread-id]')].find((el) => { const r = el.getBoundingClientRect(); return r.top <= BOX / 2 && r.bottom > BOX / 2 })
    const el = readCard(box.firstElementChild as HTMLElement, pointer, { activeElement: document.activeElement, body: document.body, elementFromPoint: () => under } as unknown as Document, false, last) ?? across ?? null
    held = el; at = el ? el.getBoundingClientRect().top : 0
  }
  pick()
  box.addEventListener(SCROLL_REPICK_EVENT, pick)
  clock.stop()
  clock = stayMinutes({ latest, tillInput: () => true, isOut: (id) => out.has(id), set: (f) => {
    const was = here(), line = [...document.querySelectorAll('[data-thread-id]')].map((el) => ({ el, r: el.getBoundingClientRect() })).find(({ r }) => r.top <= BOX / 2 && r.bottom > BOX / 2)
    latest.current = f(latest.current)
    for (const id of was) if (!latest.current.stays.has(id)) card(id).remove()
    if (held?.isConnected) scrollTop = Math.max(0, scrollTop + held.getBoundingClientRect().top - at)
    if (line?.el.isConnected) moved = Math.max(moved, Math.abs(line.el.getBoundingClientRect().top - line.r.top))
    clock.follow()
  } })
  clock.follow()
  return { moved: () => moved }
}
let pointer: { x: number; y: number } | null = null, under: Element | null = null, last: Element | null = null

describe('the line he reads', () => {
  afterEach(() => { pointer = null; under = null; last = null; out.clear() })
  it('stays where it is as the card under his pointer leaves above it, and as the one he pressed last does with the pointer gone', () => {
    for (const rests of [true, false]) {
      const page = (scrollTop = 200, drawnList([BEANS, 0]))
      expect(card(SHED).getBoundingClientRect().top, 'he reads the second, its top at the view').toBe(0)
      if (rests) { pointer = { x: 10, y: 10 }; under = card(BEANS) } else last = card(BEANS)
      box.dispatchEvent(new (window as unknown as { Event: typeof Event }).Event(SCROLL_REPICK_EVENT))
      pass(ACK_STAY_MS)
      expect(here()).toEqual([])
      expect(page.moved(), rests ? 'pointer on it' : 'pressed last').toBe(0)
      clock.stop(); vi.setSystemTime(T0)
    }
  })
  it('at the top of the list the first card waits while he reads the second, and goes once he scrolled on far enough: 0 px', () => {
    BOX = 500
    const page = drawnList([BEANS, 0])
    pass(ACK_STAY_MS)
    expect(here(), 'no scroll could hold the second').toEqual([BEANS])
    scrollTo(120); pass(200)
    expect(here(), '120 px back is not its 200').toEqual([BEANS])
    scrollTo(200); pass(200)
    expect(here()).toEqual([])
    expect(page.moved()).toBe(0)
  })
  it('of two above it, the one that fits goes and the other waits; one below the line goes at any scroll', () => {
    BOX = 500; page = 2_000
    scrollTop = 250
    const seen = drawnList([BEANS, 0], [SHED, 0], [GATE, 0])
    // The line (y 250) is at 500 in the list: in the third, which waits as he is in it.
    pass(ACK_STAY_MS)
    expect(here()).toEqual([SHED, GATE])
    expect(seen.moved()).toBe(0)
    clock.stop(); vi.setSystemTime(T0); scrollTop = 0
    drawnList([GATE, 0])
    pass(ACK_STAY_MS)
    expect(here(), 'below the line').toEqual([])
  })
  it('a page he does not see waits for no room, and a list that cannot scroll neither', () => {
    BOX = 500
    drawnList([BEANS, 0])
    pass(ACK_STAY_MS)
    expect(here()).toEqual([BEANS])
    shown(false); pass(0)
    expect(here()).toEqual([])
    clock.stop(); shown(true); vi.setSystemTime(T0); page = BOX
    drawnList([BEANS, 0])
    pass(ACK_STAY_MS)
    expect(here()).toEqual([])
  })
  it('a card whose write is not answered yet stays, and goes once it is', () => {
    list(true, [GATE, 0])
    out.add(GATE)
    pass(ACK_STAY_MS + 5_000)
    expect(here()).toEqual([GATE])
    out.clear(); pass(1_000)
    expect(here()).toEqual([])
  })
})

describe('its ring', () => {
  it('runs down in 12 steps of 5 s, starts one step down and is empty at the end and after it', async () => {
    const { RING_STEPS, ringSteps } = await import('../../web/src/components/org/stay-ring')
    expect(RING_STEPS).toBe(12)
    expect([60_000, 55_001, 55_000, 50_000, 5_001, 5_000, 0, -20_000].map(ringSteps)).toEqual([11, 11, 10, 9, 1, 0, 0, 0])
  })
  it('says how long is left, and past its end what lets the card go', async () => {
    const { ringWords } = await import('../../web/src/components/org/stay-ring')
    expect(ringWords(40_000)).toBe('Hides by itself in 40 s')
    expect(ringWords(39_001)).toBe(hidesInWords(40))
    expect(ringWords(0)).toBe(HIDES_AS_YOU_LEAVE)
    expect(ringWords(-1)).toBe('Hides once you leave this card')
    expect(ringWords(0, true)).toBe('Hides once you send or clear your words')
    expect(ringWords(1_000, true)).toBe(hidesInWords(1))
  })
})
