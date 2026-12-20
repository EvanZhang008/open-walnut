/**
 * What a chat column gives a child that no rule of the sheets names
 * (web/src/styles/tree-split.css, `.session-panel-chat-col:is(.is-tree-split, .has-reader) > *`).
 *
 * Split (a reading pane, Tree Mode's pages) the column is a grid and each of its children has a
 * place in it. A child with no place of its own (an overlay added later) covers the whole column:
 * left to auto placement it would open an implicit row under the composer. One pane, the column
 * is a flex column and such a child has no grid place at all.
 *
 * No test read that before 2026-12-20, when a rewrite of the rule was tried and taken back (the
 * rule's own comment says why). A later rewrite has to keep it, so this reads it in the engine:
 * the child's computed place, and where the child's box lands.
 *
 * The child is put in and taken out within one script turn: no frame is drawn with it.
 */
import { expect, type Locator } from '@playwright/test'

export interface UnnamedChild {
  /** The column's computed `display`. */
  display: string
  /** The child's computed grid place, `row-start / column-start / row-end / column-end`. */
  child: string
  /** The child's box against the column's, in px: how far each edge stands from the column's. */
  off: { top: number; left: number; bottom: number; right: number }
  /** The column's rows, counted before the child was put in and with it in. */
  rows: [number, number]
}

export const WHOLE_COLUMN = '1 / 1 / -1 / -1'
export const NO_PLACE = 'auto / auto / auto / auto'

/** Puts a child with no class into the panel's chat column, reads it, and takes it out again. */
export async function unnamedChildOf(panel: Locator): Promise<UnnamedChild> {
  return panel.locator('.session-panel-chat-col').first().evaluate((col) => {
    const place = (el: Element) => {
      const cs = getComputedStyle(el)
      return [cs.gridRowStart, cs.gridColumnStart, cs.gridRowEnd, cs.gridColumnEnd].join(' / ')
    }
    const rows = () => getComputedStyle(col).gridTemplateRows.split(/\s+/).filter(Boolean).length
    const before = rows()
    const child = document.createElement('div')
    child.style.pointerEvents = 'none'
    col.appendChild(child)
    try {
      const a = col.getBoundingClientRect()
      const b = child.getBoundingClientRect()
      const px = (n: number) => Math.round(n * 10) / 10
      return {
        display: getComputedStyle(col).display,
        child: place(child),
        off: { top: px(b.top - a.top), left: px(b.left - a.left), bottom: px(a.bottom - b.bottom), right: px(a.right - b.right) },
        rows: [before, rows()] as [number, number],
      }
    } finally {
      child.remove()
    }
  })
}

/**
 * Split: the column is a grid, the child says the whole column, its box is the column's and the
 * column has no more rows with it in. One pane: a flex column, no grid place.
 */
export async function expectUnnamedChild(panel: Locator, split: boolean, when: string): Promise<void> {
  const got = await unnamedChildOf(panel)
  const said = { display: got.display, child: got.child }
  if (!split) {
    expect(said, when).toEqual({ display: 'flex', child: NO_PLACE })
    return
  }
  expect(said, when).toEqual({ display: 'grid', child: WHOLE_COLUMN })
  expect(got.rows[1], `${when}: the child opened no row of its own`).toBe(got.rows[0])
  for (const [edge, px] of Object.entries(got.off)) expect(Math.abs(px), `${when}: the child's ${edge} edge is the column's`).toBeLessThanOrEqual(1)
}
