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
 * and, where the chat's bar shows beside it, that the two bars end on the same line. A bar in two
 * rows (the Changed view's toolbar) is measured by the line under its title row: `expectSplitLine`.
 * send-key-beside-view.spec.ts measures every view it opens beside the chat.
 */
import { expect, type Locator } from '@playwright/test'

/**
 * Where `el`'s box ends, and where the chat's bar beside it ends: the chat's bar of the same
 * session panel (a page can show two panels), when it shows. With `chatBeside` the spec says the
 * chat is open beside the view, so its bar must be there.
 */
async function lineEnds(el: Locator, what: string, chatBeside: boolean): Promise<{ own: number; chat: number } | null> {
  const ends = await el.evaluate((node) => {
    const shown = (e: Element) => { const r = e.getBoundingClientRect(); return r.width > 0 && r.height > 0 }
    const bottom = (e: Element) => Math.round(e.getBoundingClientRect().bottom * 10) / 10
    const chat = [...(node.closest('.session-panel')?.querySelectorAll('.session-chat-bar') ?? [])].find(shown)
    return chat ? { own: bottom(node), chat: bottom(chat) } : null
  })
  if (chatBeside) expect(ends, `${what}: the chat's bar shows beside the view, in the same session panel`).not.toBeNull()
  return ends
}

/**
 * A bar in two rows (the Changed view's toolbar in a column of 1280 px or less): `line` is the
 * line it draws under its title row. That line is 43 px down the bar, spans it from edge to edge,
 * and meets the line under the chat's bar where that one shows beside it.
 */
export async function expectSplitLine(bar: Locator, line: Locator, what: string, chatBeside = false): Promise<void> {
  await expect(bar, `${what}: the bar shows`).toBeVisible()
  // In one row (a column wider than 1280 px) it draws no such line: it is a plain split bar then.
  if (!(await line.isVisible())) return expectSplitBar(bar, what, undefined, chatBeside)
  const at = await bar.evaluate((el, lineEl) => {
    const b = el.getBoundingClientRect()
    const l = (lineEl as Element).getBoundingClientRect()
    const r = (n: number) => Math.round(n * 10) / 10
    return { down: r(l.bottom - b.top), thick: r(l.height), left: r(l.left - b.left), right: r(b.right - l.right), paint: getComputedStyle(lineEl as Element).backgroundColor, border: getComputedStyle(el).borderBottomColor }
  }, await line.elementHandle())
  expect(at, `${what}: the line under the title row is 43 px down, 1 px thick, edge to edge, in the bar's own line colour`).toEqual({ down: 43, thick: 1, left: 0, right: 0, paint: at.border, border: at.border })
  const ends = await lineEnds(line, what, chatBeside)
  if (ends) expect(Math.abs(ends.own - ends.chat), `${what}: the line under the title row (${ends.own}) meets the line under the chat's bar (${ends.chat})`).toBeLessThanOrEqual(0.5)
}

/**
 * `bar` is the bar element; `title` its view's name, for a bar that names its view in words;
 * `chatBeside` when the spec has the chat open beside the view (its bar must be there to compare).
 */
export async function expectSplitBar(bar: Locator, what: string, title?: Locator, chatBeside = false): Promise<void> {
  await expect(bar, `${what}: the bar shows`).toBeVisible()
  const height = await bar.evaluate((el) => Math.round(el.getBoundingClientRect().height * 10) / 10)
  expect(height, `${what}: a split bar is 43 px tall, with a key in it or not`).toBe(43)
  // What the user sees is one line across the divider: a 43 px bar under a strip would still step.
  const ends = await lineEnds(bar, what, chatBeside)
  if (ends) expect(Math.abs(ends.own - ends.chat), `${what}: the line under the bar (${ends.own}) meets the line under the chat's bar (${ends.chat})`).toBeLessThanOrEqual(0.5)
  if (!title) return
  await expect(title, `${what}: the bar names its view`).toBeVisible()
  const type = await title.evaluate((el) => {
    const s = getComputedStyle(el)
    return { size: s.fontSize, weight: s.fontWeight }
  })
  expect(type, `${what}: a view's name is 13 px, weight 600`).toEqual({ size: '13px', weight: '600' })
}
