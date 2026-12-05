/**
 * The grey box's hold (web/src/components/org/close-motion.ts HOLD_MS, leave-motion.ts,
 * leave-motion-settle.ts, experiment threads_close_motion), on linkedom (tests/web/leave-motion-dom.ts):
 *
 *  - nothing below moves until the box is faint after its hold, and the copy takes no click or focus;
 *    it leaves the flow at the end of the still hold, the cards below held by a translate in their own
 *    style until the glide's time (nothing of them touched before);
 *  - the page's work on threads out at the guard (or starting after it) holds the fade where it stands
 *    until it landed and two frames were drawn, at most SETTLE_MAX_MS; the row says the hold as played;
 *  - a refusal inside the hold brings the card back at once, with no grey copy left;
 *  - two leaves a moment apart each run their own clock;
 *  - a run that stops in the hold (his tab, the chat closed) or hands its close over leaves no copy,
 *    no clock and no frame counter running;
 *  - a card held for his pointer that he lets go during the hold closes up only at its plan's time;
 *    his own leave is never held for it;
 *  - one answer he acknowledged alone leaves its card the same way, and when the card leaves meanwhile
 *    only the card's close plays;
 *  - a card another one takes the place of covers it during the hold, which takes no click there; one
 *    drawn beside it a frame later (the next thread above a chat) waits unseen until it leaves the flow;
 *  - the report reads its frames by phase: a gap in the still hold is no stutter.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FADE_AT_MS, FLIP_AHEAD_MS, GREY_MS, HOLD_MS, SETTLE_GUARD_MS, SETTLE_MAX_MS, coverMs } from '../../web/src/components/org/close-motion'
import { readFrames } from '../../web/src/components/org/leave-motion-report'
import { dom, flush, frames, glides, installPage, list, page, runTimers } from './leave-motion-dom'

const logged = vi.hoisted(() => [] as Array<{ msg: string; data: Record<string, unknown> }>)
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: (_s: string, msg: string, data: Record<string, unknown>) => { logged.push({ msg, data }) }, warn: () => {}, error: () => {} } }))
vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

const { window, document } = dom
const COVER = coverMs()
const GUARD = FADE_AT_MS - SETTLE_GUARD_MS

let parts: typeof import('../../web/src/components/org/leave-motion-parts')
let motion: typeof import('../../web/src/components/org/leave-motion')
let work: typeof import('../../web/src/components/org/threads-work')

installPage()
beforeAll(async () => {
  parts = await import('../../web/src/components/org/leave-motion-parts')
  motion = await import('../../web/src/components/org/leave-motion')
  work = await import('../../web/src/components/org/threads-work')
})
// Frames held: each test draws them itself (frames()), so the motion's frame counter never runs on its own.
beforeEach(() => { logged.length = 0; page.heldFrames = [] })

const copies = (root: Element, testid = 'thread-leaving') => root.querySelectorAll(`[data-testid="${testid}"]`)
/** The copy's own fades (the animations with keyframes on it and inside it). */
const fadesOf = (el: Element) => page.played.filter((a) => a.frames.length && !a.frames.some((k) => 'translate' in k) && (a.el === el || el.contains(a.el)))
const rows = () => logged.filter((r) => r.msg === 'card left with the close motion').map((r) => r.data)
/** Ends every clock and glide played so far, again and again, so what follows each runs too. */
async function endAll() {
  for (let i = 0; i < 6; i++) { for (const a of page.played) if (!a.paused && !a.cancelled) a.done(); await frames() }
}

describe('the hold', () => {
  it('keeps the grey box in its place, nothing below moving, until it is faint after the hold', async () => {
    const ul = list(5, 'hold-')
    const run = motion.attachLeaveMotion(ul)
    ul.children[1]!.remove()
    await flush()
    const copy = copies(ul)[0] as HTMLElement
    expect(copy).toBeTruthy()
    // In the flow, where it stood: the second row still.
    expect(ul.children[1]).toBe(copy)
    expect(copy.style.position).not.toBe('absolute')
    // It takes no click and no focus, and reads as nothing.
    expect(copy.inert).toBe(true)
    expect(copy.style.pointerEvents).toBe('none')
    expect(copy.getAttribute('aria-hidden')).toBe('true')
    // Its box holds whole until the fade, on the card's clock: one opacity fade from the close.
    const box = page.played.find((a) => a.el === copy && a.frames.length)!
    expect(box.duration).toBe(FADE_AT_MS + 230)
    expect(box.frames[1]).toEqual({ offset: FADE_AT_MS / box.duration, opacity: 1 })
    // Nothing of the cards below is touched in the hold (a layer of their own would draw them anew).
    expect(Array.from(ul.children).slice(2).every((c) => !(c as HTMLElement).style.willChange && !(c as HTMLElement).style.translate)).toBe(true)
    // The guard's time: nothing moves.
    await runTimers((ms) => ms === GUARD)
    expect(glides()).toEqual([])
    expect(copy.style.position).not.toBe('absolute')
    // At the end of the still hold it leaves the flow (the layout lands while nothing moves); the cards
    // below are held where they stood by a translate in their own style until the glide's time, then glide.
    await runTimers((ms) => ms === FADE_AT_MS - FLIP_AHEAD_MS)
    expect(copy.style.position).toBe('absolute')
    expect(glides()).toEqual([])
    const below = Array.from(ul.children).slice(2) as HTMLElement[]
    expect(below.map((c) => c.style.translate)).toEqual(below.map(() => '0 60px'))
    const waits = page.played.filter((a) => !a.frames.length && below.includes(a.el as HTMLElement))
    expect(waits.length).toBe(below.length)
    for (const w of waits) w.done()
    await flush()
    expect(glides().map((a) => a.el)).toEqual(below)
    expect(below.every((c) => !c.style.translate), 'the glide takes over from the held style').toBe(true)
    await endAll()
    expect(copies(ul)).toHaveLength(0)
    expect(Array.from(ul.children).every((c) => !(c as HTMLElement).style.willChange && !(c as HTMLElement).style.translate), 'nothing of it left').toBe(true)
    expect(rows()[0]).toMatchObject({ played: true, kind: 'agent', holdMs: HOLD_MS, ended: 'done' })
    run.stop()
  })

  it('holds the fade while the page\'s work on threads is out at the guard, until it landed and was painted', async () => {
    const ul = list(5, 'busy-')
    const run = motion.attachLeaveMotion(ul)
    ul.children[1]!.remove()
    await flush()
    const copy = copies(ul)[0]!
    const landed = work.threadsWorkBegin()
    await runTimers((ms) => ms === GUARD)
    expect(fadesOf(copy).length).toBeGreaterThan(0)
    expect(fadesOf(copy).every((a) => a.paused), 'the fades wait where they are').toBe(true)
    // Its clock to closing up waits with them.
    await runTimers((ms) => ms === COVER)
    expect(glides()).toEqual([])
    landed()
    await flush()
    // Landed: the fade waits two frames more, for its redraw to be painted.
    expect(fadesOf(copy).every((a) => a.paused)).toBe(true)
    await frames(2)
    expect(fadesOf(copy).some((a) => a.paused)).toBe(false)
    await runTimers((ms) => ms === COVER)
    expect(glides().length).toBeGreaterThan(0)
    await endAll()
    expect(rows()[0]!.holdMs as number).toBeGreaterThanOrEqual(HOLD_MS)
    run.stop()
  })

  it('holds it for work that starts after the guard too, and never longer than SETTLE_MAX_MS', async () => {
    const ul = list(5, 'late-')
    const run = motion.attachLeaveMotion(ul)
    ul.children[1]!.remove()
    await flush()
    const copy = copies(ul)[0]!
    await runTimers((ms) => ms === GUARD)
    expect(fadesOf(copy).some((a) => a.paused)).toBe(false)
    const landed = work.threadsWorkBegin()
    expect(fadesOf(copy).every((a) => a.paused)).toBe(true)
    // It never lands: the bound lets the fade go on.
    await runTimers((ms) => ms === SETTLE_MAX_MS)
    expect(fadesOf(copy).some((a) => a.paused)).toBe(false)
    landed()
    await endAll()
    run.stop()
  })

  it('a refusal inside the hold brings the card back at once, with no copy left', async () => {
    const ul = list(4, 'refused-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnLeave('refused-1', true)
    const card = ul.children[1]!
    const next = ul.children[2]!
    const back = card.cloneNode(true) as HTMLElement
    card.remove()
    await flush()
    expect(copies(ul)).toHaveLength(1)
    // The write failed: React draws the card again, a new node in its place.
    ul.insertBefore(back, next)
    await flush()
    expect(copies(ul)).toHaveLength(0)
    expect(ul.querySelector('[data-thread-id="refused-1"]')).toBe(back)
    await runTimers(() => true)
    expect(glides()).toEqual([])
    run.stop()
  })

  it('two leaves a moment apart each run their own clock', async () => {
    const ul = list(5, 'two-')
    const run = motion.attachLeaveMotion(ul)
    ul.children[1]!.remove()
    await flush()
    for (const t = performance.now(); performance.now() - t < 5;) { /* a moment apart */ }
    ul.children[3]!.remove()
    await flush()
    expect(copies(ul)).toHaveLength(2)
    const clocks = page.played.filter((a) => !a.frames.length && a.duration === COVER)
    expect(clocks).toHaveLength(2)
    expect(clocks[1]!.anim.startTime!).toBeGreaterThan(clocks[0]!.anim.startTime!)
    // The first closes up; the second still holds its grey box in the flow.
    clocks[0]!.done()
    await flush()
    const copy = (id: string) => ul.querySelector(`[data-leaving-id="${id}"]`) as HTMLElement
    expect(copy('two-1').style.position).toBe('absolute')
    expect(copy('two-3').style.position).not.toBe('absolute')
    // By design: the second keeps its own room and clock, and the room the first gave up closes over
    // it as over every row below, so its grey box glides up with them (its own fade untouched).
    expect(glides().map((a) => a.el)).toContain(copy('two-3'))
    expect(clocks[1]!.cancelled || clocks[1]!.ended, 'its own clock runs on').toBe(false)
    await endAll()
    expect(copies(ul)).toHaveLength(0)
    run.stop()
  })
})

describe('a run that ends in the hold', () => {
  it('stopped (his tab, the chat closed): no copy, no clock, no frame counted', async () => {
    const ul = list(5, 'stop-')
    const run = motion.attachLeaveMotion(ul)
    work.threadsWorkBegin()()
    ul.children[1]!.remove()
    await flush()
    expect(copies(ul)).toHaveLength(1)
    run.stop()
    await flush()
    expect(ul.querySelector('[data-leaving]')).toBeNull()
    expect(page.played.filter((a) => !a.frames.length).every((a) => a.cancelled), 'every clock of its own stopped').toBe(true)
    const asked = page.frameAsks
    await frames(3)
    expect(page.frameAsks, 'no frame counter left running').toBe(asked)
  })

  it('handed over (its root goes whole): its frame counter and clocks stop too', async () => {
    const ul = list(1, 'hand-')
    const run = motion.attachLeaveMotion(ul)
    ul.children[0]!.remove()
    await flush()
    expect(copies(ul)).toHaveLength(1)
    const h = run.handoff()
    expect(h).toMatchObject({ ids: ['hand-0'] })
    const asked = page.frameAsks
    await frames(3)
    expect(page.frameAsks).toBe(asked)
    expect(page.played.filter((a) => !a.frames.length).every((a) => a.cancelled)).toBe(true)
    ul.remove()
  })
})

describe('a card held for his pointer', () => {
  // Only a close he did not cause is held for his pointer (leave-motion.ts begin: `held` needs
  // !g.acted): his own Acknowledge, the pointer resting on the card below, closes up at its plan.
  it('his own leave with the pointer resting on a card below is his, never held: it closes up at its plan\'s time', async () => {
    const ul = list(6, 'own-')
    const run = motion.attachLeaveMotion(ul)
    page.pointAt = ul.children[3]!
    page.hoverOn = page.pointAt
    document.dispatchEvent(Object.assign(new window.Event('pointermove'), { clientX: 10, clientY: 200, pointerType: 'mouse' }))
    parts.noteOwnLeave('own-1', true)
    ul.children[1]!.remove()
    await flush()
    expect(copies(ul)).toHaveLength(1)
    await runTimers((ms) => ms === FADE_AT_MS - FLIP_AHEAD_MS)
    await runTimers((ms) => ms === COVER)
    expect(glides().length, 'the rows below close up, the pointer still on the card below').toBeGreaterThan(0)
    await endAll()
    expect(rows()).toEqual([expect.objectContaining({ threadId: 'own-1', played: true, kind: 'his', ended: 'done' })])
    page.pointAt = null
    page.hoverOn = null
    run.stop()
  })

  it('let go during the hold, it closes up only at its plan\'s time', async () => {
    const ul = list(6, 'grip-')
    const run = motion.attachLeaveMotion(ul)
    page.pointAt = ul.children[3]!
    page.hoverOn = page.pointAt
    document.dispatchEvent(Object.assign(new window.Event('pointermove'), { clientX: 10, clientY: 200, pointerType: 'mouse' }))
    ul.children[1]!.remove()
    await flush()
    expect(copies(ul)).toHaveLength(1)
    // His pointer leaves the list a moment into the hold: the grey box still holds until it is faint.
    page.pointAt = null
    page.hoverOn = null
    ul.dispatchEvent(new window.Event('pointerleave'))
    await flush()
    expect(glides()).toEqual([])
    await runTimers((ms) => ms !== COVER)
    expect(glides()).toEqual([])
    await runTimers((ms) => ms === COVER)
    expect(glides().length).toBeGreaterThan(0)
    await endAll()
    run.stop()
  })
})

/** A card with three answers he can acknowledge alone, in a list of three cards. */
function cardWithEntries(prefix: string) {
  const ul = list(3, prefix)
  const card = ul.children[0] as HTMLElement
  card.textContent = ''
  const ol = document.createElement('ol')
  for (let k = 0; k < 3; k++) {
    const li = document.createElement('li')
    li.setAttribute('data-testid', 'org-thread-entry')
    li.setAttribute('data-entry', `e${k}`)
    li.setAttribute('data-ack-id', `m${k}`)
    li.textContent = `answer ${k}`
    ol.appendChild(li)
  }
  card.appendChild(ol)
  return { ul, card, ol }
}

describe('one answer he acknowledged alone', () => {
  it('turns grey in its card, holds, then the rest of the card closes up; the row says it was an answer', async () => {
    const { ul, card, ol } = cardWithEntries('entry-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('entry-0', ['m1'], true)
    ol.children[1]!.remove()
    await flush()
    const copy = ol.querySelector('[data-testid="thread-entry-leaving"]') as HTMLElement
    expect(copy, 'the answer\'s copy in its card').toBeTruthy()
    expect(ol.children[1]).toBe(copy)
    expect(copy.inert).toBe(true)
    // The card stays a live card: no card's copy.
    expect(copies(ul)).toHaveLength(0)
    expect(card.getAttribute('data-thread-id')).toBe('entry-0')
    await runTimers((ms) => ms === GUARD)
    expect(glides()).toEqual([])
    await runTimers((ms) => ms === FADE_AT_MS - FLIP_AHEAD_MS)
    // The answer below it held where it stood until its glide's time.
    expect((ol.children[2] as HTMLElement).style.translate).toMatch(/^0 \d+px$/)
    await runTimers(() => true)
    expect(glides().map((a) => a.el)).toContain(ol.children[2])
    await endAll()
    expect(ol.querySelector('[data-leaving]')).toBeNull()
    expect(rows()).toEqual([expect.objectContaining({ threadId: 'entry-0', played: true, kind: 'his', part: 'entry', ended: 'done' })])
    run.stop()
  })

  it('an answer that goes for any other reason (a new answer, a read) plays nothing', async () => {
    const { ul, ol } = cardWithEntries('quiet-')
    const run = motion.attachLeaveMotion(ul)
    ol.children[1]!.remove()
    await flush()
    expect(ol.querySelector('[data-leaving]')).toBeNull()
    expect(page.played).toEqual([])
    run.stop()
  })

  it('a refusal brings the answer back at once', async () => {
    const { ul, ol } = cardWithEntries('noack-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('noack-0', ['m1'], true)
    const entry = ol.children[1]!
    const back = entry.cloneNode(true) as HTMLElement
    entry.remove()
    await flush()
    expect(ol.querySelector('[data-testid="thread-entry-leaving"]')).toBeTruthy()
    ol.insertBefore(back, ol.children[2]!)
    await flush()
    expect(ol.querySelector('[data-leaving]')).toBeNull()
    expect(ol.children[1]).toBe(back)
    run.stop()
  })

  it('when its card leaves during the hold, only the card\'s close plays, the answer going with it', async () => {
    const { ul, card, ol } = cardWithEntries('both-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('both-0', ['m1'], true)
    ol.children[1]!.remove()
    await flush()
    // His Acknowledge of the card (its last answer, or the card's own) takes the card.
    parts.noteOwnLeave('both-0', true)
    card.remove()
    await flush()
    expect(copies(ul), 'one copy: the card\'s').toHaveLength(1)
    const entryCopy = copies(ul)[0]!.querySelector('ol > [data-leaving]')!
    expect(entryCopy, 'the answer stays as it stood, inside the card\'s copy').toBeTruthy()
    // The answer says nothing: the card's close is the one row; nothing of it plays on (one clock to close up: the card's).
    expect(rows(), 'no row of the answer').toEqual([])
    expect(page.played.filter((a) => !a.frames.length && a.duration === COVER && !a.cancelled)).toHaveLength(1)
    // Its own fades stopped: only ramps of GREY_MS to the card's look are left on it (its grey layer to
    // none, its words to the card's), so its opacity never moves on its own clock after them.
    const onEntry = page.played.filter((a) => !a.cancelled && (a.el === entryCopy || entryCopy.contains(a.el)))
    expect(onEntry.length).toBeGreaterThan(0)
    for (const a of onEntry) expect(a.duration).toBe(GREY_MS)
    const layer = entryCopy.querySelector(':scope > .thread-leaving-fill')
    expect(layer, 'its grey layer gives way').toBeTruthy()
    expect(onEntry.find((a) => a.el === layer)!.frames.at(-1)).toEqual({ opacity: 0 })
    onEntry.find((a) => a.el === layer)!.done()
    await flush()
    expect(entryCopy.querySelector('.thread-leaving-fill'), 'then one grey layer is left: the card\'s').toBeNull()
    expect(copies(ul)[0]!.querySelectorAll('.thread-leaving-fill').length).toBeLessThanOrEqual(1)
    await endAll()
    expect(ul.querySelector('[data-leaving]')).toBeNull()
    expect(rows(), 'one row, the card\'s').toEqual([expect.objectContaining({ threadId: 'both-0', played: true, kind: 'his', ended: 'done' })])
    expect(rows()[0]!.part).toBeUndefined()
    run.stop()
  })

  // 2026-12-05, a live recording: the answer grey, the whole card grey about 340 ms later (the
  // server's answer took the card), gone after about 4.1 s, two report rows.
  it('its card taken a moment later by the server\'s answer (no click on the card): one close, timed from his click, one row', async () => {
    const { ul, card, ol } = cardWithEntries('late-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('late-0', ['m1'], true)
    ol.children[1]!.remove()
    await flush()
    const entryCopy = ol.querySelector('[data-testid="thread-entry-leaving"]') as HTMLElement
    const clicked = fadesOf(entryCopy).find((a) => a.el === entryCopy)!.anim.startTime
    expect(clicked, 'the answer\'s close runs from his click').not.toBeNull()
    const real = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => real() + 340)
    try {
      card.remove()
      await flush()
      const copy = copies(ul)[0] as HTMLElement
      expect(copies(ul), 'one copy: the card\'s').toHaveLength(1)
      const box = fadesOf(copy).find((a) => a.el === copy && !a.cancelled)!
      expect(box.anim.startTime, 'the card\'s fade runs from his click, not from when the card went').toBe(clicked)
      expect(rows(), 'no row of the answer').toEqual([])
      await endAll()
      expect(rows(), 'one row: his close of the card').toEqual([expect.objectContaining({ threadId: 'late-0', played: true, kind: 'his', ended: 'done' })])
      expect(rows()[0]!.part).toBeUndefined()
    } finally {
      vi.restoreAllMocks()
      run.stop()
    }
  })

  it('his own Acknowledge of the card inside the answer\'s hold: the card\'s close runs from that newer click', async () => {
    const { ul, card, ol } = cardWithEntries('again-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('again-0', ['m1'], true)
    ol.children[1]!.remove()
    await flush()
    const entryCopy = ol.querySelector('[data-testid="thread-entry-leaving"]') as HTMLElement
    const clicked = Number(fadesOf(entryCopy).find((a) => a.el === entryCopy)!.anim.startTime)
    const real = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => real() + 500)
    try {
      parts.noteOwnLeave('again-0', true)
      card.remove()
      await flush()
      const copy = copies(ul)[0] as HTMLElement
      const box = fadesOf(copy).find((a) => a.el === copy && !a.cancelled)!
      expect(Number(box.anim.startTime) - clicked, 'from his click on the card, about 500 ms after the answer\'s').toBeGreaterThanOrEqual(400) // wall-clock-ok: a clock the test moves (performance.now skewed by 500 ms)
    } finally {
      vi.restoreAllMocks()
      run.stop()
    }
  })

  it('handed over while his answer holds (a task row\'s card, the chat\'s top: its root goes whole), the card\'s close goes on from his click', async () => {
    const { ul, ol } = cardWithEntries('hand-')
    // A root with its one card, as a task row's or the chat's top is.
    while (ul.children.length > 1) ul.lastElementChild!.remove()
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('hand-0', ['m1'], true)
    ol.children[1]!.remove()
    await flush()
    const entryCopy = ol.querySelector('[data-testid="thread-entry-leaving"]') as HTMLElement
    const clicked = fadesOf(entryCopy).find((a) => a.el === entryCopy)!.anim.startTime
    const h = run.handoff()
    expect(h?.ids).toEqual(['hand-0'])
    expect(h?.at, 'from his click, as the answer\'s close ran').toBe(clicked)
  })

  it('a card taken after his answer\'s copy left the flow closes on its own clock', async () => {
    const { ul, card, ol } = cardWithEntries('after-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('after-0', ['m1'], true)
    ol.children[1]!.remove()
    await flush()
    await runTimers((ms) => ms === COVER)
    const real = performance.now.bind(performance)
    vi.spyOn(performance, 'now').mockImplementation(() => real() + 3_400)
    try {
      card.remove()
      await flush()
      const copy = copies(ul)[0] as HTMLElement
      const box = fadesOf(copy).find((a) => a.el === copy && !a.cancelled)!
      expect(box.anim.startTime, 'an agent\'s close of its own, from now').toBeGreaterThanOrEqual(real() + 3_000)
    } finally {
      vi.restoreAllMocks()
      run.stop()
    }
  })
})

describe('a card another one takes the place of', () => {
  it('covers it during the hold, where what it covers takes no click (thread-close-motion.css), until it is gone', async () => {
    const ul = list(1, 'swap-')
    const run = motion.attachLeaveMotion(ul)
    const old = ul.children[0]!
    const next = document.createElement('li')
    next.setAttribute('data-testid', 'org-thread')
    next.setAttribute('data-thread-id', 'swap-next')
    ul.appendChild(next)
    old.remove()
    await flush()
    const copy = copies(ul)[0]!
    expect(copy.hasAttribute(parts.COVERS_ATTR)).toBe(true)
    // What follows it is what the rule takes the clicks from.
    expect(copy.nextElementSibling).toBe(next)
    await endAll()
    expect(copies(ul)).toHaveLength(0)
    run.stop()
  })

  it('drawn a frame later beside the grey box (the next thread above a chat), it waits unseen until the box leaves the flow', async () => {
    const ul = list(1, 'late-next-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnLeave('late-next-0', true)
    ul.children[0]!.remove()
    await flush()
    expect(copies(ul)).toHaveLength(1)
    const next = document.createElement('li')
    next.setAttribute('data-testid', 'org-thread')
    next.setAttribute('data-thread-id', 'late-next-1')
    ul.appendChild(next)
    await flush()
    expect(next.style.display, 'unseen in the hold').toBe('none')
    await runTimers((ms) => ms === COVER)
    expect(next.style.display || '', 'shown once the box leaves the flow').toBe('')
    await endAll()
    expect(copies(ul)).toHaveLength(0)
    run.stop()
  })

  it('the rule that takes those clicks is in the motion\'s style sheet', async () => {
    const fs = await import('node:fs')
    const css = fs.readFileSync('web/src/styles/thread-close-motion.css', 'utf8')
    expect(css).toMatch(/\[data-leaving\]\[data-covers\] ~ \* \{\s*pointer-events: none;/)
    expect(parts.COVERS_ATTR).toBe('data-covers')
  })
})

describe('the report, read by phase', () => {
  const at = 1_000
  const phases = { greyEnd: at + GREY_MS, fadeAt: at + FADE_AT_MS, coverAt: at + COVER }
  const every = (from: number, to: number, step = 16) => Array.from({ length: Math.floor((to - from) / step) }, (_, i) => from + (i + 1) * step)

  it('a long gap in the still hold is its longest, but no stutter of what moves', () => {
    const stamps = [...every(at, at + 1_000), ...every(at + 1_300, at + COVER + 400)]
    const r = readFrames(at, stamps, at + COVER + 400, phases)
    expect(r.longestGapPhase).toBe('hold')
    expect(r.longestGapMs).toBeGreaterThanOrEqual(300)
    expect(r.motionGapMs).toBeLessThanOrEqual(17)
  })

  it('a gap across the fade\'s start counts in the fade only from its start', () => {
    const stamps = [...every(at, at + FADE_AT_MS - 40), ...every(at + FADE_AT_MS + 80, at + COVER + 400)]
    const r = readFrames(at, stamps, at + COVER + 400, phases)
    expect(r.longestGapPhase).toBe('fade')
    expect(r.motionGapMs).toBeGreaterThanOrEqual(80)
    expect(r.motionGapMs).toBeLessThan(r.longestGapMs)
  })

  it('a gap in the glide is named so', () => {
    const stamps = [...every(at, at + COVER + 50), ...every(at + COVER + 200, at + COVER + 400)]
    const r = readFrames(at, stamps, at + COVER + 400, phases)
    expect(r.longestGapPhase).toBe('glide')
    expect(r.motionGapMs).toBe(r.longestGapMs)
  })
})
