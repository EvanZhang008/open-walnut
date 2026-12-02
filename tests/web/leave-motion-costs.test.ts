/**
 * What the thread close motion costs when nothing closes, and what it leaves alone
 * (web/src/components/org/leave-motion.ts, experiment threads_close_motion). Run on linkedom with
 * a small layout of its own: each card of a list is 50 px tall with a 10 px gap, a card placed out of
 * the flow (position absolute) takes no room, and every animation is recorded instead of played.
 *
 *  - the switch off: his own leaves are not written down at all;
 *  - a hundred task rows, each with its own run: attaching reads no style (no scroll box looked up,
 *    no listener on a box) until a card of that row goes;
 *  - a close in a list of 200 cards glides only the cards in view and one screen below it, and past
 *    a card taller than the window, as far below as that card's height more;
 *  - a thread still drawn after the change (a card that became a parent card's row, or a parent
 *    card of its own) never leaves: no copy, no room kept;
 *  - a hidden page: a card leaves at once, and a close still running when the page is hidden or
 *    shown again finishes at once (a browser spec cannot show it: a headless page is never hidden, so
 *    its frames and animations never stall the way a background tab's do);
 *  - a card closed above the one under his pointer keeps its place while the pointer rests there,
 *    past the cap too; it goes at the cap once the pointer is gone with no leave (off the card, a
 *    lifted finger), and at once on his scroll (in the first close after a mount too) or once the
 *    keyboard's focus leaves the list.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
// linkedom is in the repo root's node_modules (a transitive dependency), as dom-setup.ts reads it.
import { parseHTML } from '../../node_modules/linkedom/esm/index.js'

const logged = vi.hoisted(() => [] as Array<{ msg: string; data: Record<string, unknown> }>)
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: (_s: string, msg: string, data: Record<string, unknown>) => { logged.push({ msg, data }) }, warn: () => {}, error: () => {} } }))
vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

const { window, document } = parseHTML('<!DOCTYPE html><html><head></head><body><main id="app"></main></body></html>')
const CARD_H = 50
const GAP = 10
const VIEW_H = 800
let hidden = false
/** Frames held back: requestAnimationFrame's callbacks wait here until the test lets them run. */
let heldFrames: FrameRequestCallback[] | null = null
let styleReads = 0
let pointAt: Element | null = null
/** The card the browser says is hovered (`:hover`). */
let hoverOn: Element | null = null

interface Played { el: Element; frames: Keyframe[]; duration: number; done: () => void; cancelled: boolean; anim: { startTime: number | null } }
let played: Played[] = []

const saved: Record<string, unknown> = {}
const setGlobal = (name: string, value: unknown) => {
  saved[name] = (globalThis as Record<string, unknown>)[name]
  Object.defineProperty(globalThis, name, { value, configurable: true, writable: true })
}

/** The style the code reads: every box in the flow, nothing scrolls (but a box marked data-scrolls), nothing is a flex list. */
function styleOf(el: HTMLElement): Record<string, string> {
  styleReads += 1
  return { overflowY: el.hasAttribute('data-scrolls') ? 'auto' : 'visible', display: el.style.display || 'block', position: el.style.position || 'static', rowGap: '0', flexGrow: '0', opacity: '1', paddingBottom: '0' }
}

/** A card's place: 10 px under the card before it in the flow (50 px tall, or its data-h); out of the flow, where it was put. */
function rectOf(el: HTMLElement): DOMRect {
  const box = (top: number, height: number) => ({ top, bottom: top + height, left: 0, right: 400, width: 400, height, x: 0, y: top, toJSON() {} }) as DOMRect
  const h = (e: HTMLElement) => Number(e.getAttribute('data-h')) || CARD_H
  if (el.tagName !== 'LI') return box(0, 100_000)
  if (el.style.display === 'none') return box(0, 0)
  if (el.style.position === 'absolute') return box(parseFloat(el.style.top) || 0, h(el))
  let top = 0
  for (let s = el.previousElementSibling as HTMLElement | null; s; s = s.previousElementSibling as HTMLElement | null) {
    if (s.style.position !== 'absolute' && s.style.display !== 'none') top += h(s) + GAP
  }
  return box(top, h(el))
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
    const anim = { finished, startTime: null as number | null, currentTime: 0, cancel() { rec.cancelled = true } }
    const rec: Played = { el: this, frames, duration: typeof o === 'number' ? o : Number(o?.duration ?? 0), done: () => done(), cancelled: false, anim }
    played.push(rec)
    return anim
  }
  document.elementFromPoint = () => pointAt
  const matches = proto.matches as (this: Element, sel: string) => boolean
  proto.matches = function (this: Element, sel: string) { return sel === ':hover' ? !!hoverOn && this.contains(hoverOn) : matches.call(this, sel) }
  setGlobal('window', window)
  setGlobal('document', document)
  for (const k of ['HTMLElement', 'Element', 'Node', 'Event', 'MutationObserver']) setGlobal(k, (window as unknown as Record<string, unknown>)[k])
  // linkedom compares positions but has no names for the bits.
  Object.assign(window.Node, { DOCUMENT_POSITION_PRECEDING: 2, DOCUMENT_POSITION_FOLLOWING: 4 })
  setGlobal('CSS', { escape: (s: string) => s })
  setGlobal('getComputedStyle', styleOf)
  setGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { if (heldFrames) heldFrames.push(cb); else void Promise.resolve().then(() => cb(performance.now())); return 1 })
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
  logged.length = 0
  hidden = false
  heldFrames = null
  pointAt = null
  hoverOn = null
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

  it('past a card taller than the window, glides as far below as that card is tall more', async () => {
    const ul = list(200)
    const TALL = 3 * VIEW_H
    ul.firstElementChild!.setAttribute('data-h', String(TALL))
    const run = motion.attachLeaveMotion(ul)
    ul.firstElementChild!.remove()
    await flush()
    await runTimers((ms) => ms > 200 && ms < 400)
    const moved = new Set(glides().map((a) => a.el))
    // The cards after it sit from TALL + GAP down; those within the window, the tall card's room and
    // one screen more (2 * VIEW_H + TALL) slide up into view; with two screens only, none would.
    const near = Math.floor((2 * VIEW_H - GAP) / (CARD_H + GAP)) + 1
    console.log('leave motion costs, 200 cards under a tall one', JSON.stringify({ tall: TALL, glides: moved.size }))
    expect(moved.size).toBeGreaterThan(near - 3)
    expect(moved.size).toBeLessThanOrEqual(near + 2)
    run.stop()
  })
})

describe('a thread still drawn after the change', () => {
  for (const [what, make] of [
    ['a parent card\'s row', (id: string) => { const li = document.createElement('li'); li.setAttribute('data-testid', 'org-thread-branch'); li.setAttribute('data-thread-id', id); return li }],
    ['a parent card of its own', (id: string) => { const li = document.createElement('li'); li.setAttribute('data-testid', 'org-thread-parent'); li.setAttribute('data-parent-id', id); return li }],
    ['a branch a folded parent card counts', (id: string) => { const li = document.createElement('li'); li.setAttribute('data-testid', 'org-thread-parent'); li.setAttribute('data-parent-id', 'p0'); li.setAttribute('data-branches', `b1 ${id} b2`); return li }],
  ] as const) {
    it(`never leaves when its card becomes ${what}`, async () => {
      const ul = list(5)
      const run = motion.attachLeaveMotion(ul)
      const card = ul.children[1]!
      ul.insertBefore(make(card.getAttribute('data-thread-id')!), ul.children[3]!)
      card.remove()
      await flush()
      expect(ul.querySelector('[data-leaving]')).toBeNull()
      expect(played).toEqual([])
      run.stop()
    })
  }

  it('his own card that becomes a row goes before the next frame (no look again a frame later)', async () => {
    // Ids of its own: his leave stays noted a while, and other tests' cards are not his.
    const ul = list(5, 'own-')
    const run = motion.attachLeaveMotion(ul)
    const card = ul.children[1]!
    const id = card.getAttribute('data-thread-id')!
    parts.noteOwnLeave(id, true)
    heldFrames = []
    const row = document.createElement('li')
    row.setAttribute('data-testid', 'org-thread-branch')
    row.setAttribute('data-thread-id', id)
    ul.insertBefore(row, ul.children[3]!)
    card.remove()
    await flush()
    expect(ul.querySelector('[data-leaving]')).toBeNull()
    for (const cb of heldFrames.splice(0)) cb(0)
    heldFrames = null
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
  async function heldClose(pointerType = 'mouse', scrolls?: HTMLElement) {
    const ul = list(6)
    scrolls?.appendChild(ul)
    const run = motion.attachLeaveMotion(ul)
    // The pointer rests on the fourth card; the server closes the second.
    pointAt = ul.children[3]!
    hoverOn = pointAt
    document.dispatchEvent(Object.assign(new window.Event('pointermove'), { clientX: 10, clientY: 200, pointerType }))
    ul.children[1]!.remove()
    await flush()
    await runTimers((ms) => ms > 200 && ms < 400)
    expect(ul.querySelector('[data-leaving]')).not.toBeNull()
    expect(glides()).toEqual([])
    return { ul, run }
  }

  /** Past the cap and its rest of the fade (no clock runs here: never faint yet in this layout). */
  async function pastCap(ms = parts.HELD_MS) {
    await runTimers((d) => d === ms)
    await runTimers((d) => d > 0 && d < 400)
  }

  it('stays while the pointer rests on the card he reads, past the cap too; goes once it is off the card', async () => {
    const { run } = await heldClose()
    await pastCap()
    expect(glides()).toEqual([])
    await pastCap(parts.HELD_AGAIN_MS)
    expect(glides()).toEqual([])
    // The pointer gone with no leave: the next look lets it go.
    hoverOn = null
    await pastCap(parts.HELD_AGAIN_MS)
    expect(glides().length).toBeGreaterThan(0)
    run.stop()
  })

  it('goes at the cap after a touch: a lifted finger rests nowhere', async () => {
    const { run } = await heldClose('touch')
    await pastCap()
    expect(glides().length).toBeGreaterThan(0)
    run.stop()
  })

  it('goes on his scroll in the first close after a mount', async () => {
    const box = document.createElement('div') as unknown as HTMLElement
    box.setAttribute('data-scrolls', '')
    Object.assign(box, { scrollTop: 0, scrollHeight: 5_000, clientHeight: VIEW_H })
    document.getElementById('app')!.appendChild(box)
    const { run } = await heldClose('mouse', box)
    box.dispatchEvent(new window.Event('scroll'))
    await flush()
    await runTimers((ms) => ms > 0 && ms < 400)
    expect(glides().length).toBeGreaterThan(0)
    run.stop()
  })

  // 2026-12-02, a review: the pointer resting on a card, he worked the list by keyboard, and the hold
  // renewed every second for as long as the mouse stayed still.
  it('closes up at his first key after the hold began, wherever the focus is', async () => {
    const { run } = await heldClose()
    document.dispatchEvent(new window.Event('keydown'))
    await flush()
    await runTimers((ms) => ms > 0 && ms < 400)
    expect(glides().length).toBeGreaterThan(0)
    run.stop()
  })

  it('counts its frames only from its closing up: a hold draws nothing that moves', async () => {
    const { run } = await heldClose()
    heldFrames = []
    await flush()
    expect(heldFrames, 'no frame counted while it is held').toHaveLength(0)
    document.dispatchEvent(new window.Event('keydown'))
    await flush()
    await runTimers((ms) => ms > 0 && ms < 400)
    expect(heldFrames.length, 'counted from its closing up').toBeGreaterThan(0)
    heldFrames = null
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

describe('what a close says in real use (leave-motion-report.ts)', () => {
  /** Ends every animation played so far, the close's own clocks and glides alike, and lets what follows run. */
  async function endAll() {
    for (let i = 0; i < 4; i++) { for (const a of played) a.done(); await flush() }
  }
  let report: typeof import('../../web/src/components/org/leave-motion-report')
  beforeAll(async () => { report = await import('../../web/src/components/org/leave-motion-report') })

  it('a played close logs exactly one row: its kind, how long, its frames and longest gap, the thread in full', async () => {
    const ul = list(5, 'rowlog-')
    const run = motion.attachLeaveMotion(ul)
    ul.children[1]!.remove()
    await flush()
    await endAll()
    const rows = logged.filter((r) => r.msg === 'card left with the close motion')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.data).toMatchObject({ threadId: 'rowlog-1', played: true, kind: 'agent', ended: 'done', surface: false })
    expect(typeof rows[0]!.data.ms).toBe('number')
    expect(typeof rows[0]!.data.frames).toBe('number')
    expect(typeof rows[0]!.data.longestGapMs).toBe('number')
    run.stop()
  })

  it('his own leave says it to his row once, and a skip says why', async () => {
    const ul = list(5, 'ownlog-')
    const run = motion.attachLeaveMotion(ul)
    const got: unknown[] = []
    report.whenMotionReports('ownlog-1', (r) => got.push(r))
    parts.noteOwnLeave('ownlog-1', true)
    ul.children[1]!.remove()
    await flush()
    await endAll()
    expect(got).toEqual([expect.objectContaining({ played: true, kind: 'his' })])
    // Its row is his leave's own: the motion writes none beside it.
    expect(logged.filter((r) => r.msg === 'card left with the close motion')).toEqual([])
    report.whenMotionReports('ownlog-2', (r) => got.push(r))
    hidden = true
    ul.querySelector('[data-thread-id="ownlog-2"]')!.remove()
    await flush()
    expect(got[1]).toEqual({ played: false, why: 'page hidden' })
    run.stop()
  })

  it('a press stamped on another clock never starts a fade in the future (macOS WebKit)', async () => {
    const ul = list(5, 'clock-')
    const run = motion.attachLeaveMotion(ul)
    const card = ul.children[1]!
    const click = new window.Event('click', { bubbles: true })
    Object.defineProperty(click, 'timeStamp', { value: 816_412_434_625 })
    card.dispatchEvent(click)
    parts.noteOwnLeave('clock-1', true)
    expect(parts.leftByHimAt(['clock-1'])!).toBeLessThanOrEqual(performance.now())
    card.remove()
    await flush()
    const starts = played.map((a) => a.anim.startTime).filter((t): t is number => t !== null)
    expect(starts.length).toBeGreaterThan(0)
    for (const t of starts) expect(t).toBeLessThanOrEqual(performance.now())
    run.stop()
  })
})
