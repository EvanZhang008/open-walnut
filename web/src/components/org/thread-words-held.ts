/**
 * A card whose title or Description is being edited (thread-words-edit.tsx) stays where it is, as it is:
 * its row is kept as it was when the field opened, whatever comes for it meanwhile, and its own news is
 * drawn when the last field on it closes. One store for the page: each open field is one hold on its
 * card. A list takes the held rows once, before it splits them into its lists (heldRows), and keeps the
 * card's group where the grouping depends on more than the row itself (holdWritten).
 */
import { useLayoutEffect, useSyncExternalStore } from 'react';
import type { OrgThread } from '@/api/org-threads';
import type { ThreadGroup } from '@open-walnut/thread-groups';
import type { DrawnPlaces } from './stay-places';

/** The rows as each open field found them, one per field: two fields on one card are two holds. */
type Holds = readonly OrgThread[];
let holds: Holds = [];
const subs = new Set<() => void>();
const subscribe = (fn: () => void) => { subs.add(fn); return () => { subs.delete(fn); }; };
const set = (next: Holds) => { holds = next; for (const fn of [...subs]) fn(); };

/** Holds `t` as it is now; the answer ends this hold and no other. */
export function holdWords(t: OrgThread): () => void {
  const own = { ...t };
  set([...holds, own]);
  return () => set(holds.filter((h) => h !== own));
}

/** The field's own: `t` is held from when it opens until it closes. */
export function useWordsHeld(t: OrgThread): void {
  // eslint-disable-next-line react-hooks/exhaustive-deps -- the row as it was when the field opened
  useLayoutEffect(() => holdWords(t), [t.id]);
}

/** The rows held now. */
export const useHeldRows = (): Holds => useSyncExternalStore(subscribe, () => holds);
/** Whether words of thread `id` are being edited now. */
export const useWordsWritten = (id: string | undefined): boolean => useSyncExternalStore(subscribe, () => holds.some((h) => h.id === id));

/** One card: a thread moved to a task below is drawn twice under one id, here and as that task's. */
const sameCard = (a: OrgThread, b: OrgThread) => a.id === b.id && a.owner?.task_id === b.owner?.task_id;

/**
 * `rows` with each held one as it was, but for its title and Description, which are as saved. One this
 * list drew last (`drawn`) that is no longer in `rows` stays too: a card of a task below leaves the
 * list once it no longer needs the user. `rows` itself with none held. Pure.
 */
export function heldRows(rows: OrgThread[] | null, held: Holds, drawn: readonly OrgThread[] | null): OrgThread[] | null {
  if (!rows || !held.length) return rows;
  const out = rows.map((t) => {
    const was = held.find((h) => sameCard(h, t));
    return was ? { ...was, title: t.title, titled: t.titled, description: t.description } : t;
  });
  for (const h of held) if (!out.some((t) => sameCard(t, h)) && drawn?.some((t) => sameCard(t, h))) out.push(h);
  return out;
}

/** `groups` with each held card back in the group and at the place it was drawn (`was`). `groups` itself with none. Pure. */
export function holdWritten(groups: Record<ThreadGroup, OrgThread[]>, was: DrawnPlaces | null, held: Holds): Record<ThreadGroup, OrgThread[]> {
  let out = groups;
  for (const h of held) {
    const at = was?.get(h.id);
    const row = at && Object.values(out).flat().find((t) => sameCard(t, h));
    if (!row) continue;
    out = Object.fromEntries(Object.entries(out).map(([g, list]) => [g, list.filter((t) => t !== row)])) as Record<ThreadGroup, OrgThread[]>;
    out[at.group].splice(at.at, 0, row);
  }
  return out;
}
