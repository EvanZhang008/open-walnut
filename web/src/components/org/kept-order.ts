/**
 * The second wall of a Threads list that never jumps (experiment threads_feed_stable): within one
 * visit, a card that stays in its section and has no new content keeps the place this page drew it
 * at, whatever the list's order (newest change first, thread-view.ts orderedForHim) gives later.
 * A card entering a section, and one whose content changed (`keyOf`: its id with the time of its
 * last change), is placed by the list's order: after the last kept card the order puts before it,
 * first when none is (a card entering is then held at that place by the feed's rules,
 * useFeedHold.ts R1 to R5). A reload draws the list's order: the memory is this mounted list's only.
 */
import { useLayoutEffect, useMemo, useRef } from 'react';

/**
 * `list` (in its own order) with the cards of `drawn` (the keys this visit drew the section in, in
 * that order) kept in that order, each card new to it after the nearest kept card before it in
 * `list` (first when none is). `list` itself when that is its order already. `keyOf`: what a card is
 * kept by (its id; a caller adds what makes it enter again). Pure.
 */
export function keptOrder<T extends { id: string }>(list: readonly T[], drawn: readonly string[] | undefined, keyOf: (t: T) => string = (t) => t.id): readonly T[] {
  if (!drawn?.length) return list;
  const pos = new Map(drawn.map((key, i) => [key, i] as const));
  const keys = new Map(list.map((t) => [t.id, keyOf(t)] as const));
  const placeOf = (t: T) => pos.get(keys.get(t.id)!);
  const kept = list.filter((t) => placeOf(t) !== undefined).sort((a, b) => placeOf(a)! - placeOf(b)!);
  const after = new Map<string | null, T[]>();
  let last: string | null = null;
  for (const t of list) {
    if (placeOf(t) !== undefined) { last = t.id; continue; }
    const at = after.get(last);
    if (at) at.push(t); else after.set(last, [t]);
  }
  const out = [...(after.get(null) ?? [])];
  for (const k of kept) out.push(k, ...(after.get(k.id) ?? []));
  return out.every((t, i) => t === list[i]) ? list : out;
}

/**
 * Each section of `lists` in the order this visit drew it (keptOrder), with `on`; `lists` as they
 * are with it off. The order drawn is read at each commit, so a card that left a section and comes
 * back enters it again.
 */
export function useKeptOrder<L extends Readonly<Record<string, readonly T[]>>, T extends { id: string }>(on: boolean, lists: L, keyOf?: (t: T) => string): L {
  const drawn = useRef<Map<string, readonly string[]>>(new Map());
  const kept = useMemo(() => {
    if (!on) return lists;
    let same = true;
    const out: Record<string, readonly T[]> = {};
    for (const [key, list] of Object.entries(lists)) {
      out[key] = keptOrder(list, drawn.current.get(key), keyOf);
      if (out[key] !== list) same = false;
    }
    return same ? lists : (out as L);
  }, [on, lists, keyOf]);
  useLayoutEffect(() => {
    drawn.current = on ? new Map(Object.entries(kept).map(([key, list]) => [key, list.map((t) => (keyOf ? keyOf(t) : t.id))] as const)) : new Map();
  }, [on, kept, keyOf]);
  return kept;
}
