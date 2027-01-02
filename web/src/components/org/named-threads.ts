/**
 * A card closed past its week is in no list of its node and still his to open (src/core/org/threads-named.ts):
 * a surface that draws one card names it by its id, and a card the node's list does not hold is read by that
 * id (useOrgThreads.ts lookFor). Its row is kept with the node's rows, so a write on it goes, and is drawn, the
 * way every other card's does; only who names it sees it. The list, its groups and its counts stay as they were
 * until he reopens it: then it is an open card of the list, in the same frame.
 *
 * The id of a card merged into another names that other card from then on: the one rule for every surface that has
 * an old id (a link, a card in a chat, a topic's thread). Where it went is kept here (`went`), the card it went into
 * is the one looked for, and the list's own row of it is drawn when the list holds it, never a second copy.
 */
import type { OrgThread } from '@/api/org-threads';
import { sameRows } from './thread-row-merge';

export interface NamedThreads {
  /** The ids surfaces on the page name now, by how many. */
  want: Map<string, number>;
  /** The reads by id on their way; the ids the server answered for while named, by when that read left (performance.now()), asked no more; and those whose last read failed, asked again after the list's next read. */
  out: Set<string>; looked: Map<string, number>; failed: Set<string>;
  /** The cards read that way, by their own ids: kept with the node's rows, in no list. */
  past: Set<string>;
  /** An id whose card was merged into another: that other's id, as the server answered. */
  went: Map<string, string>;
  /** When a change of a card named here was last told of (performance.now()). */
  changed: Map<string, number>;
}
export const noNamed = (): NamedThreads => ({ want: new Map(), out: new Set(), looked: new Map(), failed: new Set(), past: new Set(), went: new Map(), changed: new Map() });

/** `id`, then each card it went into, the last the one it names now. */
function wayOf(n: NamedThreads, id: string): string[] {
  const way = [id];
  for (let to = n.went.get(id); to && !way.includes(to); to = n.went.get(to)) way.push(to);
  return way;
}
/** The card `id` names now: itself, or the one it was merged into. */
export const cardNow = (n: NamedThreads, id: string): string => wayOf(n, id).at(-1)!;
/** Every id named on the page now, with those of the cards they went into. */
export const namedIds = (n: NamedThreads): Set<string> => new Set([...n.want.keys()].flatMap((id) => wayOf(n, id)));

/** Where a read of `id` on node `taskId` says its card went: answered with the other card, or with the record a merge left here. */
export function wentInto(taskId: string, id: string, t: OrgThread): string | undefined {
  if (t.id !== id) return t.id;
  const into = t.closed ? t.mergedInto : undefined;
  return into && (!into.task || into.task === taskId) ? into.id : undefined;
}

/** A change was told of: of the card `id`, or of several (none). A card in no list is read again for it (changedSince). */
export function noteChanged(n: NamedThreads, id: string | undefined, at = performance.now()): void {
  const named = n.want.size ? namedIds(n) : null;
  if (named) for (const x of id ? [id] : named) if (named.has(x)) n.changed.set(x, at);
}
/** What was read by `id` is from before a change told of since. */
export const changedSince = (n: NamedThreads, id: string): boolean => (n.past.has(id) || n.went.has(id)) && (n.changed.get(id) ?? 0) > (n.looked.get(id) ?? Infinity);

/** One more surface names `id`; returns what ends that. */
export function wantNamed(n: NamedThreads, id: string): () => void {
  n.want.set(id, (n.want.get(id) ?? 0) + 1);
  return () => {
    const left = (n.want.get(id) ?? 1) - 1;
    if (left > 0) { n.want.set(id, left); return; }
    n.want.delete(id);
    const still = namedIds(n);
    for (const of of [n.looked, n.failed, n.went, n.changed]) for (const x of [...of.keys()]) if (!still.has(x)) of.delete(x);
  };
}

/** A read of the list with the rows read by id that it does not hold, as `had` has them: no longer one the list holds again (reopened, written on), nor one nobody names now. */
export function keepPast(n: NamedThreads, fresh: OrgThread[], had: readonly OrgThread[] | null): OrgThread[] {
  const named = namedIds(n);
  for (const id of [...n.past, ...n.went.keys()]) if (!named.has(id) || fresh.some((t) => t.id === id)) { n.past.delete(id); n.went.delete(id); n.looked.delete(id); }
  const rows = n.past.size ? (had ?? []).filter((t) => n.past.has(t.id)) : [];
  return rows.length ? [...fresh, ...rows] : fresh;
}

/** How the looking for the card `id` names stands: '' not asked for (the list has it, or no read was due yet). */
export function lookState(n: NamedThreads, id: string): '' | 'out' | 'looked' | 'failed' {
  const at = cardNow(n, id);
  return n.looked.has(at) ? 'looked' : n.out.has(at) ? 'out' : n.failed.has(at) ? 'failed' : at !== id ? 'looked' : '';
}

/** The node's rows as its lists have them: without the ones out of sight. `was` itself when nothing of it changed. */
export function listedOf(n: NamedThreads, all: OrgThread[] | null, was: OrgThread[] | null): OrgThread[] | null {
  if (!all || !n.past.size) return all;
  const rows = all.filter((t) => !(t.closed && n.past.has(t.id)));
  return was && was.length === rows.length && sameRows(was, rows) ? was : rows;
}
