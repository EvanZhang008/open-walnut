/**
 * How many columns a Settings table has room for, by the width of the box it stands in.
 *
 * The columns a table shows are decided here and rendered, never hidden by CSS: a fixed-layout
 * table counts the columns of every row, so a row that spans the table (an empty state, an opened
 * row's detail) kept every hidden column alive, and they took the room of the name column
 * (2026-12-10 audit, 390 px: Real Use's "Tool" column was 28 px wide, Walnut Health's alarm names
 * wrapped a word a line).
 */
export type TableFit = 'wide' | 'mid' | 'small'

/** A pane wider than this shows every column. */
export const FIT_WIDE_OVER = 860
/** A pane this wide or narrower shows only the columns no row reads without. */
export const FIT_SMALL_UP_TO = 560

/** The fit of a box `width` px wide; 0 (not measured yet) is wide, so the first paint drops nothing by guess. */
export function tableFit(width: number): TableFit {
  if (width <= 0 || width > FIT_WIDE_OVER) return 'wide'
  return width > FIT_SMALL_UP_TO ? 'mid' : 'small'
}

/** What a column needs to be shown: `wide` only in a wide pane, `mid` in a wide or mid one, nothing: always. */
export type ColumnNeed = 'wide' | 'mid' | undefined

export const columnFits = (need: ColumnNeed, fit: TableFit): boolean =>
  need === undefined || fit === 'wide' || (need === 'mid' && fit === 'mid')
