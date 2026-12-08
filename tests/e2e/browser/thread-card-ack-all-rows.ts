/**
 * The sticky actions row of a card taller than its list (thread-card-ack-all.spec.ts): where the list
 * ends on screen, where the row and the card stand, and the list scrolled to a place. Read in the page,
 * scroll-free numbers in CSS pixels. The row is found by the card button's class, so its kept room (the
 * button hidden while boxes grey one by one) finds it too.
 */
import type { Locator } from '@playwright/test'

export interface RowPlace {
  position: string; rowTop: number; rowBottom: number; listTop: number; listBottom: number
  lastBoxBottom: number; cardTop: number; cardBottom: number; cardHeight: number
  /** The list's scroll offset and the top of the list's content (its first child), for a failure's message. */
  scrollTop: number; contentTop: number
}

/** The row holding the card button (or its kept room), the list's edges, the card's. */
export function rowPlace(card: Locator): Promise<RowPlace> {
  return card.evaluate((el) => {
    let s = el.parentElement
    while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement
    const bounds = (s ?? document.documentElement).getBoundingClientRect()
    const bottom = Math.min(bounds.bottom, window.innerHeight)
    const r = el.querySelector<HTMLElement>('.org-thread-ack-all')!.closest<HTMLElement>('.org-thread-actions, .ask-card-answer')!
    const rr = r.getBoundingClientRect()
    const boxes = el.querySelectorAll('[data-testid="org-thread-entry"]')
    const last = boxes[boxes.length - 1]!.getBoundingClientRect()
    const c = el.getBoundingClientRect()
    const first = (s ?? document.documentElement).firstElementChild?.getBoundingClientRect().top ?? 0
    return { position: getComputedStyle(r).position, rowTop: rr.top, rowBottom: rr.bottom, listBottom: bottom, listTop: bounds.top, lastBoxBottom: last.bottom, cardBottom: c.bottom, cardTop: c.top, cardHeight: c.height, scrollTop: s?.scrollTop ?? 0, contentTop: first }
  })
}

/**
 * Scrolls the card's list: `offset` puts the card's top that far under the list's top; 'end' puts the
 * card's end in view; an element `{ at }` (a selector inside the card) puts that element's middle
 * `px` above the list's bottom. Says whether the card is taller than the list.
 */
export function scrollCard(card: Locator, to: number | 'end' | { at: string; px: number }): Promise<{ tall: boolean }> {
  return card.evaluate((el, to) => {
    let s = el.parentElement
    while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement
    const box = s ?? document.documentElement
    const bounds = box.getBoundingClientRect()
    const bottom = Math.min(bounds.bottom, window.innerHeight)
    const c = el.getBoundingClientRect()
    if (to === 'end') box.scrollTop += c.bottom - (bottom - 24)
    else if (typeof to === 'number') box.scrollTop += c.top - (bounds.top + to)
    else {
      const t = el.querySelector(to.at)!.getBoundingClientRect()
      box.scrollTop += (t.top + t.height / 2) - (bottom - to.px)
    }
    return { tall: c.height > bottom - bounds.top }
  }, to)
}

/** The row is stuck: in sight at the list's bottom edge while the card's end is below it. */
export function stuck(r: RowPlace): boolean {
  return r.position === 'sticky' && r.cardBottom > r.listBottom + 8 && r.rowTop >= r.listTop && r.listBottom - r.rowBottom <= 2 && r.listBottom - r.rowBottom >= -1
}
