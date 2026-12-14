/**
 * Where the node took a card he was reading, for a Threads list's close motion (leave-motion-stay.ts):
 * merged into another thread, closed, or moved to another group, read from the node's rows and the
 * groups as the list draws them now. A thread gone from the list, or drawn in the group it left,
 * has nothing to say: it plays the plain leave.
 */
import { useMemo } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { groupLabel, type ThreadGroup } from '@open-walnut/thread-groups';
import { snoozedNow } from '@open-walnut/thread-view';
import type { OrgThread } from '@/api/org-threads';
import { CLOSED_WORD, MERGED_WORD, MOVED_WORD, SNOOZED_WORD } from './stay-words';
import { backAt } from './OrgThreadSnooze';
import type { Went, WentOf } from './leave-motion-stay';

/**
 * Where `t` went from group `from`, by `now` (the group each thread is drawn in now); `show` takes him to
 * a thread there. What happened, never only where it is drawn: put aside by a Snooze, "Snoozed until
 * <time>" (the old list's stay report, 2026-12-10: a Snooze read "Moved to Waiting"). A card his own
 * stay lets go says nothing here at all: its move leaves no line (main b46159a8a1, thread-moves.ts
 * releasedBetween), so no word of his press is ever told after it. `at`: the clock (ms). `label`: a
 * group's name, the old list's groups by default; the new screen's old cards name the request groups
 * (request-view-old-cards.tsx), so both screens tell a move through this one path. Pure.
 */
export function wentOf<G extends string = ThreadGroup>(t: OrgThread | undefined, from: string | null, now: ReadonlyMap<string, G>, show: (id: string, group: G | null) => void, at: number = Date.now(), label: (g: G) => string = (g) => groupLabel(g as ThreadGroup)): Went | null {
  if (!t) return null;
  if (t.mergedInto) { const into = t.mergedInto; return { word: MERGED_WORD, name: into.title, show: () => show(into.id, now.get(into.id) ?? null) }; }
  if (t.closed) return { word: CLOSED_WORD };
  const to = now.get(t.id);
  if (!to || !from || to === from) return null;
  // Put aside as the groups read it (a snooze news ended is none: thread-view.ts snoozedNow), and only once it moved.
  if (t.snoozed && snoozedNow(t, at)) return { word: `${SNOOZED_WORD} until ${backAt(t.snoozed.until, at)}` };
  return { word: MOVED_WORD, name: label(to), show: () => show(t.id, to) };
}

/**
 * What a move note's line (OrgThreadsByState MoveNote) says of `went`: what happened only when the line's own
 * "Moved to <group>" would not say it (a Snooze, a merge). A close is told as where it went, "Moved to Done"
 * (main's rule, tests/e2e/browser/thread-node-closes-finished.spec.ts: three closes leave three "Moved to Done"
 * lines; the stay's copy of a closed card still says "Closed": leave-motion-stay.ts). Pure.
 */
export function moveLineSaid(went: Pick<Went, 'word' | 'name'> | null): { word: string; name?: string } | null {
  if (!went || went.word === CLOSED_WORD || went.word === MOVED_WORD) return null;
  return { word: went.word, ...(went.name !== undefined ? { name: went.name } : {}) };
}

/** The group each thread is drawn in, in `groups`: the last that names it. Pure. */
export function drawnGroupOf<G extends string>(groups: Readonly<Record<G, readonly OrgThread[]>> | null): Map<string, G> {
  const m = new Map<string, G>();
  if (groups) for (const g of Object.keys(groups) as G[]) for (const t of groups[g]) m.set(t.id, g);
  return m;
}

/**
 * The list's resolver (null: none, the stays are off). One identity while the stays are on; it reads
 * the latest committed rows (useLeanCallback), declared before the list's leave motion so a card that
 * goes is read against the rows of the commit that took it. `untilOf`: the end of the stay a card he
 * pressed stands in, which its copy keeps (2026-12-10 UI review 1: a copy started the clock again).
 * A thread drawn in more than one group is told as in the last one `groups` names (drawnGroupOf). `label`: wentOf's.
 */
export function useWentOf<G extends string = ThreadGroup>(groups: Readonly<Record<G, readonly OrgThread[]>> | null, all: readonly OrgThread[] | null, show: (id: string, group: G | null) => void, untilOf?: (id: string) => number | undefined, label?: (g: G) => string): WentOf | null {
  const at = useMemo(() => drawnGroupOf(groups), [groups]);
  const resolve = useLeanCallback<WentOf>((id, from) => {
    const t = all?.find((x) => x.id === id);
    const went = wentOf(t, from, at, show, Date.now(), label);
    const until = untilOf?.(id);
    // The copy's one line says the thread's live title (leave-motion-stay.ts holdInStay, D2).
    return went ? { ...went, title: t!.title, ...(until !== undefined ? { until } : {}) } : went;
  }, []);
  return groups !== null ? resolve : null;
}
