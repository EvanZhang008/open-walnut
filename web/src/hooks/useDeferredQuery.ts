/**
 * A search query as a list draws it: deferred while the person types, so a keystroke paints
 * the field at once and the rows follow interruptibly, but an emptied query is empty at once.
 *
 * Why the clear is never deferred: leaving a search swaps the whole result list for the list it
 * filtered, a different tree of rows. While the deferred value still held the old query the
 * results stayed on screen and clickable after the field was empty, and whatever opened from one
 * of those rows died with it when the deferred render landed. 2026-12-08: a locate cleared the
 * Home task panel's search, the Leader pill of a row in the stale results opened its flyout, and
 * the flyout closed itself about 700 ms later on a loaded runner (subtask-pill.spec.ts). The
 * clear renders the full list in the same commit as the cleared field instead.
 *
 * Every deferred search query in web/src goes through here (tests/web/deferred-query-guard.test.ts).
 */
import { useDeferredValue } from 'react';

/** The query to draw: the deferred one while the live one has text, else the live one. */
export function shownQuery(live: string, deferred: string): string {
  return live.trim() ? deferred : live;
}

export function useDeferredQuery(query: string): string {
  return shownQuery(query, useDeferredValue(query));
}
