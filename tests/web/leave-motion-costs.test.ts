/**
 * What the thread close motion costs when nothing closes, and what it leaves alone
 * (web/src/components/org/leave-motion.ts, experiment threads_close_motion). Run on linkedom with
 * a small layout of its own: each card of a list is 50 px tall with a 10 px gap, a card placed out of
 * the flow (position absolute) takes no room, and every animation is recorded instead of played.
 *
 *  - the switch off: his own leaves are not written down at all;
 *  - a hundred task rows, each with its own run: attaching reads no style (no scroll box looked up,
 *    no listener on a box) until a card of that row goes;
 *  - a close in a list of 200 cards glides only the cards in view and one screen below it;
 *  - a hidden page: a card leaves at once, and a close still running when the page is hidden or
 *    shown again finishes at once (a browser spec cannot show it: a headless page is never hidden, so
 *    its frames and animations never stall the way a background tab's do);
 *  - a card closed above the one under his pointer keeps its place only for a while, and no longer
 *    once the keyboard's focus leaves the list.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
// linkedom is in the repo root's node_modules (a transitive dependency), as dom-setup.ts reads it.
import { parseHTML } from '../../node_modules/linkedom/esm/index.js'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

const { window, document } = parseHTML('<!DOCTYPE html><html><head></head><body><main id="app"></main></body></html>')
const CARD_H = 50
const GAP = 10
const VIEW_H = 800
let hidden = false
let styleReads = 0
let pointAt: Element | null = null

interface Played { el: Element; frames: Keyframe[]; duration: number; done: () => void; cancelled: boolean }
let played: Played[] = []

const saved: Record<string, unknown> = {}
const setGlobal = (name: string, value: unknown) => {
  saved[name] = (globalThis as Record<string, unknown>)[name]
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}

/** The style the code reads: every box in the flow, nothing scrolls, nothing is a flex list. */
function styleOf(el: HTMLElement): Record<string, string> {
  styleReads += 1
  return { overflowY: 'visible', display: el.style.display || 'block', position: el.style.position || 'static', rowGap: '0', flexGrow: '0', opacity: '1', paddingBottom: '0' }
}

/** A card's place: 60 px under the card before it in the flow; out of the flow, where it was put. */
function rectOf(el: HTMLElement): DOMRect {
  const box = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 400, width: 400, height, x: 0, y: top, toJSON() {} }) as DOMRect
  if (el.tagName !== 'LI') return box(0, 100_000)
  if (el.style.display === 'none') return box(0, 0)
  if (el.style.position === 'absolute') return box(parseFloat(el.style.top) || 0, CARD_H)
  let n = 0
  for (let s = el.previousElementSibling as HTMLElement | null; s; s = s.previousElementSibling as HTMLElement | null) {
    if (s.style.position !== 'absolute' && s.style.display !== 'none') n += 1
  }
  return box(n * (CARD_H + GAP), CARD_H)
}

function list(n: number, prefix = 't'): HTMLElement {
  const ul = document.createElement('ul')
  for (let i = 0; i < n; i++) {
    const li = document.createElement('li')
    li.setAttribute('data-testid', 'org-thread')
    li.setAttribute('data-thread-id', `${prefix}${i}`)
    li.textContent = `card ${i}`
    ul.appendChild(li)
  }
  document.getElementById('app')!.appendChild(ul)
  return ul as unknown as HTMLElement
}

const flush = async () => { for (let i = 0; i < 6; i++) await Promise.resolve() }
const glides = () => played.filter((a) => !a.cancelled && a.frames.some((k) => 'translate' in k))
/** End every empty timer animation of this length (the close's own clock). */
async function runTimers(duration: (ms: number) => boolean) {
  for (const a of played) if (!a.frames.length && duration(a.duration)) a.done()
  await flush()
}

let parts: typeof import('../../web/src/components/org/leave-motion-parts')
let motion: typeof import('../../web/src/components/org/leave-motion')

beforeAll(async () => {
  Object.defineProperty(document, 'hidden', { configurable: true, get: () => hidden })
  Object.defineProperty(window, 'innerHeight', { configurable: true, value: VIEW_H })
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>
  proto.getBoundingClientRect = function (this: HTMLElement) { return rectOf(this) }
  proto.getClientRects = function (this: HTMLElement) { return [rectOf(this)] }
  proto.animate = function (this: Element, frames: Keyframe[], o: KeyframeAnimationOptions | number) {
    let done = () => {}
    const finished = new Promise<void>((resolve) => { done = resolve })
    const rec: Played = { el: this, frames, duration: typeof o === 'number' ? o : Number(o?.duration ?? 0), done: () => done(), cancelled: false }
    played.push(rec)
    return { finished, startTime: null, currentTime: 0, cancel() { rec.cancelled = true } }
  }
  document.elementFromPoint = () => pointAt
  setGlobal('window', window)
  setGlobal('document', document)
  for (const k of ['HTMLElement', 'Element', 'Node', 'Event', 'MutationObserver']) setGlobal(k, (window as unknown as Record<string, unknown>)[k])
  // linkedom compares positions but has no names for the bits.
  Object.assign(window.Node, { DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4 })
  setGlobal('CSS', { escape: (s: string) => s })
  setGlobal('getComputedStyle', styleOf)
  setGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { void Promise.resolve().then(() => cb(performance.now())); return 1 })
  setGlobal('cancelAnimationFrame', () => {})
  parts = await import('../../web/src/components/org/leave-motion-parts')
  motion = await import('../../web/src/components/org/leave-motion')
})
afterAll(() => {
  for (const [name, value] of Object.entries(saved)) Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
})
beforeEach(() => {
  document.getElementById('app')!.innerHTML = ''
  played = []
  hidden = false
  pointAt = null
  styleReads = 0
})

describe('the switch off', () => {
  it('writes none of his own leaves down', () => {
    const before = parts.ownLeaveCount()
    for (let i = 0; i < 50; i++) parts.noteOwnLeave(`off-${i}`, false)
    expect(parts.ownLeaveCount()).toBe(before)
    expect(parts.leftByHimAt(['off-1'])).toBeNull()
    parts.noteOwnLeave('on-1', true)
    expect(parts.ownLeaveCount()).toBe(before + 1)
    expect(parts.leftByHimAt(['on-1'])).not.toBeNull()
  })
})

describe('a hundred task rows, each with its own run', () => {
  it('reads no style when they mount, only once a card of one goes', async () => {
    const rows = Array.from({ length: 100 }, (_, i) => list(1, `row${i}-`))
    styleReads = 0
    const runs = rows.map((r) => motion.attachLeaveMotion(r))
    const atMount = styleReads
    console.log('leave motion costs, 100 rows mounted', JSON.stringify({ styleReads: atMount }))
    expect(atMount).toBe(0)
    rows[3]!.firstElementChild!.remove()
    await flush()
    expect(styleReads).toBeGreaterThan(0)
    for (const r of runs) r.stop()
  })
})

describe('a close in a list of 200 cards', () => {
  it('glides only the cards in view and one screen below', async () => {
    const ul = list(200)
    const run = motion.attachLeaveMotion(ul)
    ul.firstElementChild!.remove()
    await flush()
    expect(ul.querySelector('[data-leaving]')).not.toBeNull()
    await runTimers((ms) => ms > 200 && ms < 400)
    const moved = new Set(glides().map((a) => a.el))
    const near = Math.floor((2 * VIEW_H) / (CARD_H + GAP))
    console.log('leave motion costs, 200 cards', JSON.stringify({ cardsBelow: 199, glides: moved.size }))
    expect(moved.size).toBeGreaterThan(near - 3)
    expect(moved.size).toBeLessThanOrEqual(near + 1)
    // The rest take their places as they are, with no transform.
    expect(moved.has(ul.lastElementChild!)).toBe(false)
    run.stop()
  })
})

describe('a hidden page', () => {
  it('lets a card leave at once while hidden', async () => {
    const ul = list(5)
    const run = motion.attachLeaveMotion(ul)
    hidden = true
    ul.firstElementChild!.remove()
    await flush()
    expect(ul.querySelector('[data-leaving]')).toBeNull()
    expect(played).toEqual([])
    run.stop()
  })

  it('finishes a close still running once the page is hidden or shown again', async () => {
    const ul = list(5)
    const run = motion.attachLeaveMotion(ul)
    ul.firstElementChild!.remove()
    await flush()
    expect(ul.querySelector('[data-leaving]')).not.toBeNull()
    hidden = true
    document.dispatchEvent(new window.Event('visibilitychange'))
    hidden = false
    document.dispatchEvent(new window.Event('visibilitychange'))
    await flush()
    expect(ul.querySelector('[data-leaving]')).toBeNull()
    expect(ul.children.length).toBe(4)
    run.stop()
  })
})

describe('a card held for the pointer', () => {
  async function heldClose() {
    const ul = list(6)
    const run = motion.attachLeaveMotion(ul)
    // The pointer rests on the fourth card; the server closes the second.
    pointAt = ul.children[3]!
    document.dispatchEvent(Object.assign(new window.Event('pointermove'), { clientX: 10, clientY: 200 }))
    ul.children[1]!.remove()
    await flush()
    await runTimers((ms) => ms > 200 && ms < 400)
    expect(ul.querySelector('[data-leaving]')).not.toBeNull()
    expect(glides()).toEqual([])
    return { ul, run }
  }

  it('closes up after a while, whatever the pointer does', async () => {
    const { run } = await heldClose()
    expect(glides()).toEqual([])
    await runTimers((ms) => ms === parts.HELD_MS)
    // Not faint yet in this layout (no clock runs here): it waits for the rest of its fade first.
    await runTimers((ms) => ms > 0 && ms < 400)
    expect(glides().length).toBeGreaterThan(0)
    run.stop()
  })

  it('closes up once the keyboard focus leaves the list', async () => {
    const { ul, run } = await heldClose()
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    ul.dispatchEvent(Object.assign(new window.Event('focusout'), { relatedTarget: outside }))
    await flush()
    await runTimers((ms) => ms > 0 && ms < 400)
    expect(glides().length).toBeGreaterThan(0)
    outside.remove()
    run.stop()
  })
})
