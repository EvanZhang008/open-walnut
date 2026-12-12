/**
 * Two cards are never drawn over each other in any frame (the task owner, 2026-12-12, round 17 finding A:
 * a folded card's greyed copy faded out on top of its new one-line fold row and of the next card, its
 * words seen through them). Read in the page every animation frame, so no frame between two reads of
 * the test is missed: every row of the lists under `scope` (a card, a fold row, a copy on its way out)
 * that is drawn, against every other one, and the most any two intersect by.
 *
 * A row counts as drawn while its opacity, multiplied up to `scope`, is above the close motion's cover
 * (close-motion.ts COVER_OPACITY, 0.15): from there on a copy is the box that closes, the rows below
 * gliding up over its place as the plan says (that close-up is the motion, not a card over a card).
 */
import type { Page } from '@playwright/test'

/** The close motion's cover (close-motion.ts COVER_OPACITY): fainter than this, a copy is closing. */
export const DRAWN_OPACITY = 0.15
/** An intersection of this much or less, either way, is two rows touching. */
export const TOUCH_PX = 1

export interface Overlaps { frames: number; worst: number; first: string | null }

/** Start reading every frame, until stopOverlaps. `rows`: the selector of the rows to read under `scope`. */
export async function watchOverlaps(page: Page, scope: string, rows: string): Promise<void> {
  await page.evaluate(([scope, rows, drawnAt, touch]) => {
    const w = window as unknown as { __overlaps?: { frames: number; worst: number; first: string | null; on: boolean } }
    const d = (w.__overlaps = { frames: 0, worst: 0, first: null, on: true })
    const seen = (el: HTMLElement, top: Element): boolean => {
      let o = 1
      for (let n: HTMLElement | null = el; n; n = n.parentElement) {
        const cs = getComputedStyle(n)
        if (cs.display === 'none' || cs.visibility === 'hidden') return false
        o *= Number(cs.opacity)
        if (n === top) break
      }
      return o > drawnAt
    }
    const name = (el: HTMLElement): string => `${el.dataset.testid ?? el.tagName}:${el.dataset.threadId ?? el.dataset.leavingId ?? el.querySelector<HTMLElement>('[data-leaving-id]')?.dataset.leavingId ?? ''}`
    const tick = () => {
      if (!d.on) return
      const top = document.querySelector(scope)
      if (top) {
        d.frames++
        const drawn = Array.from(top.querySelectorAll<HTMLElement>(rows))
          .map((el) => ({ el, r: el.getBoundingClientRect() }))
          .filter((x) => x.r.height >= 2 && x.r.width >= 2 && seen(x.el, top))
        for (let i = 0; i < drawn.length; i++) {
          for (let j = i + 1; j < drawn.length; j++) {
            const a = drawn[i]!.r, b = drawn[j]!.r
            const over = Math.min(Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top), Math.min(a.right, b.right) - Math.max(a.left, b.left))
            if (over > d.worst) d.worst = over
            if (over > touch && !d.first) d.first = `${name(drawn[i]!.el)} [${Math.round(a.top)}..${Math.round(a.bottom)}] over ${name(drawn[j]!.el)} [${Math.round(b.top)}..${Math.round(b.bottom)}] by ${Math.round(over)} px, frame ${d.frames}`
          }
        }
      }
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, [scope, rows, DRAWN_OPACITY, TOUCH_PX] as const)
}

/** Stop reading; what was read. */
export async function stopOverlaps(page: Page): Promise<Overlaps> {
  return page.evaluate(() => {
    const w = window as unknown as { __overlaps: { frames: number; worst: number; first: string | null; on: boolean } }
    w.__overlaps.on = false
    const { frames, worst, first } = w.__overlaps
    return { frames, worst: Math.round(worst * 10) / 10, first }
  })
}
