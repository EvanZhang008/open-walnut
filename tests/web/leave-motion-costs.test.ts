/**
 * What the thread close motion costs when nothing closes, and what it leaves alone
 * (web/src/components/org/leave-motion.ts, experiment threads_close_motion). Run on linkedom
 * (tests/web/leave-motion-dom.ts: each card of a list 50 px tall with a 10 px gap, every animation
 * recorded instead of played).
 *
 *  - the switch off: leaves started in this page are not written down at all;
 *  - a hundred task rows, each with its own run: attaching reads no style (no scroll box looked up,
 *    no listener on a box) until a card of that row goes;
 *  - a close in a list of 200 cards glides only the cards in view and one screen below it, and past
 *    a card taller than the window, as far below as that card's height more;
 *  - a thread still drawn after the change (a card that became a parent card's row, or a parent
 *    card of its own) never leaves: no copy, no room kept;
 *  - a hidden page: a card leaves at once, and a close still running when the page is hidden or
 *    shown again finishes at once (a browser spec cannot show it: a headless page is never hidden, so
 *    its frames and animations never stall the way a background tab's do);
 *  - a card closed above the one under the pointer keeps its place while the pointer rests there,
 *    past the cap too; it goes at the cap once the pointer is gone with no leave (off the card, a
 *    lifted finger), and at once on a scroll (in the first close after a mount too) or once the
 *    keyboard's focus leaves the list.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { coverMs } from '../../web/src/components/org/close-motion'
import { CARD_H, GAP, VIEW_H, dom, flush, glides, installPage, list, page, runTimers } from './leave-motion-dom'

const logged = vi.hoisted(() => [] as Array<{ msg: string; data: Record<string, unknown> }>)
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: (_s: string, msg: string, data: Record<string, unknown>) => { logged.push({ msg, data }) }, warn: () => {}, error: () => {} } }))
vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

const { window, document } = dom
/** The close's clock to closing up: the card faded to faint (close-motion.ts coverMs). */
const COVER = coverMs()

let parts: typeof import('../../web/src/components/org/leave-motion-parts')
let motion: typeof import('../../web/src/components/org/leave-motion')

installPage()
beforeAll(async () => {
  parts = await import('../../web/src/components/org/leave-motion-parts')
  motion = await import('../../web/src/components/org/leave-motion')
})
beforeEach(() => { logged.length = 0 })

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
    page.styleReads = 0
    const runs = rows.map((r) => motion.attachLeaveMotion(r))
    const atMount = page.styleReads
    console.log('leave motion costs, 100 rows mounted', JSON.stringify({ styleReads: atMount }))
    expect(atMount).toBe(0)
    rows[3]!.firstElementChild!.remove()
    await flush()
    expect(page.styleReads).toBeGreaterThan(0)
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
    await runTimers((ms) => ms === COVER)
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
    await runTimers((ms) => ms === COVER)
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
  it('never leaves when its card becomes the line of its move to another group', async () => {
    const ul = list(5)
    const run = motion.attachLeaveMotion(ul)
    const card = ul.children[1]!
    const note = document.createElement('li')
    note.setAttribute('data-testid', 'org-thread-move-note')
    note.setAttribute('data-moved-id', card.getAttribute('data-thread-id')!)
    ul.insertBefore(note, ul.children[3]!)
    card.remove()
    await flush()
    expect(ul.querySelector('[data-leaving]')).toBeNull()
    expect(page.played).toEqual([])
    run.stop()
  })
})

describe('a hidden page', () => {
  it('lets a card leave at once while hidden', async () => {
    const ul = list(5)
    const run = motion.attachLeaveMotion(ul)
    page.hidden = true
    ul.firstElementChild!.remove()
    await flush()
    expect(ul.querySelector('[data-leaving]')).toBeNull()
    expect(page.played).toEqual([])
    run.stop()
  })

  it('finishes a close still running once the page is hidden or shown again', async () => {
    const ul = list(5)
    const run = motion.attachLeaveMotion(ul)
    ul.firstElementChild!.remove()
    await flush()
    expect(ul.querySelector('[data-leaving]')).not.toBeNull()
    page.hidden = true
    document.dispatchEvent(new window.Event('visibilitychange'))
    page.hidden = false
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
    page.pointAt = ul.children[3]!
    page.hoverOn = page.pointAt
    document.dispatchEvent(Object.assign(new window.Event('pointermove'), { clientX: 10, clientY: 200, pointerType }))
    ul.children[1]!.remove()
    await flush()
    await runTimers((ms) => ms === COVER)
    expect(ul.querySelector('[data-leaving]')).not.toBeNull()
    expect(glides()).toEqual([])
    return { ul, run }
  }

  /** Past the cap and its rest of the fade (no clock runs here: never faint yet in this layout). */
  async function pastCap(ms = parts.HELD_MS) {
    await runTimers((d) => d === ms)
    await runTimers((d) => d === COVER)
  }

  it('stays while the pointer rests on the card he reads, past the cap too; goes once it is off the card', async () => {
    const { run } = await heldClose()
    await pastCap()
    expect(glides()).toEqual([])
    await pastCap(parts.HELD_AGAIN_MS)
    expect(glides()).toEqual([])
    // The pointer gone with no leave: the next look lets it go.
    page.hoverOn = null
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
    await runTimers((ms) => ms === COVER)
    expect(glides().length).toBeGreaterThan(0)
    run.stop()
  })

  // A key press ends the hold: with the pointer resting on a card while the list is worked by keyboard,
  // the hold would otherwise renew every second for as long as the mouse stays still.
  it('closes up at his first key after the hold began, wherever the focus is', async () => {
    const { run } = await heldClose()
    document.dispatchEvent(new window.Event('keydown'))
    await flush()
    await runTimers((ms) => ms === COVER)
    expect(glides().length).toBeGreaterThan(0)
    run.stop()
  })

  it('counts its frames only from its closing up: a hold draws nothing that moves', async () => {
    const { run } = await heldClose()
    page.heldFrames = []
    await flush()
    expect(page.heldFrames, 'no frame counted while it is held').toHaveLength(0)
    document.dispatchEvent(new window.Event('keydown'))
    await flush()
    await runTimers((ms) => ms === COVER)
    expect(page.heldFrames.length, 'counted from its closing up').toBeGreaterThan(0)
    page.heldFrames = null
    run.stop()
  })

  it('closes up once the keyboard focus leaves the list', async () => {
    const { ul, run } = await heldClose()
    const outside = document.createElement('button')
    document.body.appendChild(outside)
    ul.dispatchEvent(Object.assign(new window.Event('focusout'), { relatedTarget: outside }))
    await flush()
    await runTimers((ms) => ms === COVER)
    expect(glides().length).toBeGreaterThan(0)
    outside.remove()
    run.stop()
  })
})

describe('what a close says in real use (leave-motion-report.ts)', () => {
  /** Ends every animation played so far, the close's own clocks and glides alike, and lets what follows run. */
  async function endAll() {
    for (let i = 0; i < 4; i++) { for (const a of page.played) a.done(); await flush() }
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

  // 2026-12-07: a card the node moved while his focus was still in it was logged as his own leave.
  it('a card the node takes while his focus is in it is not his: its row says agent', async () => {
    const ul = list(5, 'focuslog-')
    const run = motion.attachLeaveMotion(ul)
    const card = ul.children[1]!
    const button = document.createElement('button')
    card.appendChild(button)
    ul.dispatchEvent(Object.assign(new window.Event('focusin'), { target: button }))
    button.dispatchEvent(new window.Event('focusin', { bubbles: true }))
    card.remove()
    await flush()
    await endAll()
    const rows = logged.filter((r) => r.msg === 'card left with the close motion')
    expect(rows).toHaveLength(1)
    expect(rows[0]!.data).toMatchObject({ threadId: 'focuslog-1', kind: 'agent' })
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
    page.hidden = true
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
    const starts = page.played.map((a) => a.anim.startTime).filter((t): t is number => t !== null)
    expect(starts.length).toBeGreaterThan(0)
    for (const t of starts) expect(t).toBeLessThanOrEqual(performance.now())
    run.stop()
  })
})
