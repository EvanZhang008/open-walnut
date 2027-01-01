/**
 * Which one column of Home's strip a phone shows.
 *
 * A phone draws one column; the rest are parked. The rule used to be by place ("the first draft,
 * else the last column"), but an open puts its column at the strip's LEFT (sessionColumns.ts), so
 * with two or more columns the session a tap had just opened was a parked one: the address named
 * the worker while the screen stayed on the lead's chat (2026-12-02, a worker chip of the
 * "N subtasks are working" line at 390 px with a panel count of 2).
 *
 * The rule is by time: the phone shows the column opened last. Every column carries a stamp; a
 * column that arrives on the strip gets the highest, and so does one opened again (stampOpened).
 * Closing the shown column shows the one opened before it. The stamps are read off the strip
 * itself, whichever writer changed it, so a new way to open a column needs no line of its own.
 */
import { useState } from 'react';
import { useCommittedRef } from '@/hooks/useCommittedRef';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { isDraftColumnId } from '@/utils/column-ids';
import type { SessionSlot } from './sessionColumns';

export interface OpenStamps {
  /** The strip these stamps were last read against. */
  readonly cols: readonly SessionSlot[];
  /** Column id to its stamp: a higher one was opened later. */
  readonly at: ReadonlyMap<string, number>;
  readonly top: number;
}

export const NO_STAMPS: OpenStamps = { cols: [], at: new Map(), top: 0 };

/**
 * The stamps after the strip became `next`.
 *
 * - A column still there keeps its stamp (a lock or an unlock moves it, and it stays shown).
 * - An id that took another's place (replaceSessionColumn: a draft's launch, a pending column
 *   getting its session) keeps that one's stamp: the same column under a new id.
 * - A column new to the strip gets the highest stamp. Several at once (a saved layout, an
 *   address after a reload) are read by their place, which is all there is to read: an open
 *   puts its column at the left of the free ones, so the first free column was opened last;
 *   the pins come after them, and the first draft goes over every real column.
 */
export function stampStrip(s: OpenStamps, next: readonly SessionSlot[]): OpenStamps {
  if (s.cols === next) return s;
  const ids = new Set(next.map((c) => c.id));
  const at = new Map<string, number>();
  const fresh: SessionSlot[] = [];
  for (const c of next) {
    const own = s.at.get(c.id);
    const taken = c.from !== undefined && !ids.has(c.from) ? s.at.get(c.from) : undefined;
    if (own === undefined && taken === undefined) fresh.push(c);
    else at.set(c.id, Math.max(own ?? 0, taken ?? 0));
  }
  let top = s.top;
  const drafts = fresh.filter((c) => isDraftColumnId(c.id));
  const reals = fresh.filter((c) => !isDraftColumnId(c.id));
  // Lowest first; each list is turned round so that its first column ends highest.
  const rising = [...reals.filter((c) => c.locked).reverse(), ...reals.filter((c) => !c.locked).reverse(), ...drafts.reverse()];
  for (const c of rising) at.set(c.id, ++top);
  return { cols: next, at, top };
}

/** The stamps after `id` was opened: again, or for the first time just before its column arrives. */
export function stampOpened(s: OpenStamps, id: string): OpenStamps {
  const top = s.top + 1;
  return { cols: s.cols, at: new Map(s.at).set(id, top), top };
}

/** The index of the column a phone shows: the one opened last; -1 on an empty strip. */
export function phoneShownIndex(cols: readonly SessionSlot[], at: ReadonlyMap<string, number>): number {
  let shown = -1;
  let best = -Infinity;
  cols.forEach((c, i) => {
    const n = at.get(c.id) ?? 0;
    if (n >= best) { shown = i; best = n; }
  });
  return shown;
}

export interface PhoneShownColumn {
  /** The index, in `cols`, of the column a phone shows; -1 on an empty strip. */
  index: number;
  /** A session was opened (a click, a chip, a link, a reload's restore): it is the one to show,
   *  also when its column was on the strip already and does not move. */
  opened: (id: string) => void;
  /** Whether a phone shows this column now. */
  shows: (id: string) => boolean;
}

/**
 * The stamps of a strip a load brings back. Its places do not say which column was opened last when a click had
 * opened one that was on the strip already, so the one a phone showed as the page went (`shownBefore`) is the one it
 * shows again, from the first frame: the restore itself runs once the tasks are here (usePhoneRestore.ts), seconds later.
 */
export function stampsAtLoad(cols: readonly SessionSlot[], shownBefore: string | null): OpenStamps {
  const s = stampStrip(NO_STAMPS, cols);
  return shownBefore && cols.some((c) => c.id === shownBefore) ? stampOpened(s, shownBefore) : s;
}

/** The stamps of Home's strip, kept in step with it in the same render. */
export function usePhoneShownColumn(cols: readonly SessionSlot[], shownBefore: () => string | null): PhoneShownColumn {
  const [held, setHeld] = useState(() => stampsAtLoad(cols, shownBefore()));
  // The strip moved: stamp it while rendering (React draws again at once with the state set
  // here), so a column and its stamp reach the screen in one commit. A frame on the old column
  // would mount its panel and push its layer.
  const stamps = stampStrip(held, cols);
  if (stamps !== held) setHeld(stamps);
  const index = phoneShownIndex(cols, stamps.at);
  const shownId = useCommittedRef(cols[index]?.id ?? null);
  const opened = useLeanCallback((id: string) => setHeld((s) => stampOpened(s, id)), []);
  const shows = useLeanCallback((id: string) => shownId.current === id, []);
  return { index, opened, shows };
}
