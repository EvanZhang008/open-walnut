/** What the browser specs of the lighter thread card (threads_light_card) share: its answers, its keys, and what moved while he pressed. */
import { expect, type Locator, type Page } from '@playwright/test'
import { framesDrawn } from './thread-close-motion-helpers'

export const answer = (card: Locator, words: string) => card.getByTestId('org-request-response').filter({ hasText: words })
export const key = (el: Locator, name: string) => el.getByRole('button', { name, exact: true }).filter({ visible: true })
/** An answer that waits for him says so by its red dot alone. */
export const asksHim = (card: Locator, words: string) => expect(answer(card, words)).toHaveAttribute('data-needs-him', '')
/** The closed field at the card's foot: for a new Request, or with no Request open for the thread. */
export const footKey = (card: Locator) => card.getByTestId('org-thread-reply-key')
/** Opens the field at the card's foot: by its key, or from the card's menu while one Request is open, whose own field is where he writes. */
export async function openFoot(card: Locator): Promise<void> {
  if (await footKey(card).count()) await footKey(card).click()
  else { await card.getByTestId('org-thread-menu-btn').click(); await card.page().getByTestId('org-thread-menu').getByRole('menuitem', { name: 'New request\u2026' }).click() }
  await expect(card.getByTestId('org-thread-light-foot').locator('textarea')).toBeFocused()
}
/** The one field of the Request an answer is in, shut or open. */
export const ownField = (card: Locator, words: string) => card.locator('li.is-request').filter({ has: card.page().getByTestId('org-request-response').filter({ hasText: words }) }).getByTestId('org-thread-box-reply').first()

/** He scrolls through `card`: an answer that was never on his screen is read by no key for several, nor counted by one (web/src/components/org/had-on-screen.ts). */
export async function looksThrough(card: Locator): Promise<void> {
  await expect(async () => {
    // One look at the page, with no wait for an answer that is had between two looks.
    // Its words to the middle, not its box: a decision's is taller than a phone's list, and its choices are no sight of its question.
    await card.evaluate((c) => {
      const el = c.querySelector('[data-not-on-screen]')
      const words = el && [...el.querySelectorAll('.org-request-words, .org-thread-decision-question, .org-thread-compact-words')].find((x) => x.getBoundingClientRect().height > 0)
      const to = words ?? el
      if (!to) return
      to.scrollIntoView({ block: 'center' })
      // In a phone's short list the middle is under the pinned names: on to the middle of what they and the pinned last row leave free.
      let box = to.parentElement!
      while (box.parentElement && !/auto|scroll/.test(getComputedStyle(box).overflowY)) box = box.parentElement
      const v = box.getBoundingClientRect(), x = to.getBoundingClientRect().left + 4
      const clear = (y: number) => { const at = document.elementFromPoint(x, y); return !!at && box.contains(at) && !at.closest('.org-thread-head, .org-request-title, .org-thread-entry-meta, .org-thread-actions') }
      const free = Array.from({ length: Math.floor(v.height / 4) }, (_, i) => v.top + 2 + i * 4).filter(clear), line = to.getBoundingClientRect().top + 10
      if (free.length && !clear(line)) box.scrollTop += line - free[Math.floor(free.length / 2)]!
    })
    await framesDrawn(card.page(), 4)
    expect(await card.locator('[data-not-on-screen]').allTextContents(), 'answers he has not had in sight').toEqual([])
  }).toPass({ timeout: 20_000, intervals: [50] })
}

/** Undo in the row of the key he pressed: as high, as tall, and no further right; it is as wide as its one word. */
export function expectInItsRow(undo: { x: number; y: number; width: number; height: number } | null, seat: { x: number; y: number; width: number; height: number } | null): void {
  expect([undo!.y, undo!.height]).toEqual([seat!.y, seat!.height])
  expect(undo!.x + undo!.width).toBeLessThanOrEqual(seat!.x + seat!.width + 0.5)
}

/** `el` to the middle of its list by his wheel: the list holds the place he had against a scroll that is none of his, after a new width of the window too. */
export async function wheelToMiddle(el: Locator): Promise<void> {
  const page = el.page()
  const to = await el.evaluate((x) => {
    let box = x.parentElement!
    while (box.parentElement && !(box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY))) box = box.parentElement
    const v = box.getBoundingClientRect(), r = x.getBoundingClientRect(), mid = (v.top + v.bottom) / 2
    return { x: v.left + v.width / 2, y: mid, by: (r.top + r.bottom) / 2 - mid }
  })
  await page.mouse.move(to.x, to.y)
  await page.mouse.wheel(0, to.by)
  await framesDrawn(page, 20)
}

/** Where each of `els` stands on every frame while `during` runs: the most any edge of it was off; in `within`, where what comes over the chat (a banner) moves no card. */
export async function moved(page: Page, els: Locator[], during: () => Promise<void>, within?: Locator): Promise<number[]> {
  const hs = { from: within ? await within.elementHandle() : null, list: await Promise.all(els.map((x) => x.elementHandle())) }
  await page.evaluate(({ from, list }) => {
    const w = window as Window & { offs?: number[] | null }, edges = (x: Element) => { const r = x.getBoundingClientRect(); return [r.top - (from?.getBoundingClientRect().top ?? 0), r.left, r.width, r.height] }
    const was = list.map((x) => edges(x!))
    w.offs = list.map(() => 0)
    const read = () => { if (!w.offs) return; list.forEach((x, i) => { w.offs![i] = Math.max(w.offs![i]!, x!.isConnected ? Math.max(...edges(x!).map((v, j) => Math.abs(v - was[i]![j]!))) : 1e4) }); requestAnimationFrame(read) }
    read()
  }, hs)
  await during()
  await framesDrawn(page, 20)
  return page.evaluate(() => { const w = window as Window & { offs?: number[] | null }, o = w.offs!; w.offs = null; return o.map((x) => Math.round(x * 10) / 10) })
}

/**
 * What is wrong in the drawing of `card` at the width it has now: two texts or keys on each other, words cut at an edge or
 * broken in their middle, a hint in an empty field that does not fit, anything past the card's own edge. None: it is sound.
 */
export const crowded = (card: Locator): Promise<string[]> => card.evaluate((root) => {
  const edge = root.getBoundingClientRect(), out: string[] = [], parts: Array<{ el: Element; name: string; r: DOMRect }> = []
  /** Up to the card: the boxes that cut what is in them; null: it is not drawn, or only read out. */
  const cuts = (el: Element | null): DOMRect[] | null => {
    const all: DOMRect[] = []
    // A hidden part may hold one that is not.
    if (el && getComputedStyle(el).visibility === 'hidden') return null
    for (let e = el; e && e !== root.parentElement; e = e.parentElement) {
      const s = getComputedStyle(e), r = e.getBoundingClientRect()
      if (s.opacity === '0' || s.display === 'none' || s.color === 'rgba(0, 0, 0, 0)' || (s.position === 'absolute' && r.width <= 1)) return null
      if (s.overflowX === 'auto' || s.overflowX === 'scroll') return null
      if (s.overflowX !== 'visible' && s.display !== 'inline') all.push(r)
    }
    return all
  }
  /** Folded away under the end of its box (his long words show two lines). */
  const under = (r: DOMRect, by: DOMRect[]) => by.some((c) => r.top >= c.bottom - 2 || r.bottom <= c.top + 2)
  const KEY = 'button, textarea, input, a[href]', cut = (r: DOMRect, by: DOMRect[]) => by.some((c) => r.right > c.right + 1.5 || r.left < c.left - 1.5)
  for (const el of Array.from(root.querySelectorAll(KEY))) {
    const r = el.getBoundingClientRect(), by = cuts(el), name = (el.textContent || el.getAttribute('aria-label') || el.getAttribute('placeholder') || '').trim().slice(0, 24)
    if (!by || !r.width || el.closest('[inert]') || el.closest('.org-request-more')) continue
    parts.push({ el, name, r })
    if (cut(r, by)) out.push(`cut: ${name}`)
  }
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  for (let n = texts.nextNode(); n; n = texts.nextNode()) {
    const by = n.textContent!.trim() ? cuts(n.parentElement) : null
    if (!by || n.parentElement!.closest('textarea, [inert]')) continue
    const range = document.createRange()
    for (const word of n.textContent!.matchAll(/[A-Za-z0-9:']+|[^\sA-Za-z0-9:']/g)) {
      range.setStart(n, word.index); range.setEnd(n, word.index + word[0].length)
      const lines = Array.from(range.getClientRects()).filter((r) => r.width > 0 && !under(r, by))
      if (new Set(lines.map((r) => Math.round(r.top))).size > 1) out.push(`broken: ${word[0]}`)
      // One line of a key that opens the rest (the card's latest) is cut on purpose.
      if (!n.parentElement!.closest('[aria-expanded]') && lines.some((r) => cut(r, by))) out.push(`cut: ${word[0]} (${n.textContent!.trim().slice(0, 24)})`)
    }
    range.selectNodeContents(n)
    // "... More" lies over the end of his words, on a ground of its own.
    if (!n.parentElement!.closest('button, .org-request-more')) for (const r of Array.from(range.getClientRects())) if (r.width && !cut(r, by) && !under(r, by)) parts.push({ el: n.parentElement!, name: n.textContent!.trim().slice(0, 24), r })
  }
  for (const f of Array.from(root.querySelectorAll('textarea'))) {
    if (f.value || !f.placeholder || !f.clientWidth || cuts(f) === null) continue
    const s = getComputedStyle(f), ink = document.createElement('canvas').getContext('2d')!
    ink.font = getComputedStyle(f, '::placeholder').font || s.font
    const need = ink.measureText(f.placeholder).width, has = f.clientWidth - parseFloat(s.paddingLeft) - parseFloat(s.paddingRight)
    if (need > has + 1) out.push(`hint cut: ${f.placeholder} ${Math.round(need)} in ${Math.round(has)}`)
  }
  for (const { name, r } of parts) if (r.right > edge.right + 0.5 || r.left < edge.left - 0.5 || r.bottom > edge.bottom + 0.5) out.push(`past the edge: ${name}`)
  for (const [i, a] of parts.entries()) for (const b of parts.slice(i + 1)) {
    if (a.el === b.el || a.el.contains(b.el) || b.el.contains(a.el)) continue
    const x = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left), y = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top)
    if (x > 1 && y > 3) out.push(`on each other: ${a.name} | ${b.name} ${Math.round(x)}`)
  }
  return [...new Set(out)]
})
