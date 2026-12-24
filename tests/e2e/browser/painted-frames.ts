/**
 * Where things stood in each frame as it was painted, for a walk that says "nothing moved in any frame".
 *
 * A place read in an animation frame, or in a task after one (a message, a timer), can be one nobody saw: a commit
 * that came since the last paint is laid out by the read itself, while what puts the list right after such a change
 * (the scroll keeper's ResizeObserver) runs only as the next frame is made. A notice drawn over the list between two
 * frames read as the whole card moved by the notice's height, now and then, though no frame was painted so
 * (2026-12-24: 200 notices at 1440 and 390 px, 17 such reads, none painted). An IntersectionObserver made in the frame
 * is told every box once, after the resize observers and right before the paint: the places the frame is painted with.
 */
import type { Page } from '@playwright/test'

type Pick = () => ReadonlyArray<Element | null | undefined>
/** The places of what `pick` named, in its order; null: it was not there. Returning false ends the reading. */
type Read = (at: ReadonlyArray<DOMRectReadOnly | null>) => void | false
export interface PaintReader { onPaint: (pick: Pick, read: Read) => void }

/** Puts `onPaint` on the page's window: call it before the evaluate that uses it. */
export async function readsPaint(page: Page): Promise<void> {
  await page.evaluate(() => {
    const onPaint = (pick: Pick, read: Read): void => {
      const frame = () => {
        const els = pick(), here = new Set(els.filter((el): el is Element => !!el))
        const told = (at: ReadonlyMap<Element, DOMRectReadOnly>) => { if (read(els.map((el) => (el && at.get(el)) ?? null)) !== false) requestAnimationFrame(frame) }
        if (!here.size) { told(new Map()); return }
        const io = new IntersectionObserver((seen) => { io.disconnect(); told(new Map(seen.map((s) => [s.target, s.boundingClientRect]))) })
        for (const el of here) io.observe(el)
      }
      requestAnimationFrame(frame)
    }
    Object.assign(window, { onPaint })
  })
}
