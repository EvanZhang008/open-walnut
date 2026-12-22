/**
 * One leave, step by step (web/src/components/org/close-motion.ts, leave-motion.ts,
 * leave-motion-settle.ts, experiment threads_close_motion), on linkedom (tests/web/leave-motion-dom.ts).
 * No grey box is drawn and nothing stands still: the card fades from the leave, and
 *
 *  - nothing below moves until the card is faint (coverMs): it leaves the flow at once, the cards
 *    below held by a translate in their own style until the glide's time (nothing of them touched
 *    before), and the copy takes no click or focus;
 *  - the page's work on threads out while the fade is due holds the fade where it stands until it
 *    landed and two frames were drawn, at most SETTLE_MAX_MS; the row says the wait as played;
 *  - a refusal brings the card back at once, with no copy left;
 *  - two leaves a moment apart each run their own clock;
 *  - a run that stops while it fades (his tab, the chat closed) or hands its close over leaves no copy,
 *    no clock and no frame counter running;
 *  - a card held for his pointer that he lets go closes up only at its plan's time; his own leave is
 *    never held for it;
 *  - one answer he acknowledged alone leaves its card the same way, and when the card leaves meanwhile
 *    only the card's close plays;
 *  - a card another one takes the place of covers it while it fades, which takes no click there; one
 *    drawn beside it a frame later (the next thread above a chat) waits unseen until it leaves the flow;
 *  - the report reads its frames by phase: a gap while the fade waits is no stutter.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FADE_MS, SETTLE_MAX_MS, closeFrames, closePlan, coverMs } from '../../web/src/components/org/close-motion'
import { readFrames } from '../../web/src/components/org/leave-motion-report'
import { dom, flush, frames, glides, installPage, list, page, runTimers } from './leave-motion-dom'

const logged = vi.hoisted(() => [] as Array<{ msg: string; data: Record<string, unknown> }>)
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: (_s: string, msg: string, data: Record<string, unknown>) => { logged.push({ msg, data }) }, warn: () => {}, error: () => {} } }))
vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

const { window, document } = dom
const COVER = coverMs()
/** The clock that lets the copy leave the flow: no wait any more, since the fade starts at the leave. */
const LEAVES = 0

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

describe('one leave', () => {
  it('fades the card where it stands from the leave, nothing below moving until it is faint, then the cards below glide', async () => {
    const ul = list(5, 'hold-')
    const run = motion.attachLeaveMotion(ul)
    ul.children[1]!.remove()
    await flush()
    const copy = copies(ul)[0] as HTMLElement
    expect(copy).toBeTruthy()
    // In the flow, where it stood: the second row still, no grey box over it.
    expect(ul.children[1]).toBe(copy)
    expect(copy.style.position).not.toBe('absolute')
    expect(copy.querySelector('.thread-leaving-fill, .thread-leaving-label')).toBeNull()
    // It takes no click and no focus, and reads as nothing.
    expect(copy.inert).toBe(true)
    expect(copy.style.pointerEvents).toBe('none')
    expect(copy.getAttribute('aria-hidden')).toBe('true')
    // One opacity fade from the close, on the card's clock: it starts at the leave, never standing still.
    const fade = page.played.find((a) => a.el === copy && a.frames.length)!
    expect(fade.duration).toBe(FADE_MS)
    expect(fade.frames).toEqual(closeFrames(closePlan(1, 'full')!))
    expect(page.played.filter((a) => a.el === copy && a.frames.length), 'one fade, nothing else drawn over it').toHaveLength(1)
    // Nothing of the cards below is touched meanwhile (a layer of their own would draw them anew).
    expect(Array.from(ul.children).slice(2).every((c) => !(c as HTMLElement).style.willChange && !(c as HTMLElement).style.translate)).toBe(true)
    // It leaves the flow at once (the layout lands while nothing moves); the cards below are held where
    // they stood by a translate in their own style until the glide's time, then glide.
    await runTimers((ms) => ms === LEAVES)
    expect(copy.style.position).toBe('absolute')
    expect(glides()).toEqual([])
    const below = Array.from(ul.children).slice(2) as HTMLElement[]
    expect(below.map((c) => c.style.translate)).toEqual(below.map(() => '0 60px'))
    const waits = page.played.filter((a) => !a.frames.length && below.includes(a.el as HTMLElement))
    expect(waits.length).toBe(below.length)
    // They wait until the card is faint, not a moment less.
    for (const w of waits) expect(w.duration).toBeCloseTo(coverMs(), 3)
    for (const w of waits) w.done()
    await flush()
    expect(glides().map((a) => a.el)).toEqual(below)
    expect(below.every((c) => !c.style.translate), 'the glide takes over from the held style').toBe(true)
    await endAll()
    expect(copies(ul)).toHaveLength(0)
    expect(Array.from(ul.children).every((c) => !(c as HTMLElement).style.willChange && !(c as HTMLElement).style.translate), 'nothing of it left').toBe(true)
    expect(rows()[0]).toMatchObject({ played: true, kind: 'agent', holdMs: 0, ended: 'done' })
    run.stop()
  })

  // The page's work on threads out at the leave holds the fade at its start (leave-motion-settle.ts guardFade).
  it('holds the fade while the page\'s work on threads is out at the leave, until it landed and was painted', async () => {
    const ul = list(5, 'busy-')
    const run = motion.attachLeaveMotion(ul)
    // The row's holdMs is the page clock across the wait. Every step here runs in microtasks, so
    // on a fast machine the real wait is under half a millisecond and rounds to 0 (CI, 2026-12-08):
    // the test moves the page clock 40 ms while the work is out instead.
    const real = performance.now.bind(performance)
    let ahead = 0
    vi.spyOn(performance, 'now').mockImplementation(() => real() + ahead)
    try {
      const landed = work.threadsWorkBegin()
      ul.children[1]!.remove()
      await flush()
      const copy = copies(ul)[0]!
      await runTimers((ms) => ms === LEAVES)
      expect(fadesOf(copy).length).toBeGreaterThan(0)
      expect(fadesOf(copy).every((a) => a.paused), 'the fades wait where they are').toBe(true)
      // Its clock to closing up waits with them.
      await runTimers((ms) => ms === COVER)
      expect(glides()).toEqual([])
      ahead += 40
      landed()
      await flush()
      // Landed: the fade waits two frames more, for its redraw to be painted.
      expect(fadesOf(copy).every((a) => a.paused)).toBe(true)
      await frames(2)
      expect(fadesOf(copy).some((a) => a.paused)).toBe(false)
      await runTimers((ms) => ms === COVER)
      expect(glides().length).toBeGreaterThan(0)
      await endAll()
      expect(rows()[0]!.holdMs as number, 'the row says the wait, as long as the work was out').toBeGreaterThanOrEqual(40)
    } finally {
      vi.restoreAllMocks()
      run.stop()
    }
  })

  it('work that starts once the fade plays never stops it halfway', async () => {
    const ul = list(5, 'late-')
    const run = motion.attachLeaveMotion(ul)
    ul.children[1]!.remove()
    await flush()
    const copy = copies(ul)[0]!
    await runTimers((ms) => ms === LEAVES)
    expect(fadesOf(copy).some((a) => a.paused)).toBe(false)
    const landed = work.threadsWorkBegin()
    expect(fadesOf(copy).some((a) => a.paused)).toBe(false)
    landed()
    await endAll()
    run.stop()
  })

  it('a refusal while it fades brings the card back at once, with no copy left', async () => {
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
    // The first closes up; the second still fades in the flow.
    clocks[0]!.done()
    await flush()
    const copy = (id: string) => ul.querySelector(`[data-leaving-id="${id}"]`) as HTMLElement
    expect(copy('two-1').style.position).toBe('absolute')
    expect(copy('two-3').style.position).not.toBe('absolute')
    // By design: the second keeps its own room and clock, and the room the first gave up closes over
    // it as over every row below, so its fading card glides up with them (its own fade untouched).
    expect(glides().map((a) => a.el)).toContain(copy('two-3'))
    expect(clocks[1]!.cancelled || clocks[1]!.ended, 'its own clock runs on').toBe(false)
    await endAll()
    expect(copies(ul)).toHaveLength(0)
    run.stop()
  })
})

describe('a run that ends while the card fades', () => {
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
    await runTimers((ms) => ms === LEAVES)
    await runTimers((ms) => ms === COVER)
    expect(glides().length, 'the rows below close up, the pointer still on the card below').toBeGreaterThan(0)
    await endAll()
    expect(rows()).toEqual([expect.objectContaining({ threadId: 'own-1', played: true, kind: 'his', ended: 'done' })])
    page.pointAt = null
    page.hoverOn = null
    run.stop()
  })

  it('let go while it fades, it closes up only at its plan\'s time', async () => {
    const ul = list(6, 'grip-')
    const run = motion.attachLeaveMotion(ul)
    page.pointAt = ul.children[3]!
    page.hoverOn = page.pointAt
    document.dispatchEvent(Object.assign(new window.Event('pointermove'), { clientX: 10, clientY: 200, pointerType: 'mouse' }))
    ul.children[1]!.remove()
    await flush()
    expect(copies(ul)).toHaveLength(1)
    // His pointer leaves the list a moment into the fade: the rows below still wait until it is faint.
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
  it('fades in its card, then the rest of the card closes up; the row says it was an answer', async () => {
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
    expect(glides()).toEqual([])
    await runTimers((ms) => ms === LEAVES)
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

  it('when its card leaves while it fades, only the card\'s close plays, the answer going with it', async () => {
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
    // Its own fades stopped (the card's fade is the one that plays), and no grey layer was ever drawn.
    const onEntry = page.played.filter((a) => a.frames.length && (a.el === entryCopy || entryCopy.contains(a.el)))
    expect(onEntry.length).toBeGreaterThan(0)
    for (const a of onEntry) expect(a.cancelled, 'the answer\'s own fade stopped').toBe(true)
    expect(copies(ul)[0]!.querySelectorAll('.thread-leaving-fill, .thread-leaving-label')).toHaveLength(0)
    expect(page.played.filter((a) => a.el === copies(ul)[0] && a.frames.length && !a.cancelled), 'the card\'s one fade plays').toHaveLength(1)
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

  it('his own Acknowledge of the card inside the answer\'s fade: the card\'s close runs from that newer click', async () => {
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

  it('handed over while his answer fades (a task row\'s card, the chat\'s top: its root goes whole), the card\'s close goes on from his click', async () => {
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
  it('covers it while it fades, where what it covers takes no click (thread-close-motion.css), until it is gone', async () => {
    const ul = list(1, 'swap-')
    const run = motion.attachLeaveMotion(ul)
    const old = ul.children[0]!
    const next = document.createElement('li')
    next.setAttribute('data-testid', 'org-thread')
    next.setAttribute('data-thread-id', 'swap-next')
    ul.appendChild(next)
    expect(ul.hasAttribute(parts.COVER_LIST_ATTR), 'a list that was not drawn with the mark').toBe(false)
    old.remove()
    await flush()
    const copy = copies(ul)[0]!
    expect(copy.hasAttribute(parts.COVERS_ATTR)).toBe(true)
    // What follows it is what the rule takes the clicks from.
    expect(copy.nextElementSibling).toBe(next)
    // The rule asks the children of a marked list only: the copy's list is one.
    expect(copy.parentElement, 'the copy stands in the list').toBe(ul)
    expect(ul.hasAttribute(parts.COVER_LIST_ATTR), 'the list of a copy that covers is marked, here by the swap').toBe(true)
    await endAll()
    expect(copies(ul)).toHaveLength(0)
    // The mark stays (leave-motion-names.ts says why): nothing reads it without a copy.
    expect(ul.hasAttribute(parts.COVER_LIST_ATTR)).toBe(true)
    run.stop()
  })

  it('drawn a frame later beside the fading card (the next thread above a chat), it waits unseen until the card leaves the flow', async () => {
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
    expect(next.style.display, 'unseen while the card fades').toBe('none')
    await runTimers((ms) => ms === COVER)
    expect(next.style.display || '', 'shown once the card leaves the flow').toBe('')
    await endAll()
    expect(copies(ul)).toHaveLength(0)
    run.stop()
  })

  it('the rule that takes those clicks is in the motion\'s style sheet', async () => {
    const fs = await import('node:fs')
    const css = fs.readFileSync('web/src/styles/thread-close-motion.css', 'utf8')
    expect(css).toMatch(/\[data-leaving\]\[data-covers\] ~ :where\(\[data-cover-list\] > \*\) \{\s*pointer-events: none;/)
    expect(parts.COVERS_ATTR).toBe('data-covers')
    expect(parts.COVER_LIST_ATTR).toBe('data-cover-list')
  })

  it('a list drawn with the mark, as every list of thread cards is, has nothing written on it by a swap', async () => {
    const ul = list(1, 'drawn-')
    for (const [name, value] of Object.entries(parts.COVER_LIST_PROPS)) ul.setAttribute(name, value)
    const run = motion.attachLeaveMotion(ul)
    const next = document.createElement('li')
    next.setAttribute('data-testid', 'org-thread')
    next.setAttribute('data-thread-id', 'drawn-next')
    ul.appendChild(next)
    // A browser styles every element under a list again when this mark is newly written on it: none is written here.
    const written: string[] = []
    const set = ul.setAttribute.bind(ul)
    ul.setAttribute = (name: string, value: string) => { written.push(name); set(name, value) }
    ul.children[0]!.remove()
    await flush()
    const copy = copies(ul)[0]!
    expect(copy.hasAttribute(parts.COVERS_ATTR)).toBe(true)
    expect(copy.parentElement).toBe(ul)
    expect(written.filter((name) => name === parts.COVER_LIST_ATTR), 'the list mark written by the swap').toEqual([])
    expect(ul.hasAttribute(parts.COVER_LIST_ATTR)).toBe(true)
    await endAll()
    run.stop()
  })

  it('every list of thread cards is drawn with the mark', async () => {
    const fs = await import('node:fs')
    expect(parts.COVER_LIST_PROPS).toEqual({ [parts.COVER_LIST_ATTR]: '' })
    const drawn: string[] = []
    for (const file of (await import('./css-scan')).walk('web/src', ['.tsx'])) {
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        // An element whose class begins with the list's: the tag it is written in, up to its end.
        for (const tag of line.match(/<[a-z]+\b[^>]*\bclassName=(?:"|\{`|\{')org-thread-list\b[^>]*>/g) ?? []) drawn.push(`${file}:${i + 1}: ${tag}`)
      })
    }
    expect(drawn.length, 'the lists of thread cards were read').toBeGreaterThanOrEqual(10)
    expect(drawn.filter((d) => !/\{\.\.\.COVER_LIST_PROPS\}/.test(d)), 'a list of thread cards drawn without the mark: its first swap writes it, and the browser styles the whole list again in that frame. Spread COVER_LIST_PROPS on it (components/org/leave-motion-names.ts)').toEqual([])
  })

  it('every place that marks a copy as covering sees to its list first, in the same statement', async () => {
    // The rule matches under a marked list only: a copy marked with its list left bare would let the clicks through.
    const fs = await import('node:fs')
    const writes: string[] = []
    const named: string[] = []
    for (const file of (await import('./css-scan')).walk('web/src', ['.ts', '.tsx'])) {
      fs.readFileSync(file, 'utf8').split('\n').forEach((line, i) => {
        // Any way of putting the attribute on an element: by the name's constant, by the word itself, by the element's dataset.
        if (/(?:set|toggle)Attribute(?:NS)?\(\s*(?:[^,)]*,\s*)?(?:COVERS_ATTR\b|['"`]data-covers['"`])/.test(line) || /\bdataset\s*(?:\.\s*covers\b|\[\s*['"`]covers['"`]\s*\])/.test(line)) writes.push(`${file}:${i + 1}: ${line.trim()}`)
        if (/['"`]data-covers['"`]/.test(line)) named.push(file)
      })
    }
    expect(writes.length, 'the swap marks its copy').toBeGreaterThan(0)
    expect(writes.filter((w) => !/markCoverList\(out\.parentElement\); out\.setAttribute\(COVERS_ATTR, ''\)/.test(w))).toEqual([])
    // The word itself is written once, where it is named: everywhere else says COVERS_ATTR, which the lines above read.
    expect(named).toEqual(['web/src/components/org/leave-motion-names.ts'])
    const run = fs.readFileSync('web/src/components/org/leave-motion.ts', 'utf8')
    expect(run).toMatch(/function markCoverList\(list: Element \| null\): void \{\s*if \(list && !list\.hasAttribute\(COVER_LIST_ATTR\)\) list\.setAttribute\(COVER_LIST_ATTR, ''\);\s*\}/)
  })
})

describe('the report, read by phase', () => {
  const at = 1_000
  /** The fade began `waited` ms after the leave (it waited for the page's work); the glide `coverMs()` after it. */
  const phasesOf = (waited: number) => ({ fadeAt: at + waited, coverAt: at + waited + COVER })
  const every = (from: number, to: number, step = 16) => Array.from({ length: Math.floor((to - from) / step) }, (_, i) => from + (i + 1) * step)

  it('a long gap while the fade waits is its longest, but no stutter of what moves', () => {
    const waited = 1_900
    const stamps = [...every(at, at + 1_000), ...every(at + 1_300, at + waited + COVER + 400)]
    const r = readFrames(at, stamps, at + waited + COVER + 400, phasesOf(waited))
    expect(r.longestGapPhase).toBe('hold')
    expect(r.longestGapMs).toBeGreaterThanOrEqual(300)
    expect(r.motionGapMs).toBeLessThanOrEqual(17)
  })

  it('a gap across the fade\'s start counts in the fade only from its start', () => {
    const waited = 1_900
    const stamps = [...every(at, at + waited - 40), ...every(at + waited + 80, at + waited + COVER + 400)]
    const r = readFrames(at, stamps, at + waited + COVER + 400, phasesOf(waited))
    expect(r.longestGapPhase).toBe('fade')
    expect(r.motionGapMs).toBeGreaterThanOrEqual(80)
    expect(r.motionGapMs).toBeLessThan(r.longestGapMs)
  })

  it('with no wait the fade is the first phase: a gap from the leave is a gap in the fade', () => {
    const stamps = every(at + 100, at + COVER + 400)
    const r = readFrames(at, stamps, at + COVER + 400, phasesOf(0))
    expect(r.longestGapPhase).toBe('fade')
    expect(r.motionGapMs).toBe(r.longestGapMs)
  })

  it('a gap in the glide is named so', () => {
    const stamps = [...every(at, at + COVER + 50), ...every(at + COVER + 200, at + COVER + 400)]
    const r = readFrames(at, stamps, at + COVER + 400, phasesOf(0))
    expect(r.longestGapPhase).toBe('glide')
    expect(r.motionGapMs).toBe(r.longestGapMs)
  })
})
