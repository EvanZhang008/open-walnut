/**
 * Find a setting narrows the open pane too: while its words find the pane by rows it indexes
 * (`rows` in core-settings-registry.tsx; rowsShown in settings-filter.ts), the pane draws only those,
 * with a line saying how many it left out and a way to clear the search (2026-12-21 QA: "thread"
 * opened Experimental at the Threads row, with the 86 other switches still drawn around it). The
 * words are the nav's own (SettingsPage owns them); without them every row is drawn.
 */
import { createContext, useContext, useMemo } from 'react'
import { rowsShown, type FilterEntry } from './settings-filter'

interface RowFilterState {
  query: string
  /** The open pane's Find a setting entry: its rows and names. */
  entry: FilterEntry | null
  /** Empty the words; the row at the top of the pane stays where it is and gets the keys. */
  clear: () => void
}

const RowFilterContext = createContext<RowFilterState>({ query: '', entry: null, clear: () => {} })

export const SettingsRowFilterProvider = RowFilterContext.Provider

/** The ids the words leave drawn in the open pane, or null when every row is drawn. */
export function useSettingsRowFilter(): { shown: ReadonlySet<string> | null; clear: () => void } {
  const { query, entry, clear } = useContext(RowFilterContext)
  const shown = useMemo(() => rowsShown(entry, query), [entry, query])
  return { shown, clear }
}

/** Marks the note, so the page knows the open pane is drawn narrowed (rowKeptOnClear). */
const NOTE_ATTR = 'data-settings-row-filter-note'

/** Under the rows a search left: how many it hid, and the way back to all of them. */
export function SettingsRowFilterNote({ hidden, onClear }: { hidden: number; onClear: () => void }) {
  if (hidden <= 0) return null
  return (
    <p className="settings-group-footer settings-subcard-desc settings-row-filter-note" data-testid="settings-row-filter-note" {...{ [NOTE_ATTR]: '' }}>
      {hidden} more {hidden === 1 ? 'setting' : 'settings'} hidden by the search.{' '}
      <button type="button" className="btn btn-link btn-link-inline" data-testid="settings-row-filter-clear" onClick={onClear}>Clear search</button>
    </p>
  )
}

/**
 * Before the words are cleared: the row to keep where it is while every row comes back, as its
 * control's id (its label's `for`, else the row's own id) and its place in the pane, or null when the
 * pane is not narrowed. `below`: the height the pane's sticky bar covers at its top.
 */
export function rowKeptOnClear(scroller: HTMLElement, below: number): { id: string; top: number } | null {
  if (!scroller.querySelector(`[${NOTE_ATTR}]`)) return null
  const paneTop = scroller.getBoundingClientRect().top
  for (const row of scroller.querySelectorAll<HTMLElement>('.settings-row')) {
    const box = row.getBoundingClientRect()
    if (box.bottom <= paneTop + below) continue
    const id = row.querySelector('label[for]')?.getAttribute('for') ?? (row.id || null)
    return id ? { id, top: Math.round(box.top - paneTop) } : null
  }
  return null
}
