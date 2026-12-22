/**
 * How a greyed label of the Threads list fits its card, as drawn: read by the specs that measure the
 * stay's label with its keys (thread-ack-clear-fit.spec.ts, thread-box-clear.spec.ts).
 */
import type { Locator } from '@playwright/test'

/** One greyed label as drawn: its box and its card's, whether it and its keys stay inside the card, what visible thing it overlaps, what on the card is pushed past its edge. */
export async function fit(slot: Locator): Promise<{ label: number; card: number; inside: boolean; overlaps: string[]; pushed: string[]; keys: string[] }> {
  return slot.evaluate((el) => {
    const card = el.closest<HTMLElement>('[data-testid="org-thread"]')!
    const r = el.getBoundingClientRect()
    const c = card.getBoundingClientRect()
    const within = (b: DOMRect) => b.left >= c.left - 0.5 && b.right <= c.right + 0.5
    const name = (e: Element) => `${e.tagName.toLowerCase()}${e.getAttribute('data-testid') ? `[${e.getAttribute('data-testid')}]` : ''} "${(e.textContent ?? '').trim().slice(0, 24)}"`
    const shown = (e: Element) => { const s = getComputedStyle(e); return s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0 }
    // The things a person sees on the card: an element with words of its own, a key, a field, an icon.
    const things = Array.from(card.querySelectorAll('*')).filter((e) => !el.contains(e) && !e.contains(el) && shown(e)
      && (e.matches('button, input, textarea, svg, img') || Array.from(e.childNodes).some((n) => n.nodeType === 3 && (n.textContent ?? '').trim())))
      .filter((e) => !e.closest('svg') || e.tagName.toLowerCase() === 'svg')
    const overlaps = things.filter((e) => {
      const b = e.getBoundingClientRect()
      return b.width > 0 && b.height > 0 && Math.min(r.right, b.right) - Math.max(r.left, b.left) > 1 && Math.min(r.bottom, b.bottom) - Math.max(r.top, b.top) > 1
    }).map(name)
    const pushed = things.filter((e) => { const b = e.getBoundingClientRect(); return b.width > 0 && !within(b) }).map(name)
    const keys = Array.from(el.querySelectorAll('button'))
    return { label: r.width, card: c.width, inside: within(r) && keys.every((k) => within(k.getBoundingClientRect())), overlaps, pushed, keys: keys.map((k) => (k.textContent ?? '').trim()) }
  })
}
