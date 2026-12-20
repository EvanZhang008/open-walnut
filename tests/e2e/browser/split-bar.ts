/**
 * The bar of a view beside the chat: its height, and the type its view's name is written in.
 *
 * 2026-12-20, measured on every bar that shares the split bar height (43 px): the Board's bar, the
 * terminal's and, when they held a key, the Threads' and the Inbox's stood 45 px tall (8 px of
 * padding around a 28 px key), so the line under them stepped 2 px against the chat's bar. A
 * view's name was 13 px in four bars and 12 px in three. The bars take their padding from
 * `--split-bar-pad` now and a view's name wears `split-bar-title` (web/src/styles/globals.css);
 * tests/web/split-bar-guard.test.ts keeps the style sheets there. This measures the bar a spec
 * has open, on a desktop width (a phone's larger keys make a bar taller on purpose): its height,
 * and, where the chat's bar shows beside it, that the two bars end on the same line.
 */
import { expect, type Locator } from '@playwright/test'

/** `bar` is the bar element; `title` its view's name, for a bar that names its view in words. */
export async function expectSplitBar(bar: Locator, what: string, title?: Locator): Promise<void> {
  await expect(bar, `${what}: the bar shows`).toBeVisible()
  const height = await bar.evaluate((el) => Math.round(el.getBoundingClientRect().height * 10) / 10)
  expect(height, `${what}: a split bar is 43 px tall, with a key in it or not`).toBe(43)
  // What the user sees is one line across the divider: a 43 px bar under a strip would still step.
  const lines = await bar.evaluate((el) => {
    const shown = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
    const bottom = (e: Element) => Math.round(e.getBoundingClientRect().bottom * 10) / 10
    for (let up = el.parentElement; up; up = up.parentElement) {
      const chat = [...up.querySelectorAll('.session-chat-bar')].find(shown)
      if (chat) return { bar: bottom(el), chat: bottom(chat) }
    }
    return null
  })
  if (lines) expect(Math.abs(lines.bar - lines.chat), `${what}: the line under the bar (${lines.bar}) meets the line under the chat's bar (${lines.chat})`).toBeLessThanOrEqual(0.5)
  if (!title) return
  await expect(title, `${what}: the bar names its view`).toBeVisible()
  const type = await title.evaluate((el) => {
    const s = getComputedStyle(el)
    return { size: s.fontSize, weight: s.fontWeight }
  })
  expect(type, `${what}: a view's name is 13 px, weight 600`).toEqual({ size: '13px', weight: '600' })
}
