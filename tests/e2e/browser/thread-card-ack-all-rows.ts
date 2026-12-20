/**
 * The sticky actions row of a card taller than its list (thread-card-ack-all.spec.ts): where the list
 * ends on screen, where the row and the card stand, and the list scrolled to a place. Read in the page,
 * scroll-free numbers in CSS pixels. The row is found by the card button's class, so its kept room (the
 * button hidden while boxes grey one by one) finds it too.
 */
import type { Locator } from '@playwright/test'
import { SCROLL_REPICK_EVENT } from '../../../web/src/hooks/scroll-anchor'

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
 *
 * It returns once the scroll has landed as the list sees a person's: its scroll event is out and the
 * list's scroll keeper (useScrollAnchor) has picked its row at the new place. Until then the keeper
 * still holds the row it picked before, and a scroll that came with no wheel, key or press reads to it
 * as the engine's own pull when that row sat at the list's end: the next pick, his pointer leaving
 * the list, puts it back. WebKit sent that pointer leave before the scroll's event, and the list went
 * back to its end (2026-12-09: 730 px, the key the next step presses out of sight). So the keeper is
 * then asked to pick again (SCROLL_REPICK_EVENT, what his pointer moving to another card does), and
 * the scroll must stand; without the wait this fails in every engine.
 */
export async function scrollCard(card: Locator, to: number | 'end' | { at: string; px: number }): Promise<{ tall: boolean }> {
  const r = await card.evaluate(async (el, { to, repick }) => {
    let s = el.parentElement
    while (s && !/auto|scroll/.test(getComputedStyle(s).overflowY)) s = s.parentElement
    const box = s ?? document.documentElement
    const bounds = box.getBoundingClientRect()
    const bottom = Math.min(bounds.bottom, window.innerHeight)
    const c = el.getBoundingClientRect()
    const from = box.scrollTop
    // The scroll's event, waited for before the write so none is missed (a frame on when none comes).
    const landed = new Promise<void>((done) => {
      const end = () => { box.removeEventListener('scroll', end); requestAnimationFrame(() => done()) }
      box.addEventListener('scroll', end, { passive: true })
      requestAnimationFrame(() => requestAnimationFrame(end))
    })
    if (to === 'end') box.scrollTop += c.bottom - (bottom - 24)
    else if (typeof to === 'number') box.scrollTop += c.top - (bounds.top + to)
    else {
      const t = el.querySelector(to.at)!.getBoundingClientRect()
      box.scrollTop += (t.top + t.height / 2) - (bottom - to.px)
    }
    await landed
    const moved = box.scrollTop
    if (Math.abs(moved - from) >= 0.5) box.dispatchEvent(new Event(repick))
    return { tall: c.height > bottom - bounds.top, moved, kept: box.scrollTop }
  }, { to, repick: SCROLL_REPICK_EVENT })
  if (Math.abs(r.kept - r.moved) >= 0.5) throw new Error(`the list's scroll keeper took the scroll back (${r.moved} to ${r.kept}): the scroll had not landed`)
  return { tall: r.tall }
}

/** The row is stuck: in sight at the list's bottom edge while the card's end is below it. */
export function stuck(r: RowPlace): boolean {
  return r.position === 'sticky' && r.cardBottom > r.listBottom + 8 && r.rowTop >= r.listTop && r.listBottom - r.rowBottom <= 2 && r.listBottom - r.rowBottom >= -1
}

/**
 * What a click at the centre of the Send of the card's one box field would hit (2026-12-19, QA: a field
 * low in a card, its Send under the card's stuck row): 'send', else the test id (or class) of what lies
 * over it. Also where the Send and the field stand, for a failure's message.
 */
export function atSend(card: Locator): Promise<{ hit: string; sendTop: number; sendBottom: number; fieldTop: number; focused: boolean }> {
  return card.evaluate((el) => {
    // The card's one field at its end (thread-card-field.tsx).
    const send = el.querySelector<HTMLElement>('.org-thread-follow.is-card-field [data-testid="org-thread-follow-send"]')!
    const field = el.querySelector<HTMLElement>('.org-thread-follow.is-card-field [data-testid="org-thread-follow-input"]')!
    const r = send.getBoundingClientRect()
    const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)
    const hit = !at ? 'nothing' : send.contains(at) ? 'send' : (at.closest('[data-testid]')?.getAttribute('data-testid') ?? String(at.className))
    return { hit, sendTop: r.top, sendBottom: r.bottom, fieldTop: field.getBoundingClientRect().top, focused: document.activeElement === field }
  })
}
