/**
 * The choice of places over one node's Threads (experiment threads_by_place; the model: thread-places.ts), as the list
 * reads it: what it shows, the levels to choose from with their counts, and what each press makes of the choice. The
 * choice is kept per node (usePageViewOf). Its counts are of the one number of cards that still need him (thread-needs-him.ts).
 *
 * A card never leaves the list by itself: a write's answer brings its row back without `where`, so the last known one
 * stands; and under "To decide" or "To read" a card that was shown stays shown until he chooses again, whatever he
 * presses on it.
 */
import { useEffect, useMemo, useState } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { useExperimental } from '@/hooks/useExperimental';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { usePageViewOf } from '@/utils/view-memory';
import type { ThreadGroup } from '@open-walnut/thread-groups';
import type { ServedStatus5 } from './conversation-status';
import type { ThreadOriginPick } from './ThreadOriginFilter';
import { NO_CHOICE, choiceShowing, hiddenHere, isPlaceChoice, kidsOf, placeOf, placeShows, placeSteps, placeTree, type Place, type PlaceChoice, type PlaceStep, type PlaceViewer, type PlacedThread } from './thread-places';

export interface ThreadPlaces extends Omit<ThreadOriginPick, 'choices' | 'setPick'> {
  viewer: PlaceViewer;
  choice: PlaceChoice;
  tree: Place[];
  /** How many need him in all he has not hidden; of the place he looks at, the ones he decides and the ones he reads. */
  total: number;
  decide: number;
  read: number;
  /** How many his ticks leave out of what he looks at. */
  hiddenHere: number;
  /** Choose, and hear which cards that brings into view (the list draws them at once: useFeedHold.ts land). */
  choose: (next: PlaceChoice) => string[];
}

/** Whether he decides on the thread, by the status the server serves (thread-status5.ts), by its state from an older one. */
const decides = (t: OrgThread): boolean => { const said = (t as ServedStatus5).status5?.thread; return said === undefined ? t.state === 'needs' : said === 'decide'; };
const keyOf = (t: OrgThread): string => `${t.owner?.task_id ?? ''}/${t.id}`;

/** The page is not on his screen now. */
function useAway(on: boolean): boolean {
  const [away, setAway] = useState(false);
  useEffect(() => {
    if (!on) return undefined;
    const read = () => setAway(document.visibilityState === 'hidden');
    read();
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, [on]);
  return away;
}

export function placeViewer(owner: { org_role?: string } | undefined): PlaceViewer {
  return owner?.org_role === 'main' ? 'main' : owner?.org_role === 'lead' ? 'lead' : 'task';
}

/**
 * null while the switch is off, or there is nothing to choose: every thread is of one place and nothing is chosen.
 * Whether there is, is settled when he comes to the node: a second place that comes up while he reads brings no column
 * that pushes his cards aside. It stands there once he looked away.
 */
export function useThreadPlaces(node: string, name: string, viewer: PlaceViewer, threads: readonly OrgThread[] | null, needs: ReadonlySet<string>): ThreadPlaces | null {
  const on = useExperimental('threads_by_place');
  const [kept, setChoice] = usePageViewOf('org', 'threads.places', node, NO_CHOICE, isPlaceChoice);
  const choice = useMemo<PlaceChoice>(() => (viewer === 'main' && kept.kind !== 'all' ? { ...kept, kind: 'all' } : kept), [viewer, kept]);
  // This visit's memory of the node: where each thread sat last, and the order its places stand in.
  const memory = useMemo(() => ({ node, where: new Map<string, OrgThread['where']>(), rank: new Map<string, number>(), seen: new Map<string, PlaceStep>(), offered: null as boolean | null }), [node]);
  const away = useAway(on);
  const placed = useMemo(() => {
    const by = new Map<string, PlacedThread & { decides: boolean }>();
    if (!on) return by;
    for (const t of threads ?? []) {
      const key = keyOf(t);
      if (t.where) memory.where.set(key, t.where);
      const steps = placeSteps({ ...t, where: t.where ?? memory.where.get(key) }, viewer, name);
      by.set(key, { id: t.id, at: placeOf(steps), steps, needs: needs.has(t.id), closed: !!t.closed, decides: decides(t) });
    }
    return by;
  }, [on, threads, needs, viewer, name, memory]);
  const rows = useMemo(() => [...placed.values()], [placed]);
  const tree = useMemo(() => placeTree(rows, choice.hidden, memory.rank, memory.seen), [rows, choice.hidden, memory]);
  // Shown since he chose: such a card stays (above).
  const stayed = useMemo(() => ({ choice, of: node, ids: new Set<string>() }), [choice, node]);
  const showsUnder = useLeanCallback((t: OrgThread, c: PlaceChoice): boolean => {
    const p = placed.get(keyOf(t));
    if (!p) return true;
    if (!placeShows(p.at, c)) return false;
    return c.kind === 'all' || (p.needs && p.decides === (c.kind === 'decide'));
  }, [placed]);
  const shows = useLeanCallback((t: OrgThread): boolean => {
    if (choice.kind === 'all') return showsUnder(t, choice);
    const key = keyOf(t);
    if (showsUnder(t, choice)) { stayed.ids.add(key); return true; }
    return stayed.ids.has(key) && showsUnder(t, { ...choice, kind: 'all' });
  }, [showsUnder, choice, stayed]);
  const choose = useLeanCallback((next: PlaceChoice): string[] => {
    const brings = (threads ?? []).filter((t) => !shows(t) && showsUnder(t, next)).map((t) => t.id);
    setChoice(next);
    return brings;
  }, [threads, shows, showsUnder, setChoice]);
  const showOne = useLeanCallback((t: OrgThread): void => { const p = placed.get(keyOf(t)); if (p) setChoice(choiceShowing(choice, p.at)); }, [placed, choice, setChoice]);
  return useMemo(() => {
    const chosen = choice.only !== null || choice.hidden.length > 0 || choice.kind !== 'all';
    if (!on || !threads) return null;
    const fits = chosen || tree.length > 1 || (tree.length === 1 && kidsOf(tree[0]!).length > 1);
    // A list kept from before the server said where its threads sit settles nothing.
    const told = memory.where.size > 0 || !threads.some((t) => t.owner);
    if (told && memory.offered === null) memory.offered = fits;
    if (fits && (chosen || away)) memory.offered = true;
    if (!memory.offered) return null;
    const only = <T extends OrgThread>(xs: T[]): T[] => (chosen ? xs.filter(shows) : xs);
    const open = rows.filter((p) => p.needs && !p.closed && placeShows(p.at, { only: null, hidden: choice.hidden }));
    const here = rows.filter((p) => p.needs && !p.closed && placeShows(p.at, choice));
    const many = (xs: readonly PlacedThread[]) => new Set(xs.map((p) => p.id)).size;
    return {
      viewer, choice, tree, choose, shows, showOne, only,
      onlyGroups: <T extends OrgThread>(groups: Record<ThreadGroup, T[]>) => (chosen ? Object.fromEntries(Object.entries(groups).map(([g, xs]) => [g, only(xs)])) as Record<ThreadGroup, T[]> : groups),
      total: many(open), decide: many(here.filter((p) => p.decides)), read: many(here.filter((p) => !p.decides)),
      hiddenHere: hiddenHere(rows, choice),
      pick: chosen ? JSON.stringify([choice.only, choice.kind, choice.hidden]) : 'all',
    };
  }, [on, threads, viewer, choice, tree, rows, memory, away, choose, shows, showOne]);
}
