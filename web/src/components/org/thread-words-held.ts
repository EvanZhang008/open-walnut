/**
 * A card whose title or Description he is writing (thread-words-edit.tsx) stays where it is, as it is:
 * its row is kept as it was when the field opened, in its group and at its place, whatever comes for it
 * meanwhile. Its own news is drawn when the field closes. One store for the page: the field says which
 * thread, each list of cards reads it over its groups.
 */
import { useLayoutEffect, useSyncExternalStore } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { ThreadGroup } from '@open-walnut/thread-groups';
import type { DrawnPlaces } from './stay-places';

type Rows = ReadonlyMap<string, OrgThread>;
let rows: Rows = new Map();
const subs = new Set<() => void>();
const subscribe = (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; };
const set = (next: Rows) => { rows = next; for (const fn of [...subs]) fn(); };

/** The field's own: `t` is held from when it opens until it closes. */
export function useWordsHeld(t: OrgThread): void {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the row as it was when the field opened
  useLayoutEffect(() => { set(new Map(rows).set(t.id, t)); return () => { const next = new Map(rows); next.delete(t.id); set(next); }; }, [t.id]);
}

/** The rows held now. */
export const useHeldRows = (): Rows => useSyncExternalStore(subscribe, () => rows);

/** `groups` with each held row this list drew (`was`) back in its group, at its place. `groups` itself with none. Pure. */
export function holdWritten(groups: Record<ThreadGroup, OrgThread[]>, was: DrawnPlaces | null, held: Rows): Record<ThreadGroup, OrgThread[]> {
  let out = groups;
  for (const [id, row] of held) {
    const at = was?.get(id);
    if (!at) continue;
    out = Object.fromEntries(Object.entries(out).map(([g, list]) => [g, list.filter((t) => t.id !== id)])) as Record<ThreadGroup, OrgThread[]>;
    out[at.group].splice(at.at, 0, row);
  }
  return out;
}
