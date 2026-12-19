/**
 * The copies a close plays (leave-motion.ts markLeaving: `thread-leaving` for a card, `thread-entry-leaving`
 * for an answer), seen at every change of the page under a root, never only frame by frame.
 *
 * Why not per frame: the close motion puts a copy back in the commit that took its card out and keeps it
 * for its fade (FADE_MS) and the glides it started; when a release lets several cards go, the copy above
 * takes over the glide of what lies below both (leave-motion-run.ts closeUp, stopSlide), so the lower
 * copy is done at its fade's end. Both fades run on the one clock of the release (ack-stay-release.ts
 * noteReleased), so he sees both fade together; but a page whose first frame after a click comes late
 * (Linux WebKit paints in software, about 200 ms a repaint after a click: thread-close-motion-helpers.ts)
 * draws no frame while the lower copy lives. 2026-12-19, thread-clear-all-top.spec.ts in WebKit, 1 run
 * in 3: a count read per frame saw one of the two copies of one close.
 *
 * Here a MutationObserver on the root reads the copies after each change (after the close motion's own
 * observer and commit, which put them back), and each copy's fade start a microtask later (the motion's
 * decide, which starts the fade, is queued before it), again each frame while one is still unread.
 * Page side only; a promise that copies are there, or are not, is read from here
 * (tests/core/browser-close-copies-per-frame-guard.test.ts).
 */
import type { Page } from '@playwright/test'

export type CopyTestId = 'thread-leaving' | 'thread-entry-leaving'

export interface CopiesSeen {
  /** The most copies in the root at once. */
  most: number
  /** The thread ids the copies held (a copy's own and every card's inside it), in the order first seen, each once. */
  ids: string[]
  /** Each copy's fade start (the page's performance.now() time), in the order first seen; null where none was read. */
  starts: Array<number | null>
}

/** One frame at 60 a second (ms): fades started within it start in the same frame. */
export const ONE_FRAME_MS = 1000 / 60

interface Watch { most: number; ids: string[]; copies: Array<{ el: Element; start: number | null }>; stop: () => void }

/** From now: every copy (`testid`) drawn under `root` (a selector; 'body' for the whole page). Read with stopCopies. */
export async function watchCopies(page: Page, root: string, testid: CopyTestId = 'thread-leaving'): Promise<void> {
  await page.evaluate(([sel, id]) => {
    const box = document.querySelector(sel)
    if (!box) throw new Error(`watchCopies: nothing matches ${sel}`)
    const rec: Watch = { most: 0, ids: [], copies: [], stop: () => {} }
    ;(window as unknown as { __closeCopies: Watch }).__closeCopies = rec
    const fadeStart = (el: Element): number | null => {
      const fade = el.getAnimations().find((a) => a.effect instanceof KeyframeEffect && a.effect.getKeyframes().some((k) => 'opacity' in k))
      return typeof fade?.startTime === 'number' ? fade.startTime : null
    }
    const readStarts = () => { for (const c of rec.copies) if (c.start === null && c.el.isConnected) c.start = fadeStart(c.el) }
    const look = () => {
      const now = Array.from(box.querySelectorAll<HTMLElement>(`[data-testid="${id}"]`))
      rec.most = Math.max(rec.most, now.length)
      for (const el of now) {
        if (rec.copies.some((c) => c.el === el)) continue
        rec.copies.push({ el, start: null })
        for (const n of [el, ...Array.from(el.querySelectorAll<HTMLElement>('[data-leaving-id]'))]) {
          const t = n.dataset.leavingId
          if (t && !rec.ids.includes(t)) rec.ids.push(t)
        }
      }
      if (now.length) queueMicrotask(readStarts)
    }
    const mo = new MutationObserver(look)
    mo.observe(box, { childList: true, subtree: true })
    let on = true
    const tick = () => { if (!on) return; readStarts(); requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
    rec.stop = () => { on = false; mo.disconnect() }
    look()
  }, [root, testid] as const)
}

/** Stops the watch watchCopies started and returns what it saw. */
export async function stopCopies(page: Page): Promise<CopiesSeen> {
  return page.evaluate(() => {
    const rec = (window as unknown as { __closeCopies?: Watch }).__closeCopies
    if (!rec) throw new Error('stopCopies: no watchCopies on this page')
    rec.stop()
    return { most: rec.most, ids: [...rec.ids], starts: rec.copies.map((c) => c.start) }
  })
}

/** How far apart the copies' fades started (ms): Infinity when one was never read. */
export function startSpread(seen: CopiesSeen): number {
  if (!seen.starts.length || seen.starts.some((s) => s === null)) return Number.POSITIVE_INFINITY
  const s = seen.starts as number[]
  return Math.max(...s) - Math.min(...s)
}
