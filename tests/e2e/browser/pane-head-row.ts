/**
 * Where the head of a list column stands against the shell's header row (standard.md "Page heads";
 * web/src/styles/page-head.css, `.pane-head`).
 *
 * 2026-12-21, the UI audit at 1280 px: the title of the left pane of a split view stood at five
 * heights, its words centred 20 px down in Notes and Memory, 25.5 in Org, 26.5 in Passwords and
 * 28.5 in Settings, beside a sidebar header whose brand stands at 20.5. One class holds the head now;
 * tests/web/pane-head-guard.test.ts keeps a view from sizing its own, and this measures the page a
 * spec has open, where the column starts included (a top padding on the column moves its head off
 * the row, and no stylesheet scan sees that).
 */
import { expect, type Locator } from '@playwright/test'

export interface PaneHeadRow {
  /** The shell's header: its top, its bottom, and the centre of the row above its 1 px line. */
  row: { top: number; bottom: number; centre: number }
  head: { top: number; bottom: number; topAligned: boolean }
  /** The centre of the first drawn line of the head's words; null for a head with none (a search bar, a back bar). */
  title: number | null
  /** The centre of every key and every field box that stands in the head, beside the title. */
  keys: { name: string; cy: number }[]
}

/** `head` is one `.pane-head` of a wide window, beside the sidebar. */
export async function paneHeadRow(head: Locator): Promise<PaneHeadRow> {
  return head.evaluate((el) => {
    const shown = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
    const shell = document.querySelector('.sidebar-header')
    if (!shell) throw new Error('the shell shows no sidebar header')
    const s = shell.getBoundingClientRect()
    const line = parseFloat(getComputedStyle(shell).borderBottomWidth) || 0
    const h = el.getBoundingClientRect()
    let first: DOMRect | undefined
    const words = document.createTreeWalker(el, NodeFilter.SHOW_TEXT)
    for (let n = words.nextNode(); n && !first; n = words.nextNode()) {
      if (!(n.textContent ?? '').trim()) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      first = Array.from(range.getClientRects()).find((r) => r.width > 0 && r.height > 0)
    }
    const title = el.matches('.pane-title') ? el : el.querySelector('.pane-title')
    // A key inside a field box (its mic, its clear) is the field's: the box is what stands in the row.
    const keys = Array.from(el.querySelectorAll('button, a.btn, .wn-field'))
      .filter((k) => shown(k) && !(title && title.contains(k)) && !(k.parentElement?.closest('.wn-field')))
      .map((k) => {
        const r = k.getBoundingClientRect()
        return { name: k.getAttribute('data-testid') || k.getAttribute('aria-label') || String(k.className).split(' ').pop() || k.tagName, cy: r.top + r.height / 2 }
      })
    return {
      row: { top: s.top, bottom: s.bottom, centre: s.top + (s.height - line) / 2 },
      head: { top: h.top, bottom: h.bottom, topAligned: el.hasAttribute('data-fit-top') },
      title: first ? first.top + first.height / 2 : null,
      keys,
    }
  })
}

/**
 * A bar that is no pane head (Home's task panel toolbar, an overlay; a session header's first
 * row, one of two) still stands on the shell's row: every key and field box in `row` is centred
 * where the sidebar header's row is.
 */
export async function expectKeysOnShellRow(row: Locator, what: string): Promise<void> {
  await expect(row, `${what}: the row shows`).toBeVisible()
  const m = await paneHeadRow(row)
  expect(m.keys.length, `${what}: the row holds keys`).toBeGreaterThan(0)
  for (const k of m.keys) {
    expect(Math.abs(k.cy - m.row.centre), `${what}: the key ${k.name} is centred ${k.cy} px down, the shell's row ${m.row.centre}`).toBeLessThanOrEqual(0.5)
  }
}

/**
 * The head starts where the shell's header starts and, unless its title has a line under it
 * (`data-fit-top`), ends where it ends; its title's first line and its keys stand on the centre of
 * that row, and so does a field box (Mail's search). A line of words is centred to within a pixel
 * (its box is the font's, not a whole pixel).
 */
export async function expectPaneHeadOnShellRow(head: Locator, what: string): Promise<void> {
  await expect(head, `${what}: the head shows`).toBeVisible()
  await expect(head, `${what}: the head is a .pane-head (page-head.css)`).toHaveClass(/(^|\s)pane-head(\s|$)/)
  await expectHeadOnShellRow(head, what)
}

/**
 * The same measure for a head that is not of the family but is the shell's row whole: a session
 * header of one row (a draft's alone in the strip, a pending panel's).
 */
export async function expectHeadOnShellRow(head: Locator, what: string): Promise<void> {
  await expect(head, `${what}: the head shows`).toBeVisible()
  const m = await paneHeadRow(head)
  expect(Math.abs(m.head.top - m.row.top), `${what}: the head starts ${m.head.top} px down, the shell's header ${m.row.top}`).toBeLessThanOrEqual(0.5)
  if (!m.head.topAligned) {
    expect(Math.abs(m.head.bottom - m.row.bottom), `${what}: the head ends ${m.head.bottom} px down, the shell's header ${m.row.bottom}`).toBeLessThanOrEqual(0.5)
  }
  expect(m.title !== null || m.keys.length > 0, `${what}: the head shows words, a key or a field`).toBe(true)
  if (m.title !== null) expect(Math.abs(m.title - m.row.centre), `${what}: the title's line is centred ${m.title} px down, the shell's row ${m.row.centre}`).toBeLessThanOrEqual(1)
  for (const k of m.keys) {
    expect(Math.abs(k.cy - m.row.centre), `${what}: the key ${k.name} is centred ${k.cy} px down, the shell's row ${m.row.centre}`).toBeLessThanOrEqual(0.5)
  }
}
