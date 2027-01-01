/**
 * Follow-bottom comes back only when the reader brings the view back down
 * (web/src/components/sessions/follow-resume.ts). A flick's momentum moving up
 * inside the bottom band, and the late echo of the app's own follow write after
 * the touch that left, must not turn it back on: the echo guard would then snap
 * the reader's flick back to the bottom (seen in WebKit, covered by
 * phone-touch-scroll-while-streaming.spec.ts).
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { downInputResumesAtEnd, followResumes, giveCardHold, heldNearEnd, leaveAt, noCardHold, takeCardHold } from '../../web/src/components/sessions/follow-resume'

// The reader left at the end of the transcript: scrollTop 3399, gap 0.
const LEFT = 3399

describe('followResumes', () => {
  it('follows when nobody turned following off', () => {
    expect(followResumes(null, 3000, 40)).toBe(true)
  })

  // A choice on a card at the chat's end can remove the card above the chat: the chat gets taller and the browser scrolls it
  // to its new end. That scroll must not resume following, or the row added next pushes the pressed card up.
  it('a card the reader acted on turned it off: only the reader\'s own way down resumes it, never a scroll the page made', () => {
    expect(followResumes(null, 564, 0, false, true)).toBe(false)
    expect(followResumes(null, 564, 0, true, true)).toBe(true)
    expect(followResumes({ leftAt: 500, highestSinceLeft: 400 }, 564, 0, false, true), 'the reader left and came back since').toBe(true)
  })

  // The hold that landed the place told the chat of a scroll, so the chat has a leaving point where the box stood then.
  it('a kept place landed over the end: only the reader\'s own way down resumes it, wherever the hold took the box', () => {
    const hold = { leftAt: LEFT - 246, highestSinceLeft: LEFT - 246 }
    // Heard late, the hold's own scroll stands below that point, then at the end.
    expect(followResumes(hold, LEFT - 50, 50, false, 'place')).toBe(false)
    expect(followResumes(hold, LEFT, 0, false, 'place')).toBe(false)
    expect(followResumes(hold, LEFT - 20, 20, true, 'place')).toBe(true)
    expect(followResumes(hold, LEFT, 0, true, 'place')).toBe(true)
  })

  it('a small wheel up from a kept place is the reader\'s leaving, not a return below where the hold took the box', () => {
    // The hold took the box, then 286 px of rows came above and it put the reader's row back.
    const hold = { leftAt: 3554, highestSinceLeft: 3554 }
    const his = leaveAt(3850, hold, false, 'place')
    expect(followResumes(his, 3840, 60)).toBe(false)
    // While they read on, the point they left at stands; following again, the next one is new.
    expect(leaveAt(3700, his, false, false)).toEqual(his)
    expect(leaveAt(3900, his, true, false)).toEqual({ leftAt: 3900, highestSinceLeft: 3900 })
    expect(leaveAt(3900, null, false, 'row')).toEqual({ leftAt: 3900, highestSinceLeft: 3900 })
  })

  it('a scroll that did not bring the view down never resumes', () => {
    // The echo of the app's own write, delivered after the touch: no movement, still at the end.
    expect(followResumes({ leftAt: LEFT, highestSinceLeft: LEFT }, LEFT, 0)).toBe(false)
    // Content grew under it: the same echo, now inside the band.
    expect(followResumes({ leftAt: LEFT, highestSinceLeft: LEFT }, LEFT, 46)).toBe(false)
    // A flick's momentum moving up, every frame inside the band.
    for (const up of [0.5, 1, 2, 6, 11, 21, 41, 76]) {
      expect(followResumes({ leftAt: LEFT, highestSinceLeft: LEFT - up }, LEFT - up, up), `up ${up}`).toBe(false)
    }
  })

  it('the reader coming back down resumes it', () => {
    // Below where they left (the transcript grew while they read above).
    expect(followResumes({ leftAt: LEFT, highestSinceLeft: 2000 }, LEFT + 30, 50)).toBe(true)
    // Back at the very end after going up, with nothing new below.
    expect(followResumes({ leftAt: LEFT, highestSinceLeft: 2000 }, LEFT, 0)).toBe(true)
    expect(followResumes({ leftAt: LEFT, highestSinceLeft: 2000 }, LEFT, 2)).toBe(true)
    // A short trip up and back, just past the momentum's first frames.
    expect(followResumes({ leftAt: LEFT, highestSinceLeft: LEFT - 9 }, LEFT, 0)).toBe(true)
  })

  it('the reader\'s own downward input back to the end resumes it, however short the trip up', () => {
    // A wheel 1px up and a wheel down back to the end (composer-in-flow's load
    // window exit, a trackpad nudge): under the 8px rule, yet the reader's return.
    for (const up of [0, 0.5, 1, 2, 6]) {
      expect(followResumes({ leftAt: LEFT, highestSinceLeft: LEFT - up }, LEFT, 0, true), `up ${up}`).toBe(true)
      expect(followResumes({ leftAt: LEFT, highestSinceLeft: LEFT - up }, LEFT - 1, 1, true), `up ${up}, 1px short`).toBe(true)
    }
    // The same scrolls with no downward input stay the momentum / echo case.
    expect(followResumes({ leftAt: LEFT, highestSinceLeft: LEFT - 1 }, LEFT, 0, false)).toBe(false)
    // A downward input that stops short of the end does not resume it.
    expect(followResumes({ leftAt: LEFT, highestSinceLeft: 2000 }, LEFT - 40, 40, true)).toBe(false)
  })

  it('a downward input with the view already at the end resumes it there, and only there', () => {
    // The wheel 1px up moved the view; the push back down lands at the end.
    expect(downInputResumesAtEnd({ leftAt: LEFT, highestSinceLeft: LEFT - 1 }, LEFT, 0)).toBe(true)
    // The wheel up moved nothing (still at the end): the push down is the return.
    expect(downInputResumesAtEnd({ leftAt: LEFT, highestSinceLeft: LEFT }, LEFT, 0)).toBe(true)
    // Mid-history, reading on below where they left: never a return.
    expect(downInputResumesAtEnd({ leftAt: 1000, highestSinceLeft: 800 }, 1050, 3950)).toBe(false)
    expect(downInputResumesAtEnd({ leftAt: 1000, highestSinceLeft: 1000 }, 1050, 3)).toBe(false)
    // Following already on: nothing to resume.
    expect(downInputResumesAtEnd(null, LEFT, 0)).toBe(false)
  })

  it('inside the band but short of the end and of where they left, it waits', () => {
    expect(followResumes({ leftAt: LEFT, highestSinceLeft: 2000 }, LEFT - 40, 40)).toBe(false)
  })
})

describe('the timeline scroll handler', () => {
  const src = readFileSync(join(__dirname, '..', '..', 'web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')
  it('turns following back on only through followResumes, never from the geometry alone', () => {
    expect(src).not.toMatch(/isAtBottom\.current\s*=\s*nearBottom/)
    const handler = src.slice(src.indexOf('const onScroll = () => {'), src.indexOf("el.addEventListener('scroll', onScroll"))
    expect(handler.length).toBeGreaterThan(0)
    // Every place the handler turns following on is guarded by followResumes.
    const ons = handler.split('\n').filter((l) => /isAtBottom\.current\s*=\s*true/.test(l))
    expect(ons.length).toBeGreaterThan(0)
    for (const l of ons) expect(l, l.trim()).toContain('followResumes(')
  })

  // A return to the end made by the reader's own input must be read as theirs
  // (composer-in-flow.webkit.spec.ts covers it in the browser).
  // Every downward input path records it, and the scroll handler hands it on.
  it('passes the reader\'s downward input into every followResumes call', () => {
    const effect = src.slice(src.indexOf('const readerMovesDown = () => {'), src.indexOf("el.addEventListener('scroll', onScroll"))
    expect(effect.length).toBeGreaterThan(0)
    const calls = effect.match(/followResumes\([^\n]*/g) ?? []
    expect(calls.length).toBeGreaterThanOrEqual(1)
    for (const c of calls) expect(c, c).toMatch(/,\s*readerDownNow\(\), atCard\.current\)/)
    // The input itself, at the end, decides through the end-only rule.
    expect(effect).toContain('downInputResumesAtEnd(leave,')
  })

  it('records a downward wheel, a finger moving up the screen, and End / Page Down as the reader moving down', () => {
    const wheel = src.slice(src.indexOf('const onWheel = (e: WheelEvent) => {'), src.indexOf('const onTouchStart'))
    expect(wheel).toMatch(/e\.deltaY > 0\)\s*\{\s*readerMovesDown\(\)/)
    const touch = src.slice(src.indexOf('const onTouchMove = (e: TouchEvent) => {'), src.indexOf('const onReaderScroll'))
    expect(touch).toMatch(/touchY - y > 4\)\s*\{\s*readerMovesDown\(\)/)
    const key = src.slice(src.indexOf('const onKeyDown = (e: KeyboardEvent) => {'), src.indexOf("el.addEventListener('keydown', onKeyDown"))
    expect(key).toContain("'End'")
    expect(key).toContain("'PageDown'")
    expect(key).toContain('readerMovesDown()')
  })
})

// A chat card's Reply row holds following while it is open (holdAtCard); the release must not
// pull the reader to the end when following was already turned off by the reader.
describe("a card's hold on following", () => {
  it('gives following back when its row closes: the chat followed its end, the reader did not leave, still near the end', () => {
    const h = noCardHold()
    takeCardHold(h, true, 3)
    expect(giveCardHold(h, 3, true)).toBe(true)
  })

  it('never turns on a following the reader had turned off before the row opened (reading a little above the end)', () => {
    const h = noCardHold()
    takeCardHold(h, false, 3)
    expect(giveCardHold(h, 3, true)).toBe(false)
  })

  it('never turns it back on when the reader left while the row was open, even back inside the end band', () => {
    const h = noCardHold()
    takeCardHold(h, true, 3)
    expect(giveCardHold(h, 4, true)).toBe(false)
  })

  it('stays off when the chat is no longer near its end', () => {
    const h = noCardHold()
    takeCardHold(h, true, 3)
    expect(giveCardHold(h, 3, false)).toBe(false)
  })

  it('two rows open: the first to close moves nothing, the last gives back what the first one took', () => {
    const h = noCardHold()
    takeCardHold(h, true, 3)
    // The second row finds following already off (the hold): that is not the reader's choice.
    takeCardHold(h, false, 3)
    expect(giveCardHold(h, 3, true)).toBe(false)
    expect(giveCardHold(h, 3, true)).toBe(true)
    // A hold given back twice never goes below none.
    expect(giveCardHold(h, 3, true)).toBe(false)
    expect(h.open).toBe(0)
  })

  it('what the chat grew by while the hold stood is not the reader leaving the end: a long reply drawn in the card', () => {
    const h = noCardHold()
    takeCardHold(h, true, 3, 5000)
    // The reply made the chat 240 taller under a card top that did not move: 240 from the end, inside the band of 80 plus that growth.
    expect(heldNearEnd(h, 240, 5240, 80)).toBe(true)
    expect(heldNearEnd(h, 330, 5240, 80)).toBe(false)
    // A chat that got shorter (the row closed, nothing drawn) keeps the plain band.
    expect(heldNearEnd(h, 81, 4950, 80)).toBe(false)
    expect(heldNearEnd(h, 80, 4950, 80)).toBe(true)
    // A second row never moves the height the first one found.
    takeCardHold(h, false, 3, 9000)
    expect(h.tall).toBe(5000)
  })

  it('the chat takes and gives the hold through these, and counts every leave of the reader', () => {
    const src = readFileSync(join(__dirname, '..', '..', 'web/src/components/sessions/SessionChatHistory.tsx'), 'utf8')
    const hold = src.slice(src.indexOf('const holdAtCard = useLeanCallback('), src.indexOf('const holdForCardSend = useLeanCallback('))
    expect(hold).toContain('takeCardHold(cardHold.current, isAtBottom.current, readerLeftSeq.current, containerRef.current?.scrollHeight ?? 0)')
    expect(hold).toContain('heldNearEnd(cardHold.current, el.scrollHeight - el.scrollTop - el.clientHeight, el.scrollHeight, NEAR_BOTTOM_PX)')
    expect(hold).toContain('giveCardHold(cardHold.current, readerLeftSeq.current, nearEnd)')
    // The only place the hold turns following on is behind giveCardHold.
    const ons = hold.split('\n').filter((l) => /isAtBottom\.current\s*=\s*true/.test(l))
    expect(ons.length).toBe(1)
    expect(ons[0]).toContain('giveCardHold(')
    // A choice has no row that closes: counted as one, it would keep every row after it from giving following back.
    expect(hold).toMatch(/if \(stands\) \{[^}]*atCard\.current = 'choice'; return/)
    expect(readFileSync(join(__dirname, '..', '..', 'web/src/components/sessions/chat-thread-card.tsx'), 'utf8')).toContain('holdAtCard?.(true)')
    const leaves = src.slice(src.indexOf('const readerLeaves = () => {'), src.indexOf('let readerDownAt = 0'))
    expect(leaves).toContain('readerLeftSeq.current++')
  })
})
