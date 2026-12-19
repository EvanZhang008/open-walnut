/**
 * Who put a chat's box at its end: every write to a `.session-history` box that lands within
 * `near` px of its end (scrollTop, scrollTo, scroll, scrollBy, a row's scrollIntoView), with the
 * stack of the code that made it, and every scroll event that reached the end with no such write in
 * the same frame (the browser's own move: scroll anchoring, a clamp as the box shrank).
 *
 * The fixture serves a built bundle, so a stack names minified places only: the chat's own scroll
 * log is kept too, and its lines name the follow path that wrote (`content SCROLL(msgs=..,forced)`,
 * `debounced SCROLL(..)`, a jump's forensics). It prints through a box's first load without its
 * debug switch (SessionChatHistory scrollLog), which stays off here: more logging could move the
 * very timing the spec fails on.
 *
 * For a spec whose failure is "the box was taken to its end" and that fails only on some machines
 * (first-open-wheel-before-rows.spec.ts on main CI's runners, 2026-12-19, never on a dev host): its
 * message then names the writer instead of only the number.
 */
import type { Page } from '@playwright/test'

export interface EndWrite { how: string; to: number; end: number; t: number; stack: string }

/** The chat's scroll log lines each page printed, newest last (at most LOG_MAX). */
const scrollLogs = new WeakMap<Page, string[]>()
const LOG_MAX = 60

/** Records from the page's first script on; read with `endWrites`. */
export async function recordEndWrites(page: Page, near = 200): Promise<void> {
  const lines: string[] = []
  scrollLogs.set(page, lines)
  page.on('console', (m) => {
    const t = m.text()
    if (!/^\[scroll(-jump)?:/.test(t)) return
    lines.push(t.slice(0, 220))
    if (lines.length > LOG_MAX) lines.shift()
  })
  await page.addInitScript((nearPx) => {
    const w = window as unknown as { __endWrites: EndWrite[]; __endWriteFrame: number }
    w.__endWrites = []
    w.__endWriteFrame = -1
    let frame = 0
    const tick = () => { frame++; requestAnimationFrame(tick) }
    requestAnimationFrame(tick)
    const boxOf = (el: Element | null) => (el?.classList?.contains('session-history') ? el : null)
    const note = (el: Element, how: string, to: number) => {
      const end = el.scrollHeight - el.clientHeight
      if (end <= nearPx || to < end - nearPx || w.__endWrites.length >= 40) return
      w.__endWriteFrame = frame
      const stack = (new Error().stack ?? '').split('\n').slice(2, 14).map((l) => l.trim().replace(/https?:\/\/[^/\s]+/g, '')).join(' < ')
      w.__endWrites.push({ how, to: Math.round(to), end, t: Math.round(performance.now()), stack })
    }
    const top = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollTop')!
    Object.defineProperty(Element.prototype, 'scrollTop', {
      configurable: true,
      get() { return top.get!.call(this) },
      set(v: number) { if (boxOf(this)) note(this, 'scrollTop', Number(v)); top.set!.call(this, v) },
    })
    for (const m of ['scrollTo', 'scroll', 'scrollBy'] as const) {
      const was = Element.prototype[m] as (...a: unknown[]) => void
      Element.prototype[m] = function (this: Element, ...a: unknown[]) {
        if (boxOf(this)) {
          const x = a[0] as { top?: number } | number | undefined
          const v = typeof x === 'number' ? Number(a[1]) : Number(x?.top ?? this.scrollTop)
          note(this, m, m === 'scrollBy' ? this.scrollTop + v : v)
        }
        return was.apply(this, a)
      } as never
    }
    const into = Element.prototype.scrollIntoView
    Element.prototype.scrollIntoView = function (this: Element, ...a: unknown[]) {
      const box = this.closest('.session-history')
      const ret = (into as (...b: unknown[]) => void).apply(this, a)
      if (box) note(box, 'scrollIntoView', box.scrollTop)
      return ret
    } as never
    document.addEventListener('scroll', (e) => {
      const el = boxOf(e.target as Element)
      if (!el || w.__endWriteFrame === frame) return
      const end = el.scrollHeight - el.clientHeight
      if (end > nearPx && el.scrollTop >= end - nearPx && w.__endWrites.length < 40) w.__endWrites.push({ how: 'scroll event, no write', to: Math.round(el.scrollTop), end, t: Math.round(performance.now()), stack: '' })
    }, { capture: true, passive: true })
  }, near)
}

/** What was recorded, as one line for an assertion's message. */
export async function endWrites(page: Page): Promise<string> {
  const got = await page.evaluate(() => (window as unknown as { __endWrites?: EndWrite[] }).__endWrites ?? [])
  const writes = got.length ? got.slice(0, 6).map((w) => `${w.how} to ${w.to} of ${w.end} at ${w.t} ms${w.stack ? `: ${w.stack}` : ''}`).join(' || ') : 'no write reached the end'
  const log = (scrollLogs.get(page) ?? []).filter((l) => /SCROLL|pin|forced|jump/i.test(l)).slice(-20)
  return `${writes}; scroll log: ${log.length ? log.join(' | ') : 'none'}`
}
