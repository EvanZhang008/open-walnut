/**
 * From the frame his copy leaves the flow to the end of the glide, no row his own acknowledge drew or
 * took away is drawn over a row that moves (web/src/components/org/leave-own-rows.ts shownGlides and
 * keepTaken, experiment threads_close_motion), on linkedom (tests/web/leave-motion-dom.ts), for every
 * row of tests/web/thread-ack-rows.ts (2026-12-05, a live recording: a card's "Earlier" line drawn at
 * its place in that frame while the answer's text above it still glided up from 115 px lower):
 *
 *  - a row that waited unseen glides with the row before it that moves (the same offset and time),
 *    stands at its place when nothing before it moves, and waits unseen until every glide ended
 *    when its way would cross a row moving otherwise;
 *  - a row kept as it stood fades on the copy's own clock and goes as the copy leaves the flow, so
 *    no row glides over one still drawn.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { closeFrames, closePlan } from '../../web/src/components/org/close-motion'
import { COVER, FLIP_AT, cardWithAnswers, endAll, hidden, leaving, listInRoot, membersOf, nothingLeft, rowOf, toCover } from './leave-motion-own-rows-kit'
import { dom, flush, frames, glides, installPage, list, page, runTimers, type Played } from './leave-motion-dom'

vi.mock('@/utils/log', () => ({ log: { debug: () => {}, info: () => {}, warn: () => {}, error: () => {} } }))
vi.mock('@/utils/motion', async (orig) => ({ ...(await orig<Record<string, unknown>>()), motionMode: () => 'full' }))

const { document } = dom

let parts: typeof import('../../web/src/components/org/leave-motion-parts')
let motion: typeof import('../../web/src/components/org/leave-motion')

installPage()
beforeAll(async () => {
  parts = await import('../../web/src/components/org/leave-motion-parts')
  motion = await import('../../web/src/components/org/leave-motion')
})
// Frames held: each test draws them itself, so the motion's frame counter never runs on its own.
beforeEach(() => { page.heldFrames = [] })
afterEach(() => { vi.restoreAllMocks() })

/** A row of the page's own size (an item: 50 px, leave-motion-dom.ts), so where it is drawn is read. */
const item = (testid: string) => { const li = document.createElement('li') as unknown as HTMLElement; li.setAttribute('data-testid', testid); return li }
const live = (a: Played) => !a.cancelled
const shiftOf = (a: Played) => String(a.frames[0]?.translate ?? '')

/**
 * What a row that showed as the copy left the flow does: glides with a row that moves (the same
 * first frame and time), waits unseen through the longest glide, or stands (nothing it could be
 * drawn over moves).
 */
function howItShows(row: HTMLElement): 'glides' | 'waits' | 'stands' {
  const on = page.played.filter((a) => a.el === row && live(a))
  const others = glides().filter((a) => a.el !== row)
  const glide = on.find((a) => a.frames.some((k) => 'translate' in k))
  const wait = on.find((a) => a.frames.length > 0 && a.frames.every((k) => Number(k.opacity) === 0))
  if (glide) {
    expect(others.some((a) => a.duration === glide.duration && shiftOf(a) === shiftOf(glide)), 'it glides as a row beside it does').toBe(true)
    return 'glides'
  }
  if (wait) {
    expect(wait.duration, 'unseen until every glide ended').toBeGreaterThanOrEqual(Math.max(0, ...others.map((a) => a.duration + Number(a.opts.delay ?? 0))))
    return 'waits'
  }
  return 'stands'
}

/** The copy's own fade (the card as a whole, from the leave), and whether `el` fades on that same clock with the same frames. */
function onCopyClock(copy: HTMLElement, el: HTMLElement): boolean {
  const plan = closePlan(1, 'full')!
  const frames = JSON.stringify(closeFrames(plan))
  const box = page.played.find((a) => a.el === copy && live(a) && JSON.stringify(a.frames) === frames)
  return !!box && page.played.some((a) => a.el === el && live(a) && JSON.stringify(a.frames) === frames && a.anim.startTime === box.anim.startTime)
}

describe('a row that waited unseen is one of the rows that glide', () => {
  it('drawn after the last card that moves, it glides with it: the same offset and time', async () => {
    const ul = list(4, 'end-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnLeave('end-1', true)
    const head = item('org-thread-group-head')
    ul.children[1]!.remove()
    ul.appendChild(head)
    await flush()
    const copy = leaving(ul)!
    expect(hidden(head)).toBe(true)
    await toCover(copy)
    expect(hidden(head)).toBe(false)
    expect(howItShows(head)).toBe('glides')
    expect(page.played.find((a) => a.el === head && live(a))!.frames[0]).toEqual({ translate: '0 60px' })
    await endAll()
    nothingLeft()
    run.stop()
  })

  it('drawn between a row that moves and one that stays, it has no room there: unseen until every glide ended', async () => {
    const ul = list(4, 'mid-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnLeave('mid-1', true)
    const head = item('org-thread-group-head')
    ul.children[1]!.remove()
    ul.insertBefore(head, ul.children[2]!)
    await flush()
    await toCover(leaving(ul)!)
    expect(hidden(head)).toBe(false)
    expect(howItShows(head)).toBe('waits')
    await endAll()
    nothingLeft()
    run.stop()
  })

  it('drawn above his answer in its card, nothing before it moving, it stands at its place', async () => {
    const { ul, ol } = cardWithAnswers('above-')
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnEntryAcks('above-0', ['m0'], true)
    const asked = item('org-thread-asked')
    ol.children[0]!.remove()
    ol.insertBefore(asked, ol.firstChild)
    await flush()
    await toCover(leaving(ol)!)
    expect(hidden(asked)).toBe(false)
    expect(howItShows(asked)).toBe('stands')
    await endAll()
    nothingLeft()
    run.stop()
  })

  for (const { file, name } of membersOf('card')) {
    it(`${file} ${name}: drawn in the card of his answer, it glides with a row beside it or waits for the glide's end`, async () => {
      const { ul, card, ol } = cardWithAnswers(`gc-${name}-`)
      const run = motion.attachLeaveMotion(ul)
      parts.noteOwnEntryAcks(`gc-${name}-0`, ['m0'], true)
      const above = rowOf(name)
      const below = rowOf(name)
      ol.children[0]!.remove()
      card.insertBefore(above, ol)
      card.appendChild(below)
      await flush()
      await toCover(leaving(ol)!)
      expect(glides().length, 'the answer below it glides').toBeGreaterThan(0)
      for (const row of [above, below]) expect(howItShows(row), 'never drawn at rest over a row still moving').not.toBe('stands')
      await endAll()
      nothingLeft()
      run.stop()
    })
  }

  for (const { file, name } of membersOf('row')) {
    it(`${file} ${name}: drawn after his card's copy, it glides with a row beside it or waits for the glide's end`, async () => {
      const { root, ul } = listInRoot(`gr-${name}-`)
      const run = motion.attachLeaveMotion(root)
      parts.noteOwnLeave(`gr-${name}-1`, true)
      const row = rowOf(name)
      ul.children[1]!.remove()
      root.appendChild(row)
      await flush()
      await toCover(leaving(ul)!)
      expect(glides().length, 'the cards below the copy glide').toBeGreaterThan(0)
      expect(howItShows(row), 'never drawn at rest over a row still moving').not.toBe('stands')
      await endAll()
      nothingLeft()
      run.stop()
    })
  }
})

// 2026-12-09, nightly browser specs: a boxed card's actions row is sticky while it holds "Acknowledge n
// replies" (org-threads.css); left out of the rows that glide, it jumped to its place as his box left
// the flow, and the box below that one glided up over it (its Acknowledge over Snooze, 14 px).
describe('every row in the flow below the copy glides with it, whatever its position', () => {
  // Every value of CSS position: in the flow (it moves as the copy leaves it) or not.
  const IN_FLOW: Record<string, boolean> = { static: true, relative: true, sticky: true, absolute: false, fixed: false }

  for (const [position, moves] of Object.entries(IN_FLOW)) {
    it(`a row of position ${position} ${moves ? 'is' : 'is not'} one the close moves`, () => {
      const ul = list(3, `pos-${position}-`)
      const row = ul.children[1] as HTMLElement
      row.style.position = position
      expect(parts.followersOf(ul.children[0] as HTMLElement, document.body as unknown as HTMLElement, parts.nearView()).includes(row)).toBe(moves)
    })
  }

  it('a sticky row after his card glides as the card after it does: the same offset and time', async () => {
    const ul = list(4, 'stick-')
    const sticky = ul.children[2] as HTMLElement
    const after = ul.children[3] as HTMLElement
    sticky.style.position = 'sticky'
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnLeave('stick-1', true)
    ul.children[1]!.remove()
    await flush()
    const copy = leaving(ul)!
    // Its flip clock, then its cover: it leaves the flow at one of them (early with no row of his waiting).
    await runTimers((ms) => ms === FLIP_AT)
    await frames()
    await runTimers((ms) => ms === COVER)
    await frames()
    expect(copy.style.position, 'the copy left the flow').toBe('absolute')
    const glideOf = (el: HTMLElement) => glides().find((a) => a.el === el)
    expect(glideOf(after), 'the last card glides').toBeTruthy()
    expect(glideOf(sticky)?.frames[0], 'the sticky row glides from where it stood, with the card after it').toEqual(glideOf(after)!.frames[0])
    expect(glideOf(sticky)!.duration).toBe(glideOf(after)!.duration)
    await endAll()
    nothingLeft()
    run.stop()
  })
})

describe('a row kept as it stood fades with the copy and goes as the copy leaves the flow', () => {
  it('taken away after his card, it fades on the copy\'s own clock, then goes: no row glides over it drawn', async () => {
    const ul = list(4, 'kept-')
    const head = item('org-thread-group-head')
    ul.appendChild(head)
    const run = motion.attachLeaveMotion(ul)
    parts.noteOwnLeave('kept-1', true)
    ul.children[1]!.remove()
    head.remove()
    await flush()
    const copy = leaving(ul)!
    expect(head.isConnected, 'kept as it stood').toBe(true)
    expect(onCopyClock(copy, head), 'it fades as the copy does, on its clock').toBe(true)
    await toCover(copy)
    expect(head.isConnected, 'gone in the frame the copy left the flow').toBe(false)
    await endAll()
    nothingLeft()
    run.stop()
  })

  for (const { file, name } of [...membersOf('card'), ...membersOf('row')]) {
    it(`${file} ${name}: taken away where his leave holds it, it fades on the copy's clock`, async () => {
      const inCard = membersOf('card').some((m) => m.name === name && m.file === file)
      const { root, ul } = listInRoot(`gk-${name}-`)
      const card = ul.children[0] as HTMLElement
      const row = rowOf(name)
      // In the card of his answer ('card': in the other answer's row), or after his card's copy in no
      // card ('row': after the last card), where the page reads it in view.
      const ol = document.createElement('ol') as unknown as HTMLElement
      if (inCard) {
        card.textContent = ''
        for (let k = 0; k < 2; k++) { const li = item('org-thread-entry'); li.setAttribute('data-entry', `e${k}`); li.setAttribute('data-ack-id', `m${k}`); ol.appendChild(li) }
        card.appendChild(ol)
        ol.children[1]!.appendChild(row)
      } else ul.appendChild(row)
      const run = motion.attachLeaveMotion(root)
      if (inCard) parts.noteOwnEntryAcks(`gk-${name}-0`, ['m0'], true)
      else parts.noteOwnLeave(`gk-${name}-1`, true)
      if (inCard) ol.children[0]!.remove(); else ul.children[1]!.remove()
      row.remove()
      await flush()
      const copy = leaving(root)!
      expect(row.isConnected, 'kept as it stood').toBe(true)
      expect(onCopyClock(copy, row), 'it fades as the copy does, on its clock').toBe(true)
      await toCover(copy)
      expect(row.isConnected, 'gone in the frame the copy left the flow').toBe(false)
      await endAll()
      nothingLeft()
      run.stop()
    })
  }
})
