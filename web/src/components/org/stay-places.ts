/**
 * The old Threads list's groups while cards stand in a stay (useAckStay `every`): a card his press holds
 * keeps its place in its group, whatever its row says meanwhile, when the row would only re-sort it
 * there (QA 2026-12-10, the old list: news on a card greyed whole sorted it first in its group and it
 * jumped 17,797 px). It takes that place only when the stay ends. A row that reads another group is
 * no re-sort: the card goes there live, and the close motion leaves its greyed copy in the old place,
 * "Moved to <group>" (leave-motion-stay.ts), so the spot he pressed does not move either way (the lead,
 * 2026-12-10). His own act on the card ends its stay at once (ack-stay-draw.ts settleStays), and the
 * card is filed where the list holds it. Pure.
 */
import type { ThreadGroup } from '@open-walnut/thread-groups';

/** Where each card was drawn: its group and its index there. */
export type DrawnPlaces = ReadonlyMap<string, { group: ThreadGroup; at: number }>;

/** Each card's group and index in `groups`. Pure. */
export function placesIn<T extends { id: string }>(groups: Readonly<Record<ThreadGroup, readonly T[]>>): Map<string, { group: ThreadGroup; at: number }> {
  const out = new Map<string, { group: ThreadGroup; at: number }>();
  for (const g of Object.keys(groups) as ThreadGroup[]) groups[g].forEach((t, at) => out.set(t.id, { group: g, at }));
  return out;
}

/**
 * `groups` with every card `held` names kept at its place among the cards around it in `was` (the
 * groups as last drawn) when its row re-sorts it in the same group: right after the nearest card drawn
 * above it then that is still there, else right before the nearest one drawn below it, else where it is.
 * A card above it that left, or one that came, moves no held card. A card drawn in another group now
 * stays there. `groups` itself when none moved. Pure.
 */
export function holdStayPlaces<T extends { id: string }>(groups: Record<ThreadGroup, T[]>, was: DrawnPlaces | null, held: { has: (id: string) => boolean }): Record<ThreadGroup, T[]> {
  if (!was) return groups;
  let out: Record<ThreadGroup, T[]> | null = null;
  for (const g of Object.keys(groups) as ThreadGroup[]) {
    const list = groups[g];
    const keep = list.filter((t) => held.has(t.id) && was.get(t.id)?.group === g).sort((a, b) => was.get(a.id)!.at - was.get(b.id)!.at);
    if (!keep.length) continue;
    // The cards drawn in this group last time, in that order.
    const then = [...was].filter(([, w]) => w.group === g).sort((a, b) => a[1].at - b[1].at).map(([id]) => id);
    const kept = new Set(keep.map((t) => t.id));
    const next = list.filter((t) => !kept.has(t.id));
    // One read of each card's index per placed card, never a search inside a search (2026-12-10 review m6).
    for (const t of keep) {
      const k = then.indexOf(t.id);
      const index = new Map(next.map((x, i) => [x.id, i]));
      const above = then.slice(0, k).reverse().find((id) => index.has(id));
      const below = above === undefined ? then.slice(k + 1).find((id) => index.has(id)) : undefined;
      const at = above !== undefined ? index.get(above)! + 1 : below !== undefined ? index.get(below)! : Math.min(list.indexOf(t), next.length);
      next.splice(at, 0, t);
    }
    if (next.some((t, i) => t !== list[i])) (out ??= { ...groups })[g] = next;
  }
  return out ?? groups;
}
