/**
 * A close's clocks held by the test, so a spec reads one moment of a leave with no real-time margin
 * (2026-12-05, Linux WebKit at load 20: frames came 600 to 900 ms apart, so a spec that waited for
 * the copy's clock to read 400 ms before its flip and then paused it found the copy already out of
 * the flow; and one that played the flip clock and waited a frame to see the copy out of the flow saw
 * it gone, its 336 ms close-up over between two frames).
 *
 * holdCopyClocks, before his click: every clock of the copy (`[data-testid="thread-leaving"]`, or an
 * answer's copy by its own test id) stops
 * the moment it exists, in the same task (a MutationObserver), and any started on it later stops at
 * the next frame. From then on the copy moves only when the spec moves it: seekCopy to a moment,
 * flipNow to its leaving the flow, releaseCopyClocks to let the rest play.
 */
import type { Locator, Page } from '@playwright/test'

type Hold = { off: boolean; seen: number; paused: Set<Animation> }

export async function holdCopyClocks(page: Page, scope: string, testid = 'thread-leaving'): Promise<void> {
  await page.evaluate((sel) => {
    const w = window as unknown as { __copyHold?: Hold }
    const hold: Hold = { off: false, seen: 0, paused: new Set() }
    w.__copyHold = hold
    // Each one it stops is kept: a clock of no length stopped at its end is no longer listed by the page.
    const stop = (el: Element) => { for (const a of el.getAnimations({ subtree: true })) if (a.playState !== 'paused') { a.pause(); hold.paused.add(a) } }
    const copies = () => document.querySelectorAll(sel)
    const seen = new MutationObserver((list) => {
      if (hold.off) { seen.disconnect(); return }
      for (const m of list) for (const n of m.addedNodes) {
        if (!(n instanceof Element)) continue
        for (const el of n.matches(sel) ? [n] : Array.from(n.querySelectorAll(sel))) { hold.seen++; stop(el) }
      }
    })
    seen.observe(document.body, { childList: true, subtree: true })
    const tick = () => {
      if (hold.off) return
      copies().forEach(stop)
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, `${scope} [data-testid="${testid}"]`)
}

/** Every clock of the copy at `ms` from his click, still held. */
export async function seekCopy(copy: Locator, ms: number): Promise<void> {
  await copy.evaluate((el, ms) => { for (const a of el.getAnimations({ subtree: true })) { a.pause(); a.currentTime = ms } }, ms)
}

/**
 * Its clock to leave the flow (no keyframes, `flipAt` long) ends now, by finish(), never play(): a
 * clock played past its end starts again from 0 (auto-rewind). Every other clock of it goes to `t`,
 * still held. Right after the page's own answer to that end (a later callback of the same promise),
 * the copy is out of the flow and every animation of the page stops for the picture.
 */
export async function flipNow(copy: Locator, flipAt: number, t: number): Promise<void> {
  await copy.evaluate(async (el, [flipAt, t]) => {
    const clock = el.getAnimations({ subtree: true }).find((a) => a.effect instanceof KeyframeEffect && a.effect.getKeyframes().length === 0 && Number(a.effect.getTiming().duration) === flipAt)
    if (!clock) throw new Error(`no clock of ${flipAt} ms to leave the flow on the copy`)
    for (const a of el.getAnimations({ subtree: true })) if (a !== clock) a.currentTime = t
    clock.finish()
    await clock.finished
    const w = window as unknown as { __copyHold?: Hold }
    if (w.__copyHold) w.__copyHold.off = true
    if (getComputedStyle(el).position !== 'absolute') throw new Error('the copy did not leave the flow at the end of its clock')
    for (const a of document.getAnimations()) if (!(a instanceof CSSAnimation) && !(a instanceof CSSTransition)) a.pause()
  }, [flipAt, t] as const)
}

/**
 * The copy's clock that takes it out of the flow ends now (its clock to do so, else the one of its
 * fade's end: the first of its clocks with no frames that does it), the others where the hold keeps
 * them; in the task it leaves the flow every animation of the page stops, a glide at its first frame.
 */
export async function leaveFlowNow(copy: Locator): Promise<void> {
  await copy.evaluate(async (el) => {
    const w = window as unknown as { __copyHold?: Hold }
    const held = [...(w.__copyHold?.paused ?? [])].filter((a) => { const t = (a.effect as KeyframeEffect | null)?.target; return t instanceof Element && el.contains(t) })
    const clocks = [...new Set([...held, ...el.getAnimations({ subtree: true })])].filter((a) => a.effect instanceof KeyframeEffect && a.effect.getKeyframes().length === 0 && a.playState !== 'finished')
      .sort((a, b) => Number(a.effect!.getTiming().duration) - Number(b.effect!.getTiming().duration))
    for (const clock of clocks) {
      if (getComputedStyle(el).position === 'absolute') break
      clock.finish()
      await clock.finished
      if (getComputedStyle(el).position === 'absolute') break
    }
    if (w.__copyHold) w.__copyHold.off = true
    if (getComputedStyle(el).position !== 'absolute') throw new Error('no clock of the copy took it out of the flow')
    for (const a of document.getAnimations()) if (!(a instanceof CSSAnimation) && !(a instanceof CSSTransition)) a.pause()
  })
}

/** The hold ends: every paused animation of the page plays on. */
export async function releaseCopyClocks(page: Page): Promise<void> {
  await page.evaluate(() => {
    const w = window as unknown as { __copyHold?: Hold }
    if (w.__copyHold) w.__copyHold.off = true
    for (const a of document.getAnimations()) if (a.playState === 'paused') a.play()
  })
}

/** How many copies the hold stopped as they came (none: the spec held nothing). */
export async function copiesHeld(page: Page): Promise<number> {
  return page.evaluate(() => (window as unknown as { __copyHold?: Hold }).__copyHold?.seen ?? 0)
}
