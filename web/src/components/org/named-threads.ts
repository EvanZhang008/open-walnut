/**
 * A card closed past its week is in no list of its node and still his to open (src/core/org/threads-named.ts):
 * a surface that draws one card names it by its id, and a card the node's list does not hold is read by that
 * id (useOrgThreads.ts lookFor). Its row is kept with the node's rows, so a write on it goes, and is drawn, the
 * way every other card's does; only who names it sees it. The list, its groups and its counts stay as they were
 * until he reopens it: then it is an open card of the list, in the same frame.
 */
import type { OrgThread } from '@/api/org-threads';
import { sameRows } from './thread-row-merge';

export interface NamedThreads {
  /** The ids surfaces on the page name now, by how many. */
  want: Map<string, number>;
  /** The reads by id on their way; the ids the server answered for while named, asked no more; and those whose last read failed, asked again after the list's next read. */
  out: Set<string>; looked: Set<string>; failed: Set<string>;
  /** The ids read that way: kept with the node's rows, in no list. */
  past: Set<string>;
}
export const noNamed = (): NamedThreads => ({ want: new Map(), out: new Set(), looked: new Set(), failed: new Set(), past: new Set() });

/** One more surface names `id`; returns what ends that. */
export function wantNamed(n: NamedThreads, id: string): () => void {
  n.want.set(id, (n.want.get(id) ?? 0) + 1);
  return () => {
    const left = (n.want.get(id) ?? 1) - 1;
    if (left > 0) n.want.set(id, left); else { n.want.delete(id); n.looked.delete(id); n.failed.delete(id); }
  };
}

/** A read of the list with the rows read by id that it does not hold, as `had` has them: no longer one the list holds again (reopened, written on), nor one nobody names now. */
export function keepPast(n: NamedThreads, fresh: OrgThread[], had: readonly OrgThread[] | null): OrgThread[] {
  for (const id of n.past) if (!n.want.has(id) || fresh.some((t) => t.id === id)) { n.past.delete(id); n.looked.delete(id); }
  const rows = n.past.size ? (had ?? []).filter((t) => n.past.has(t.id)) : [];
  return rows.length ? [...fresh, ...rows] : fresh;
}

/** How the looking for `id` stands: '' not asked for (the list has it, or no read was due yet). */
export const lookState = (n: NamedThreads, id: string): '' | 'out' | 'looked' | 'failed' => (n.looked.has(id) ? 'looked' : n.out.has(id) ? 'out' : n.failed.has(id) ? 'failed' : '');

/** The node's rows as its lists have them: without the ones out of sight. `was` itself when nothing of it changed. */
export function listedOf(n: NamedThreads, all: OrgThread[] | null, was: OrgThread[] | null): OrgThread[] | null {
  if (!all || !n.past.size) return all;
  const rows = all.filter((t) => !(t.closed && n.past.has(t.id)));
  return was && was.length === rows.length && sameRows(was, rows) ? was : rows;
}
