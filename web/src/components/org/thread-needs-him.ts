/**
 * The ONE number of a node's Threads that still need him, for every place of the Threads page that
 * shows it (2026-12-23, a first-use walk: the tab read "Threads 20", the filter "All 21" and the bar
 * "15 to acknowledge" on one screen; after ten cards were read, 10, 20 and 5).
 *
 * The number is made in one place: the sweep's count (src/core/org/thread-sweep.ts sweepCount, its
 * `needs`: each card whose head says "Needs you", once). A
 * card greyed after his press is not among them (thread-sweep-page-model.ts pageSweep). Its readers:
 *
 *   the bar          the number, in words: "16 need you" (ThreadSweepBar.tsx)
 *   the filter chips each chip counts the cards of the number that came from it; All is the number
 *   the group head   Needs you counts its cards of the number
 *   the Threads tab  the number, and so the node header's "N threads" beside it
 *
 * The list in the node's own rail says its number for the tab while it is drawn (`useNeedsHim`: it
 * knows the cards his presses hold; a list of the same node drawn on another page, a task's pane beside
 * its chat, holds other presses and says nothing); where none is drawn the tab reads the same count from the node's
 * rows (`needsHimOfRows`). With the sweep off (experiment threads_sweep) nothing here answers, and
 * each place reads what it read before.
 */
import { useMemo, useSyncExternalStore } from 'react';
import { drawnGroups, groupThreads, type ThreadGroup } from '@open-walnut/thread-groups';
import { sharedAnswers } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { useCommittedEffect } from '@/hooks/useCommittedEffect';
import { useExperimental } from '@/hooks/useExperimental';
import { useSameByKey } from '@/hooks/useSameSet';
import { useMinuteValue } from '@/utils/minute-clock';
import { SWEEP_ID } from '../../../../src/core/org/thread-sweep';
import type { AckStays } from './ack-stay';
import { serverShows } from './thread-group-folds';
import type { ThreadListPlace } from './thread-list-place';
import { heldBy, pageSweep, type SweepDrawn } from './thread-sweep-page-model';
import { threadLists } from './useThreadLists';

/** The cards of `d` that still need him, in drawn order (the sweep's count, its `needs`). Pure. */
export function needsHim(d: SweepDrawn, now: number): string[] {
  // The moment the switch came on only splits the unseen into recent and older: both still need him.
  return pageSweep(d, undefined, now).count.needs;
}

const NO_WRITING: ReadonlySet<string> = new Set();
const NOT_HELD = () => null;

/**
 * The same number from a node's rows alone, for a place with no list drawn (the Threads tab while
 * Tasks or the Brief is shown): the rows in the groups the list would draw them in, none held by a
 * press. Pure but for what the lists read (Pending triage's merged records).
 */
export function needsHimOfRows(rows: readonly OrgThread[], now: number): string[] {
  const { listedIds, triageIds } = threadLists(rows, now, NO_WRITING);
  const groups = drawnGroups(groupThreads(rows.filter((t) => !triageIds.has(t.id)), now));
  return needsHim({ groups, rows, held: NOT_HELD, shown: (t) => serverShows(t, listedIds.has(t.id)), shared: sharedAnswers(rows), triage: triageIds }, now);
}

/** The count of `rows` at a minute, null with no rows. */
const countAt = (rows: readonly OrgThread[] | null | undefined) => (now: number): number | null => (rows ? needsHimOfRows(rows, now).length : null);

/** How many of `cards` are among the ones that still need him. Pure. */
export const needsAmong = (cards: readonly { id: string }[], needs: ReadonlySet<string>): number => cards.reduce((n, t) => n + (needs.has(t.id) ? 1 : 0), 0);

// What the drawn lists say, by node, the one that said last at the end: the tab reads that one (only the list in the node's rail, the one under the tab, says any).
const said = new Map<string, readonly { ids: ReadonlySet<string> }[]>();
const readers = new Set<() => void>();
const subscribe = (fn: () => void) => { readers.add(fn); return () => { readers.delete(fn); }; };
function tell(node: string, all: readonly { ids: ReadonlySet<string> }[]): void {
  if (all.length) said.set(node, all); else said.delete(node);
  for (const fn of readers) fn();
}
/** Say `ids` for `node`; what it returns takes that back, and the tab reads the list that said before it, if one still does. */
function say(node: string, ids: ReadonlySet<string>): () => void {
  const mine = { ids };
  tell(node, [...(said.get(node) ?? []), mine]);
  return () => tell(node, (said.get(node) ?? []).filter((x) => x !== mine));
}

/** What a drawn list hands the count: what the sweep reads (useThreadSweep.ts ThreadSweepList), its groups before the filter. */
export interface NeedsHimList {
  node: string | undefined;
  /** Where the list is drawn: only the one in the rail is under the tab, and says the tab's number. */
  place: ThreadListPlace;
  rows: readonly OrgThread[] | null;
  /** Every group as drawn, whatever the filter's pick shows; null where the list is not drawn in groups. */
  groups: Record<ThreadGroup, readonly OrgThread[]> | null;
  stays: AckStays['stays'];
  listed: ReadonlySet<string>;
  triage: ReadonlySet<string>;
  shared: ReadonlySet<string>;
  now: number;
}

/**
 * The cards of this list that still need him, or null with the sweep off or no grouped list (each
 * place then reads what it read before). Said for the node's tab while the list is drawn.
 */
export function useNeedsHim(list: NeedsHimList): ReadonlySet<string> | null {
  const { node, place, rows, groups, stays, listed, triage, shared, now } = list;
  const on = useExperimental(SWEEP_ID) && !!node && !!rows && !!groups;
  const counted = useMemo(
    () => (on && rows && groups ? new Set(needsHim({ groups, rows, held: heldBy(stays), shown: (t) => serverShows(t, listed.has(t.id)), shared, triage }, now)) : null),
    [on, rows, groups, stays, listed, triage, shared, now],
  );
  // One set while it holds the same cards: what it is counted from is often new with nothing changed in it, and a set said anew
  // draws the node that reads the tab's number (2026-12-30: about two draws of the node after each send, the number unmoved).
  const ids = useSameByKey(counted, counted ? `=${[...counted].join(' ')}` : '');
  // A draw React drops can change what is counted (a press held in a ref, the clock): said at the next draw that reaches the page.
  useCommittedEffect(() => {
    if (!node || !ids || place !== 'org-rail') return undefined;
    return say(node, ids);
  }, [node, place, ids]);
  return ids;
}

/**
 * The number for the node's Threads tab: what its drawn list says, else the count of its rows; null
 * with the sweep off or the rows not read (the tab then reads the node's own count, as before).
 */
export function useNeedsHimCount(node: string | undefined, rows: readonly OrgThread[] | null | undefined): number | null {
  const on = useExperimental(SWEEP_ID);
  // A number, never the set: the same count said again (the list's minute) draws the node again for nothing.
  const drawn = useSyncExternalStore(subscribe, () => (node ? said.get(node)?.at(-1)?.ids.size : undefined));
  // The minute counts too: a card he put off needs him again when its time comes, with nothing else drawn.
  const counted = on && drawn === undefined ? rows : null;
  const own = useMinuteValue(useMemo(() => countAt(counted), [counted]), !!counted);
  if (!on) return null;
  return drawn ?? own;
}
