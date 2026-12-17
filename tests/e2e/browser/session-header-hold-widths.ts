/**
 * The column widths session-header-chips-hold-place.spec.ts opens its columns at, and what each
 * width must hold on the tool row for the spec's claims to mean anything.
 *
 * Which chips fit at a width depends on every fixed key of the header (the `fixed` items of
 * TOOL_ITEMS in web/src/components/sessions/useSessionHeaderFit.ts), not only on the chips: when
 * Minimize became a fixed key (2026-12-16) it took the 31 px Files had at 420 px, Files folded into
 * "...", and the three tests that aim at Files went red in CI alone. So the widths live here, each
 * with the row it is drawn with, and tests/web/session-header-hold-widths-guard.test.ts prices every
 * claim with the real fit (fitToolRow) and the keys TOOL_ITEMS has today: a new fixed key, or one
 * that stops yielding, fails there, in the unit tier, naming the width to move.
 *
 * No Playwright import: the guard loads this file in vitest.
 */

/** A column's width minus its tool row's (the panel's padding), as Chromium lays out Home's columns. */
export const COLUMN_ROW_INSET_PX = 28

/** The chips' widths in these columns, as Chromium lays them out (the spec's readings print them, 2026-12-17). */
export const CHIP_PX: Record<string, number> = { fork: 46, changed: 71, files: 47, terminal: 67, board: 54 }
/** The "..." chip. */
export const MORE_PX = 36

/**
 * The narrow column the tests that aim at Files open (a reload, a deep link, a chat reference, a
 * deleted task): Fork, Changed and Files on the row with Watch, Locate and every other fixed key,
 * Terminal (and Board) in "...". It was 420 px until Minimize became a fixed key (2026-12-16): its
 * 28 px key and 3 px gap folded Files there. 450 px leaves the room 420 px left before: about 14 px
 * to spare for Files, and about 17 px short of Terminal, so the row stays a narrow one.
 */
export const AIM_PX = 450
/** A column wide enough for Fork and Board both on the row, where each spacer must sit where its control was. */
export const WIDE_PX = 760
/**
 * The narrow ladder's first rung: Home's column floor (HOME_COLUMN_MIN_PX in web/src/pages/columnSizing.ts,
 * 3e6f9d73df). Every fixed key and "..." stay on its row (Fork waits in "..."); below about 254 px the
 * row cannot hold them, Locate yields first, and the ladder's claim that Watch and Locate stay breaks.
 */
export const NARROWEST_PX = 280
/** The narrow ladder: nothing moves into "..." when the record lands, at each rung. */
export const LADDER_PX = [NARROWEST_PX, 300, 340, 380, 420]
/** The plan session's narrow widths: the late Plan chip joins "..." (or the row) and moves nothing. */
export const PLAN_LADDER_PX = [300, 340, 420]
/** A column where a session known to have no task has Files and Terminal on the row. */
export const TASKLESS_PX = 380
/** The column a prefix chat reference folds into: a session with no task, Files and Terminal on the row. */
export const PREFIX_FOLD_PX = 420

/**
 * The row a column is drawn with, by what the page knows of the session's task:
 *  - `task`: a task, known or waiting for the record (Fork drawn, enabled or waiting; Watch and
 *    Locate drawn, or kept as spacers of the same width);
 *  - `lead`: a lead's task, so Board too;
 *  - `none`: known to have no task (no Fork, Board, Watch or Locate, and no places kept for them).
 */
export type RowKind = 'task' | 'lead' | 'none'

/** The header ids a column of that kind draws beside the fixed keys. */
export const ROW_CHIPS: Record<RowKind, string[]> = {
  task: ['fork', 'changed', 'files', 'terminal'],
  lead: ['fork', 'changed', 'files', 'board', 'terminal'],
  none: ['changed', 'files', 'terminal'],
}
/** The fixed keys a column of that kind does not draw (they need a task). */
export const ROW_WITHOUT: Record<RowKind, string[]> = { task: [], lead: [], none: ['watch', 'locate'] }

export interface WidthClaim {
  /** The test that relies on it. */
  test: string
  px: number
  row: RowKind
  /** On the row (not folded into "..."). */
  onRow: string[]
}

/** What the spec asserts or aims at, width by width. A ladder's claim is checked at its narrowest rung. */
export const WIDTH_CLAIMS: WidthClaim[] = [
  { test: 'a reload / deep link / chat reference aims at Files', px: AIM_PX, row: 'task', onRow: ['files'] },
  { test: 'a task deleted while its session is open (narrow)', px: AIM_PX, row: 'lead', onRow: ['files'] },
  { test: 'a task deleted while its session is open (wide)', px: WIDE_PX, row: 'lead', onRow: ['fork', 'files', 'board'] },
  { test: 'the narrow ladder: Watch and Locate stay on the row', px: Math.min(...LADDER_PX), row: 'task', onRow: ['watch', 'locate'] },
  { test: 'a session known to have no task: Files and Terminal on the row', px: TASKLESS_PX, row: 'none', onRow: ['files', 'terminal'] },
  { test: 'a prefix chat reference folds into its column: Files and Terminal on the row', px: PREFIX_FOLD_PX, row: 'none', onRow: ['files', 'terminal'] },
]
