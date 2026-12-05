/**
 * Where the words of a list are drawn, frame by frame, while a close plays (experiment
 * threads_close_motion; thread-close-motion-own-rows.spec.ts): each element's own words (the boxes of
 * its text, as the browser lays them out, cut to the boxes that clip them), the ones drawn at all (opacity above 5 %, not hidden), the
 * copy on its way out left aside (it is under the rows, fading). Two rows whose words cross in a frame
 * draw one over the other (2026-12-05, a live recording: a card's "Earlier" line stood at its place
 * while the answer's text above it was still on its way up from 115 px lower).
 */
import type { Page } from '@playwright/test'

/** Two rows' words drawn over each other in one frame: which, and by how much (px, the smaller side). */
export interface Crossing { a: string; b: string; px: number }
export interface BoxFrame { at: number; out: boolean; crossings: Crossing[] }

/**
 * Page side: every frame, the words of each element inside `within` drawn at or below `fromTop` (px
 * from the window's top: the card he acted on and what is under it), and which two cross by more than
 * a pixel each way (an element and one inside it never count). `copy`: the copy's test id; `out` says
 * it is out of the flow (position absolute) in that frame.
 */
export async function watchBoxes(page: Page, within: string, fromTop: number, copy: string): Promise<void> {
  await page.evaluate(({ within, fromTop, copy }) => {
    const rec = { frames: [] as Array<{ at: number; out: boolean; crossings: Array<{ a: string; b: string; px: number }> }>, stop: false }
    ;(window as unknown as { __boxes: typeof rec }).__boxes = rec
    const ids = new WeakMap<Element, string>()
    let n = 0
    const nameOf = (el: Element): string => {
      let k = ids.get(el)
      if (!k) {
        const named = el.closest('[data-testid]') as HTMLElement | null
        k = `${named?.dataset.testid ?? '?'}>${el.tagName.toLowerCase()}#${n++}`
        ids.set(el, k)
      }
      return k
    }
    const COPIES = '[data-testid="thread-leaving"], [data-testid="thread-entry-leaving"]'
    const tick = (ts: number) => {
      if (rec.stop) return
      const root = document.querySelector(within)
      const opacity = new Map<Element, number>()
      // As drawn: its own opacity times every box's around it; 0 when it or a box around it is hidden.
      const drawn = (el: Element): number => {
        const known = opacity.get(el)
        if (known !== undefined) return known
        const cs = getComputedStyle(el)
        const own = cs.visibility === 'hidden' || cs.display === 'none' ? 0 : Number(cs.opacity)
        const o = own * (el.parentElement && el !== root ? drawn(el.parentElement) : 1)
        opacity.set(el, o)
        return o
      }
      type Rect = { top: number; bottom: number; left: number; right: number }
      const clips = new Map<Element, Rect | null>()
      // The part of the window an element's words can be drawn in: inside every box around it that
      // clips what overflows it (an ellipsized line's text runs on under the button beside it, never drawn).
      const clipOf = (el: Element): Rect | null => {
        if (clips.has(el)) return clips.get(el)!
        const up = el.parentElement && el !== root ? clipOf(el.parentElement) : null
        const cs = getComputedStyle(el)
        let c = up
        if (cs.overflowX !== 'visible' || cs.overflowY !== 'visible') {
          const r = el.getBoundingClientRect()
          c = up ? { top: Math.max(up.top, r.top), bottom: Math.min(up.bottom, r.bottom), left: Math.max(up.left, r.left), right: Math.min(up.right, r.right) } : { top: r.top, bottom: r.bottom, left: r.left, right: r.right }
        }
        clips.set(el, c)
        return c
      }
      const boxes: Array<{ el: Element } & Rect> = []
      if (root) {
        const per = new Map<Element, { top: number; bottom: number; left: number; right: number }>()
        const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
        for (let t = walk.nextNode(); t; t = walk.nextNode()) {
          if (!t.nodeValue?.trim()) continue
          const el = t.parentElement
          if (!el || el.closest(COPIES) || drawn(el) < 0.05) continue
          const range = document.createRange()
          range.selectNodeContents(t)
          const clip = clipOf(el)
          for (const raw of Array.from(range.getClientRects())) {
            const b = clip ? { top: Math.max(raw.top, clip.top), bottom: Math.min(raw.bottom, clip.bottom), left: Math.max(raw.left, clip.left), right: Math.min(raw.right, clip.right) } : raw
            if (b.right - b.left < 1 || b.bottom - b.top < 1 || b.bottom <= fromTop) continue
            const was = per.get(el)
            per.set(el, was ? { top: Math.min(was.top, b.top), bottom: Math.max(was.bottom, b.bottom), left: Math.min(was.left, b.left), right: Math.max(was.right, b.right) } : { top: b.top, bottom: b.bottom, left: b.left, right: b.right })
          }
        }
        for (const [el, b] of per) boxes.push({ el, ...b })
      }
      const crossings: Array<{ a: string; b: string; px: number }> = []
      for (let i = 0; i < boxes.length; i++) {
        for (let j = i + 1; j < boxes.length; j++) {
          const p = boxes[i]!, q = boxes[j]!
          if (p.el.contains(q.el) || q.el.contains(p.el)) continue
          const dy = Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top)
          const dx = Math.min(p.right, q.right) - Math.max(p.left, q.left)
          if (dy > 1 && dx > 1) crossings.push({ a: nameOf(p.el), b: nameOf(q.el), px: Math.round(dy * 10) / 10 })
        }
      }
      const out = Array.from(document.querySelectorAll<HTMLElement>(`[data-testid="${copy}"]`)).some((c) => c.style.position === 'absolute')
      rec.frames.push({ at: ts, out, crossings })
      requestAnimationFrame(tick)
    }
    requestAnimationFrame(tick)
  }, { within, fromTop, copy })
}

export async function stopBoxes(page: Page): Promise<BoxFrame[]> {
  return page.evaluate(() => {
    const r = (window as unknown as { __boxes: { frames: BoxFrame[]; stop: boolean } }).__boxes
    r.stop = true
    return r.frames
  })
}

/**
 * From the frame the copy left the flow to the end of the record (the page at rest): the frames in
 * which two rows' words cross that do not cross at rest (the last frame), and the worst of them.
 */
export function crossingsAfterOut(frames: readonly BoxFrame[]): { frames: number; judged: number; worst: Crossing | null; first: { at: number; crossings: Crossing[] } | null } {
  const from = frames.findIndex((f) => f.out)
  const rest = new Set((frames.at(-1)?.crossings ?? []).map((c) => `${c.a}|${c.b}`))
  let count = 0
  let worst: Crossing | null = null
  let first: { at: number; crossings: Crossing[] } | null = null
  const judged = from < 0 ? [] : frames.slice(from)
  for (const f of judged) {
    const moving = f.crossings.filter((c) => !rest.has(`${c.a}|${c.b}`))
    if (!moving.length) continue
    count += 1
    first ??= { at: f.at, crossings: moving.slice(0, 6) }
    for (const c of moving) if (!worst || c.px > worst.px) worst = c
  }
  return { frames: count, judged: judged.length, worst, first }
}
