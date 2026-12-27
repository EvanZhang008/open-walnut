/**
 * What a jump did to a session's chat, for a spec to ask (thread-jump-one-on-screen.spec.ts).
 *
 * The mark on the row lasts 1.5 s, which a slow engine takes to draw a few frames, so it is watched from before the press,
 * never looked for after it; and "nothing moves" waits until the chat stood still, not for a number of frames.
 */
import { expect, type Locator, type Page } from '@playwright/test'

/** The rows the chat marks from now on, by id. */
export const watchMarks = (chat: Locator) => chat.evaluate((box) => {
  const seen: string[] = (window as unknown as { __marks: string[] }).__marks = []
  new MutationObserver((all) => {
    for (const { target, oldValue } of all) {
      const el = target as HTMLElement
      if (el.classList.contains('user-messages-highlight') && !oldValue?.includes('user-messages-highlight')) seen.push(el.dataset.messageId ?? '')
    }
  }).observe(box, { subtree: true, attributes: true, attributeFilter: ['class'], attributeOldValue: true })
})
export const marks = (page: Page) => page.evaluate(() => (window as unknown as { __marks: string[] }).__marks)
/** The chat marked row `id`, once, since it was last asked. */
export async function expectMarked(page: Page, id: string): Promise<void> {
  await expect.poll(() => marks(page), { message: 'his message is marked in the chat', timeout: 15_000 }).toEqual([id])
  await page.evaluate(() => { (window as unknown as { __marks: string[] }).__marks.length = 0 })
}
/** Waits until the chat has stood still for a second: not scrolled, no row of it taller. */
export const atRest = (chat: Locator) => chat.evaluate((box) => new Promise<void>((done) => {
  let was = '', since = 0
  const look = (now: number) => {
    const is = `${box.scrollTop} ${box.scrollHeight}`
    if (is !== was) { was = is; since = now }
    if (now - since < 1_000) requestAnimationFrame(look)
    else done()
  }
  requestAnimationFrame(look)
}))

/** The message in the middle of the chat's view: the line the page keeps still for him. */
export const readingAt = (chat: Locator) => chat.evaluate((box) => {
  const { top, height } = box.getBoundingClientRect()
  const middle = top + height / 2
  return [...box.querySelectorAll<HTMLElement>('[data-message-id]')].find((el) => { const r = el.getBoundingClientRect(); return r.height > 0 && r.bottom >= middle })?.dataset.messageId ?? null
})
/** How far the chat is from its end. */
export const fromEnd = (chat: Locator) => chat.evaluate((el) => el.scrollHeight - el.scrollTop - el.clientHeight)
export const topOf = (chat: Locator, id: string) => chat.locator(`[data-message-id="${id}"]`).first().evaluate((el) => Math.round(el.getBoundingClientRect().top))

/**
 * A page busy as one just loaded is: from `press` on, the page's own work (what React draws outside a press, posted to a
 * MessagePort, and every timer, one of which could draw it on its way) runs `frames` frames after it was asked for, each
 * time. Before the page loads.
 */
export async function drawsLate(page: Page, frames = 30): Promise<{ press: () => Promise<void> }> {
  await page.addInitScript(() => {
    const w = window as unknown as { __late: number }
    w.__late = 0
    const late = (run: () => void) => { let left = w.__late; const next = () => { if (left-- > 0) requestAnimationFrame(next); else run() }; next() }
    const post = MessagePort.prototype.postMessage as (this: MessagePort, ...a: unknown[]) => void
    MessagePort.prototype.postMessage = function (this: MessagePort, ...a: unknown[]) { late(() => post.apply(this, a)) } as typeof MessagePort.prototype.postMessage
    const timer = window.setTimeout.bind(window) as (run: () => void, ms?: number) => number
    window.setTimeout = ((run: unknown, ms?: number, ...a: unknown[]) => timer(() => late(() => (run as (...x: unknown[]) => void)(...a)), ms)) as typeof window.setTimeout
  })
  return { press: () => page.evaluate((n) => { (window as unknown as { __late: number }).__late = n }, frames) }
}
