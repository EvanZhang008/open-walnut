/**
 * Two reads of a greyed card (threads_ack_stays) every stay is held to (thread-reply-stays.spec.ts):
 *
 * - blankRun: the tallest vertical run inside it with no visible ink (text, a picture, an icon, a
 *   field or a key that is drawn, a box's drawn outline), from its top to its bottom. A part hidden with its room kept is such
 *   a run (2026-12-11: about 170 px where a decision's options were, 140 px where its field was).
 * - deadControls: every key and field in it that is drawn, looks live and takes no pointer: neither
 *   hit by a pointer at its middle (where it stands, or scrolled into view when it is outside the viewport or under a pinned row) nor greyed with the stay's own words colour (--ack-stay-words, read
 *   through css-color.ts), nor a key turned off wearing the family's off look (--btn-off-text). Such a key looks live and does nothing (2026-12-11: the
 *   Acknowledge key did not respond to clicks).
 *
 * controlRow is one row of small controls as the CSS draws it (buttons.css .btn-sm min-height), read
 * from the page, never copied.
 */
import type { Locator, Page } from '@playwright/test'
import { withCssColor } from './css-color'

/** One row of small controls, in px, as the page's CSS draws it. */
export function controlRow(page: Page): Promise<number> {
  return page.evaluate(() => {
    const b = document.createElement('button')
    b.className = 'btn btn-sm'
    b.style.position = 'absolute'
    b.style.visibility = 'hidden'
    document.body.append(b)
    const h = parseFloat(getComputedStyle(b).minHeight)
    b.remove()
    return h
  })
}

/** The tallest run (px) inside `el` with no visible ink, top to bottom. */
export function blankRun(el: Locator): Promise<{ run: number; at: number; where: string }> {
  return el.evaluate(withCssColor((toRgba) => (root: Element) => {
    const box = root.getBoundingClientRect()
    const spans: Array<[number, number]> = []
    // Drawn: visible itself (visibility inherits), no ancestor up to the card out of the layout or faded out.
    const visible = (e: Element) => {
      if (getComputedStyle(e).visibility !== 'visible') return false
      for (let x: Element | null = e; x && x !== root.parentElement; x = x.parentElement) {
        const t = getComputedStyle(x)
        if (t.display === 'none' || Number(t.opacity) <= 0.05) return false
      }
      return true
    }
    const add = (r: DOMRect) => { if (r.width > 0 && r.height > 0) spans.push([Math.max(r.top, box.top), Math.min(r.bottom, box.bottom)]) }
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
    for (let n = walker.nextNode(); n; n = walker.nextNode()) {
      const p = n.parentElement
      if (!p || !(n.textContent ?? '').trim() || !visible(p)) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      for (const r of Array.from(range.getClientRects())) add(r)
    }
    for (const e of Array.from(root.querySelectorAll('img, svg, input, textarea, button, [contenteditable="true"]'))) if (visible(e)) add(e.getBoundingClientRect())
    // A drawn outline is ink too: each box's top and bottom line (the stay draws them: --ack-stay-line).
    for (const e of Array.from(root.querySelectorAll('*'))) {
      if (!visible(e)) continue
      const st = getComputedStyle(e)
      const r = e.getBoundingClientRect()
      const line = (w: string, c: string) => parseFloat(w) > 0 && st.borderStyle !== 'none' && toRgba(c)[3] > 0
      if (line(st.borderTopWidth, st.borderTopColor)) add(new DOMRect(r.left, r.top, r.width, Math.max(1, parseFloat(st.borderTopWidth))))
      if (line(st.borderBottomWidth, st.borderBottomColor)) add(new DOMRect(r.left, r.bottom - 1, r.width, Math.max(1, parseFloat(st.borderBottomWidth))))
    }
    spans.sort((a, b) => a[0] - b[0])
    let run = 0
    let at = box.top
    let edge = box.top
    for (const [top, bottom] of spans) {
      if (top - edge > run) { run = top - edge; at = edge }
      edge = Math.max(edge, bottom)
    }
    if (box.bottom - edge > run) { run = box.bottom - edge; at = edge }
    // The deepest parts that span the blank, to name it in a failure.
    const y = at + run / 2
    const spanning = Array.from(root.querySelectorAll('*')).filter((e) => { const r = e.getBoundingClientRect(); return r.height > 0 && r.top <= y && r.bottom >= y })
    const where = spanning.slice(-3).map((e) => `${e.tagName.toLowerCase()}.${String(e.className).trim().split(/\s+/).join('.')}`).join(' > ')
    return { run: Math.round(run), at: Math.round(at - box.top), where }
  }))
}

/** Keys and fields in `el` drawn as live that take no pointer and are not greyed: each named by its test id or its text. */
export function deadControls(el: Locator): Promise<string[]> {
  return el.evaluate(withCssColor((toRgba) => (root: Element) => {
    const host = root.closest('[data-ack-stay], [data-ack-stay-box]') ?? root
    // The stay's words colour as the engine resolves it (a color-mix of the theme's tokens), on a probe in the card.
    const probe = document.createElement('span')
    probe.style.color = 'var(--ack-stay-words)'
    host.append(probe)
    const greyWords = toRgba(getComputedStyle(probe).color).join(',')
    probe.remove()
    // The family's one off look (buttons.css: a key turned off wears --btn-off-text), as the engine draws it on
    // an off key in the card: a key turned off and drawn so does not look live (the stay leaves such keys out of
    // its grey, thread-ack-stay.css, the 2026-12-11 03:10Z amendment D3).
    const offProbe = document.createElement('button')
    offProbe.className = 'btn btn-sm'
    offProbe.setAttribute('aria-disabled', 'true')
    offProbe.style.position = 'absolute'
    offProbe.style.visibility = 'hidden'
    host.append(offProbe)
    const offWords = toRgba(getComputedStyle(offProbe).color).join(',')
    offProbe.remove()
    const takesPointer = (e: HTMLElement): boolean => {
      const r = e.getBoundingClientRect()
      const hit = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
      return !!hit && (hit === e || e.contains(hit))
    }
    // A key outside the viewport, or under a row pinned over the list it scrolls in, is hit by no pointer where it
    // stands and is no dead key: he scrolls to it. So it is judged where he would press it, brought to the middle of
    // its scrollers, or a little beside it, and every scroller is put back as it was before the next read. A key that takes no pointer
    // there either (covered, or with no pointer events) is dead.
    const takesPointerInView = (e: HTMLElement): boolean => {
      const was: Array<[Element, number, number]> = []
      for (let x: Element | null = e.parentElement; x; x = x.parentElement) was.push([x, x.scrollTop, x.scrollLeft])
      e.scrollIntoView({ block: 'center', inline: 'nearest', behavior: 'instant' })
      let takes = takesPointer(e)
      // The middle of a phone's short list is under the pinned names once a name takes three lines (2026-12-25): he scrolls on a little.
      const list = was.map(([x]) => x).find((x) => x.scrollHeight > x.clientHeight + 1 && /(auto|scroll)/.test(getComputedStyle(x).overflowY))
      for (const dy of [-40, -80, 160, 40]) { if (takes || !list) break; list.scrollTop += dy; takes = takesPointer(e) }
      for (const [x, top, left] of was) { if (x.scrollTop !== top) x.scrollTop = top; if (x.scrollLeft !== left) x.scrollLeft = left }
      return takes
    }
    const out: string[] = []
    for (const e of Array.from(root.querySelectorAll<HTMLElement>('button, a[href], [role="button"], input, textarea'))) {
      const s = getComputedStyle(e)
      const r = e.getBoundingClientRect()
      if (s.visibility !== 'visible' || s.display === 'none' || r.width === 0 || r.height === 0 || e.closest('[inert], [aria-hidden="true"]')) continue
      if (takesPointer(e) || takesPointerInView(e)) continue
      if (toRgba(s.color).join(',') === greyWords) continue
      const off = e.matches(':disabled, [aria-disabled="true"]')
      if (off && toRgba(s.color).join(',') === offWords) continue
      out.push(e.dataset.testid ?? (e.textContent ?? '').trim().slice(0, 40))
    }
    return out
  }))
}
