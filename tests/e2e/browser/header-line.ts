/**
 * Where the first line of a header row's title stands against the keys beside it.
 *
 * 2026-11-23, the user, of a header whose name, counts and tools stood at three heights: "why this
 * 3 part not aligned". 2026-12-20, measured on every row marked `data-fit-header`: seven more
 * stood 2 to 3 px off, a title's 22 px line at the top of a 28 px key, or words on a baseline
 * beside a key that starts with an icon. The rule that places them is in
 * web/src/styles/header-fit.css; tests/web/header-line-guard.test.ts keeps a row from taking an
 * alignment of its own. This measures the row a spec has open.
 */
import { expect, type Locator } from '@playwright/test'

export interface HeaderLine {
  /** The centre of the first drawn line of the title's words. */
  title: number
  /** The centre of every key that stands beside that line. */
  keys: { name: string; cy: number }[]
}

/** `row` is one element marked `data-fit-header`. */
export async function headerLine(row: Locator): Promise<HeaderLine> {
  return row.evaluate((el) => {
    const shown = (e: Element) => e.getClientRects().length > 0 && getComputedStyle(e).visibility !== 'hidden'
    const title = Array.from(el.querySelectorAll('[data-fit-title]')).find((t) => t.closest('[data-fit-header]') === el && shown(t))
    if (!title) throw new Error('the row shows no title (data-fit-title)')
    let line: DOMRect | undefined
    const words = document.createTreeWalker(title, NodeFilter.SHOW_TEXT)
    for (let n = words.nextNode(); n && !line; n = words.nextNode()) {
      if (!(n.textContent ?? '').trim()) continue
      const range = document.createRange()
      range.selectNodeContents(n)
      line = Array.from(range.getClientRects()).find((r) => r.width > 0 && r.height > 0)
    }
    if (!line) throw new Error('the title shows no words')
    const first = line
    const keys = Array.from(el.querySelectorAll('button, a.btn, [data-fit-button], [role="button"], [data-header-pill]'))
      .filter((k) => k.closest('[data-fit-header]') === el && !title.contains(k) && shown(k))
      .map((k) => {
        const r = k.getBoundingClientRect()
        return { name: k.getAttribute('data-testid') || k.getAttribute('aria-label') || String(k.className).split(' ').pop() || k.tagName, top: r.top, bottom: r.bottom, cy: r.top + r.height / 2 }
      })
      // A key on a lower line of a head that wrapped is not beside the title's first line.
      .filter((k) => k.top < first.bottom && k.bottom > first.top)
      .map(({ name, cy }) => ({ name, cy }))
    return { title: first.top + first.height / 2, keys }
  })
}

/**
 * The first line of the row's title stands on the centre line of each key beside it. A drawn line
 * of words is centred in its line box to the half pixel, so 1 px is the measure's own slack; the
 * rows this guards stood 2 to 3.5 px off.
 */
export async function expectTitleOnKeysLine(row: Locator, what: string): Promise<void> {
  await expect.poll(async () => (await headerLine(row)).keys.length, { message: `${what}: a key stands beside its title` }).toBeGreaterThan(0)
  const { title, keys } = await headerLine(row)
  for (const k of keys) {
    expect(Math.abs(k.cy - title), `${what}: the title's first line stands on the centre line of the key ${k.name} (${title} against ${k.cy})`).toBeLessThanOrEqual(1)
  }
}
