/**
 * Closes that overlap, and closes that never end (web/src/components/org/leave-motion-run.ts armFlip,
 * dropHolds, settle; leave-motion-parts.ts layerOn), on linkedom (tests/web/leave-motion-dom.ts):
 *
 *  - nothing below a fading card is touched before it leaves the flow, and the cards below one that left
 *    are held by a translate in their own style (holdStill), one hold a card at a time: two or three
 *    leaves that overlap, ending in every order, cut short, undone after one left the flow, stopped or
 *    handed over in the middle, or with a new card drawn meanwhile, leave no style, keeper or copy behind;
 *  - a close whose animations a browser leaves stuck (finished, yet "paused" or "running") reads
 *    again a frame on, never in the same task, and ends cut short at its bound;
 *  - a card of a height with a part of a pixel keeps that height at the click, and as it leaves the
 *    flow a keeper holds the part of a pixel, so the cards below move by whole pixels;
 *  - a card folded to its line: the fold plays nothing, and the line leaves with a card's close;
 *  - his own leave redrawn as a line of its thread (its move's line): the copy plays, the line waits
 *    unseen until it leaves the flow; a line of no leave of his takes the copy away as before.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { FADE_AT_MS, FLIP_AHEAD_MS } from '../../web/src/components/org/close-motion'
import { dom, flush, frames, installPage, list, page, type Played } from './leave-motion-dom'

const logged = vi.hoisted(() => [] as Array<{ msg: string; data: Record<string, unknown> }>)
vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: (_s: string, msg: string, data: Record<string, unknown>) => { logged.push({ msg, data }) }, warn: () => {}, error: () => {} } }))
vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

const { document } = dom
/** The clock that lets a copy leave the flow: no still hold is left to wait out, so it is as short as can be (armFlip). */
const FLIP_AT = Math.max(0, FADE_AT_MS - FLIP_AHEAD_MS)

let motion: typeof import('../../web/src/components/org/leave-motion')
let parts: typeof import('../../web/src/components/org/leave-motion-parts')

installPage()
beforeAll(async () => {
  parts = await import('../../web/src/components/org/leave-motion-parts')
  motion = await import('../../web/src/components/org/leave-motion')
})
// The page's clock, moved on by a test (a close's bound) without waiting for it.
let skew = 0
beforeEach(() => {
  logged.length = 0
  page.heldFrames = []
  skew = 0
  const real = performance.now.bind(performance)
  vi.spyOn(performance, 'now').mockImplementation(() => real() + skew)
})
afterEach(() => { vi.restoreAllMocks() })

const rows = () => logged.filter((r) => r.msg === 'card left with the close motion').map((r) => r.data)
const copyOf = (ul: Element, id: string) => ul.querySelector(`[data-leaving-id="${id}"]`) as HTMLElement
const isGlide = (a: Played) => a.frames.some((k) => 'translate' in k)

/** What the motion may set on an element of the list: none of it is left once it is over. */
const SET = ['willChange', 'isolation', 'translate', 'clipPath', 'position'] as const
const setOn = (el: HTMLElement) => SET.filter((k) => el.style[k]).map((k) => `${k}=${el.style[k]}`)
/** Nothing the motion set is left in the page: no copy, keeper or layer drawn over a card, no style on any element of the list. */
function clean(): void {
  const app = document.getElementById('app')!
  expect(app.querySelectorAll('[data-leaving]').length, 'no copy or keeper').toBe(0)
  expect(app.querySelectorAll('.thread-leaving-fill').length, 'no layer drawn over a card').toBe(0)
  const left = Array.from(app.querySelectorAll<HTMLElement>('*')).filter((el) => setOn(el).length)
  expect(left.map((el) => `${el.tagName} ${el.getAttribute('data-thread-id')} ${setOn(el).join(' ')}`), 'nothing left on any element').toEqual([])
}

/** Ends one close: its flip, then its own fades and clocks and the glides it started. */
async function endOne(copy: HTMLElement): Promise<void> {
  const flips = page.played.filter((a) => a.el === copy && !a.frames.length && a.duration === FLIP_AT && !a.cancelled)
  const from = flips[0]?.ended ? Infinity : page.played.length
  for (const a of flips) a.done()
  await flush()
  // Its holds and glides: what started from its flip on (flipped already by the test: since its flip clock).
  const since = from === Infinity ? page.played.indexOf(flips[0]!) : from
  for (let i = 0; i < 4; i++) {
    for (const [k, a] of page.played.entries()) {
      if (a.paused || a.cancelled || a.ended) continue
      if (a.el === copy || copy.contains(a.el) || k >= since) a.done()
    }
    await frames()
  }
}

/** A list of `n` cards with the cards at `at` leaving one after another, each in its own commit. */
async function leaving(prefix: string, n: number, at: number[]) {
  const ul = list(n, prefix)
  const run = motion.attachLeaveMotion(ul)
  for (const i of at) { ul.children[i]!.remove(); await flush() }
  const copies = at.map((i) => copyOf(ul, `${prefix}${i}`))
  expect(copies.every(Boolean)).toBe(true)
  return { ul, run, copies }
}

const orders = (n: number): number[][] => n <= 1 ? [[0]] : orders(n - 1).flatMap((o) => o.map((_, k) => [...o.slice(0, k), n - 1, ...o.slice(k)]).concat([[...o, n - 1]]))

describe('the cards below a close are held by one close at a time, and nothing is left', () => {
  for (const n of [2, 3]) {
    for (const order of orders(n)) {
      it(`${n} leaves that overlap, ending in the order ${order.join(', ')}, leave nothing behind`, async () => {
        const { ul, run, copies } = await leaving(`ov${n}${order.join('')}-`, 7, [1, 3, 5].slice(0, n))
        // While they fade, nothing below them is touched.
        expect((Array.from(ul.children) as HTMLElement[]).filter((c) => !c.hasAttribute('data-leaving')).flatMap(setOn)).toEqual([])
        for (const k of order) {
          await endOne(copies[k]!)
          expect(copies[k]!.isConnected, `close ${k} ended`).toBe(false)
        }
        clean()
        expect(rows().map((r) => r.ended)).toEqual(order.map(() => 'done'))
        run.stop()
      })
    }
  }

  it('one cut short while it fades (a refusal) while two others hold: nothing is left', async () => {
    const { ul, run, copies } = await leaving('cut-', 7, [1, 3, 5])
    const back = document.createElement('li')
    back.setAttribute('data-testid', 'org-thread')
    back.setAttribute('data-thread-id', 'cut-3')
    ul.insertBefore(back, copies[1]!)
    await flush()
    expect(copies[1]!.isConnected).toBe(false)
    await endOne(copies[2]!)
    await endOne(copies[0]!)
    clean()
    expect(rows().map((r) => r.ended).sort()).toEqual(['cut short', 'done', 'done'])
    run.stop()
  })

  it('one undone after it left the flow (its card drawn again), the other holding: none is left', async () => {
    const { ul, run, copies } = await leaving('undo-', 6, [1, 3])
    for (const a of page.played) if (a.el === copies[0] && !a.frames.length && a.duration === FLIP_AT) a.done()
    await flush()
    expect(copies[0]!.style.position).toBe('absolute')
    const back = document.createElement('li')
    back.setAttribute('data-testid', 'org-thread')
    back.setAttribute('data-thread-id', 'undo-1')
    ul.insertBefore(back, ul.children[1]!)
    await flush()
    expect(copies[0]!.isConnected).toBe(false)
    await endOne(copies[1]!)
    clean()
    run.stop()
  })

  it('a close cut short after a later one took a card from it never lets go of that card', async () => {
    const { ul, run, copies } = await leaving('taken-', 6, [1, 3])
    const flip = (copy: HTMLElement) => { for (const a of page.played) if (a.el === copy && !a.frames.length && a.duration === FLIP_AT) a.done() }
    flip(copies[0]!)
    await flush()
    flip(copies[1]!)
    await flush()
    const last = ul.lastElementChild as HTMLElement
    const held = last.style.translate
    expect(held, 'held by the second close').toMatch(/^0 \d+px$/)
    // The first one's card drawn again: its close is cut short, its holds let go, but not that one.
    const back = document.createElement('li')
    back.setAttribute('data-testid', 'org-thread')
    back.setAttribute('data-thread-id', 'taken-1')
    ul.insertBefore(back, copies[0]!)
    await flush()
    expect(copies[0]!.isConnected).toBe(false)
    expect(last.style.translate, 'still held by the second close').toBe(held)
    await endOne(copies[1]!)
    clean()
    run.stop()
  })

  it('stopped in the middle (the surface unmounts) with two holding: none is left', async () => {
    const { run } = await leaving('unmount-', 6, [1, 3])
    run.stop()
    await flush()
    clean()
  })

  it('handed over in the middle (its root goes whole): its holds go, the copy stays for the run that takes it', async () => {
    const { ul, run, copies } = await leaving('handed-', 4, [1])
    run.handoff()
    await flush()
    expect(copies[0]!.isConnected).toBe(true)
    const left = Array.from(ul.querySelectorAll<HTMLElement>('*')).filter((el) => !el.closest('[data-leaving]')).flatMap(setOn)
    expect(left).toEqual([])
    ul.remove()
  })

  it('a new card drawn above and below while it fades: none is left once it ends', async () => {
    const { ul, run, copies } = await leaving('arrive-', 5, [2])
    for (const [id, before] of [['arrive-top', ul.firstElementChild], ['arrive-end', null]] as const) {
      const li = document.createElement('li')
      li.setAttribute('data-testid', 'org-thread')
      li.setAttribute('data-thread-id', id)
      ul.insertBefore(li, before)
      await flush()
    }
    expect(copies[0]!.isConnected).toBe(true)
    await endOne(copies[0]!)
    clean()
    run.stop()
  })
})

describe('a card folded to its line (thread-fold.tsx)', () => {
  it('the fold plays nothing; when its thread then goes, the line closes as a card does', async () => {
    const ul = list(4, 'fold-')
    const run = motion.attachLeaveMotion(ul)
    // His x: React draws the folded line in place of the card, in one commit.
    const card = ul.children[1]!
    const line = document.createElement('li')
    line.setAttribute('data-testid', 'org-thread')
    line.setAttribute('data-thread-id', 'fold-1')
    line.className = 'org-thread-folded'
    ul.insertBefore(line, card)
    card.remove()
    await flush()
    await frames(2)
    expect(ul.querySelectorAll('[data-leaving]').length, 'a fold is no leave').toBe(0)
    expect(rows()).toEqual([])
    // Its thread closes elsewhere: the line goes, and fades as a card does.
    line.remove()
    await flush()
    const copy = copyOf(ul, 'fold-1')
    expect(copy?.classList.contains('org-thread-folded')).toBe(true)
    expect(copy.querySelector('.thread-leaving-fill, .thread-leaving-label'), 'no grey box over it').toBeNull()
    expect(page.played.filter((a) => a.el === copy && a.frames.length), 'one fade, as a card has').toHaveLength(1)
    await endOne(copy)
    clean()
    expect(rows()).toEqual([expect.objectContaining({ played: true, ended: 'done' })])
    run.stop()
  })
})

describe('his own leave redrawn as a line of its thread', () => {
  it('his Acknowledge of a card\'s answer moves it to its line in another group: the copy fades, the line waits unseen until it leaves the flow', async () => {
    const ul = list(4, 'moved-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('moved-1', ['m1'], true)
    // The card goes, and its move's line ("Moved to Working") is drawn in its place, in one commit.
    const card = ul.children[1]!
    const note = document.createElement('li')
    note.setAttribute('data-testid', 'org-thread-move-note')
    note.setAttribute('data-moved-id', 'moved-1')
    ul.insertBefore(note, card)
    card.remove()
    await flush()
    await frames(2)
    const copy = copyOf(ul, 'moved-1')
    expect(copy, 'his leave plays its close').toBeTruthy()
    expect(note.style.display, 'the line waits unseen').toBe('none')
    await endOne(copy)
    expect(note.style.display || '', 'shown again once the copy left the flow').toBe('')
    expect(rows()).toEqual([expect.objectContaining({ played: true, kind: 'his', ended: 'done' })])
    run.stop()
  })

  // 2026-12-05, a live recording: his whole-card Acknowledge drew its thread's folded line in Waiting
  // (waiting unseen), the server's answer took that line away 680 ms later, and it came back as a
  // second copy of its own, shown when the first copy left the flow.
  it('the line his leave drew, taken away while it waits unseen, goes with no copy of its own', async () => {
    const ul = list(4, 'unseen-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('unseen-1', ['m1'], true)
    const card = ul.children[1]!
    // The card goes, and its thread's folded line is drawn further down, in one commit.
    const line = document.createElement('li')
    line.setAttribute('data-testid', 'org-thread')
    line.setAttribute('data-thread-id', 'unseen-1')
    line.setAttribute('data-user-folded', '')
    ul.appendChild(line)
    card.remove()
    await flush()
    await frames(2)
    const copy = copyOf(ul, 'unseen-1')
    expect(copy, 'his leave plays its close').toBeTruthy()
    expect(line.style.display, 'the line waits unseen').toBe('none')
    // The server's answer takes the line away while it still waits.
    line.remove()
    await flush()
    await frames(2)
    expect(ul.querySelectorAll('[data-leaving]').length, 'one copy: the card\'s').toBe(1)
    expect(line.isConnected, 'the line is not put back').toBe(false)
    await endOne(copy)
    expect(ul.querySelectorAll('[data-leaving]').length, 'nothing left once the copy went').toBe(0)
    expect(rows()).toEqual([expect.objectContaining({ played: true, kind: 'his', ended: 'done' })])
    run.stop()
  })

  // 2026-12-05, a live recording in dark: the commit ended after the frame had begun, so that frame's
  // clock read before his action's stamp, a layer that starts away from its resting look had no keyframe
  // yet and was drawn whole (its own style), then part-way in the next frame, then whole again. The
  // fade now starts at the resting look (opacity 1), so there is nothing to draw in another one; the
  // rule stays for anything that does start away from it.
  it('every animation on the close\'s clock starts at its resting look or fills its first keyframe backwards', async () => {
    const ul = list(4, 'clock-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('clock-1', ['m1'], true)
    const from = page.played.length
    ul.children[1]!.remove()
    await flush()
    await frames(2)
    const timed = page.played.slice(from).filter((a) => a.anim.startTime !== null && a.frames.length > 0)
    expect(timed.length, 'the card\'s fade is on the clock').toBeGreaterThan(0)
    expect(timed.some((a) => (a.el as HTMLElement).classList?.contains('thread-leaving-fill')), 'no grey layer').toBe(false)
    for (const a of timed) {
      const first = a.frames[0]!
      if ('opacity' in first && Number(first.opacity) !== 1) expect(a.opts.fill, `${(a.el as HTMLElement).className || a.el.tagName}: fills its first keyframe backwards`).toMatch(/^(both|backwards)$/)
      else expect(Number(first.opacity ?? 1), 'starts at the resting look').toBe(1)
    }
    run.stop()
  })

  it('a line that is not his own leave\'s (an agent move) still takes the copy away', async () => {
    const ul = list(4, 'agentmove-')
    const run = motion.attachLeaveMotion(ul)
    const card = ul.children[1]!
    const note = document.createElement('li')
    note.setAttribute('data-testid', 'org-thread-move-note')
    note.setAttribute('data-moved-id', 'agentmove-1')
    ul.insertBefore(note, card)
    card.remove()
    await flush()
    await frames(2)
    expect(ul.querySelectorAll('[data-leaving]').length).toBe(0)
    expect(note.style.display || '').toBe('')
    run.stop()
  })
})

describe('a close whose animations never end', () => {
  // Its bound is a clock of its own (setTimeout): faked here, moved on by the test.
  beforeEach(() => { vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] }) })
  afterEach(() => { vi.useRealTimers() })

  it('a finished that never settles (an animation paused for good): at its bound the copy goes, nothing is held, nothing stays scheduled', async () => {
    const { ul, run, copies } = await leaving('hang-', 5, [1])
    const copy = copies[0]!
    for (const a of page.played) if (a.el === copy && !a.frames.length && a.duration === FLIP_AT) a.done()
    await flush()
    // A card below held where it stood until its glide, its wait paused for good: its `finished` never settles.
    const below = ul.children[3] as HTMLElement
    expect(below.style.translate).toMatch(/^0 \d+px$/)
    const wait = page.played.find((a) => a.el === below && !a.frames.length)!
    wait.hang = true
    wait.paused = true
    const fade = page.played.find((a) => a.el === copy && a.frames.length)!
    fade.hang = true
    fade.paused = true
    for (const a of page.played) if (!a.hang && !a.cancelled && !a.ended) a.done()
    await frames(3)
    expect(copy.isConnected, 'still on, its animations never settled').toBe(true)
    expect(rows()).toEqual([])
    vi.advanceTimersByTime(60_000)
    await flush()
    expect(rows()).toEqual([expect.objectContaining({ played: true, ended: 'cut short' })])
    clean()
    expect(vi.getTimerCount(), 'nothing of it stays scheduled').toBe(0)
    const after = page.frameAsks
    await frames(3)
    expect(page.frameAsks, 'nothing reads again after it ended').toBe(after)
    run.stop()
  })

  for (const stuck of ['paused', 'running'] as const) {
    it(`finished yet "${stuck}": it reads again once a frame, never in the same task, and ends cut short at its bound`, async () => {
      const { run, copies } = await leaving(`stuck-${stuck}-`, 4, [1])
      const copy = copies[0]!
      // What a browser left stuck: its `finished` settles, its play state never does.
      const fade = page.played.find((a) => a.el === copy && a.frames.length)!
      fade.stuck = stuck
      await endOne(copy)
      expect(fade.ended).toBe(true)
      expect(rows(), 'still on, waiting for the stuck one').toEqual([])
      const asked = page.frameAsks
      for (let i = 0; i < 200; i++) await Promise.resolve()
      expect(page.frameAsks - asked, 'no read again within the same task').toBe(0)
      await frames(3)
      expect(rows()).toEqual([])
      vi.advanceTimersByTime(60_000)
      await flush()
      expect(rows()).toEqual([expect.objectContaining({ played: true, ended: 'cut short' })])
      expect(vi.getTimerCount(), 'nothing of it stays scheduled').toBe(0)
      clean()
      const after = page.frameAsks
      await frames(3)
      expect(page.frameAsks, 'nothing reads again after it ended').toBe(after)
      run.stop()
    })
  }
})

describe('a card of a height with a part of a pixel', () => {
  it('keeps its exact height at the click, and as it leaves the flow the cards below move by whole pixels', async () => {
    const ul = list(4, 'frac-')
    ul.children[1]!.setAttribute('data-h', '50.5')
    const run = motion.attachLeaveMotion(ul)
    ul.children[1]!.remove()
    await flush()
    const copy = copyOf(ul, 'frac-1')
    expect(copy.style.height || '', 'its own height, nothing set at the click').toBe('')
    // Its keeper is in the list from the leave, with no height: nothing moves.
    const kept = ul.querySelector('[data-testid="thread-leaving-keeper"]') as HTMLElement
    expect(kept?.nextElementSibling).toBe(copy)
    expect(kept.style.height).toBe('0px')
    expect(kept.tagName, 'an item of its list').toBe('LI')
    for (const a of page.played) if (a.el === copy && !a.frames.length && a.duration === FLIP_AT) a.done()
    await flush()
    const keeper = ul.querySelector('[data-testid="thread-leaving-keeper"]') as HTMLElement
    expect(keeper, 'a keeper of its part of a pixel, the same one').toBe(kept)
    expect(keeper.nextElementSibling).toBe(copy)
    expect(keeper.style.height).toBe('0.5px')
    expect(keeper.hasAttribute(parts.LEAVING_ATTR)).toBe(true)
    expect(keeper.getAttribute('aria-hidden')).toBe('true')
    expect(copy.style.height).toBe('50.5px')
    // Held where they stood by a translate of whole pixels in their own style, until their glide.
    const held = (Array.from(ul.children) as HTMLElement[]).filter((c) => !c.hasAttribute('data-leaving'))
      .slice(1).map((c) => parseFloat(c.style.translate.split(' ')[1] ?? 'NaN'))
    expect(held.length).toBeGreaterThan(0)
    expect(held.every((m) => Number.isInteger(m) && m > 0), `whole pixels: ${held.join(', ')}`).toBe(true)
    expect(page.played.filter((a) => isGlide(a)), 'no animation of their translate before their glide').toEqual([])
    await endOne(copy)
    clean()
    run.stop()
  })

  it('a card of whole pixels gets no keeper', async () => {
    const { ul, run, copies } = await leaving('whole-', 4, [1])
    for (const a of page.played) if (a.el === copies[0] && !a.frames.length && a.duration === FLIP_AT) a.done()
    await flush()
    expect(ul.querySelector('[data-testid="thread-leaving-keeper"]')).toBeNull()
    await endOne(copies[0]!)
    clean()
    run.stop()
  })
})
