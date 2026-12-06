/**
 * The second wall of a Threads list that never jumps (experiment threads_feed_stable): within one
 * visit, a card that stays in its section keeps the place this page drew it at, whatever order the
 * server's entry key (core/org/thread-entered.ts, thread-groups.ts inEntryOrder) gives later. The key
 * is built never to move for a card whose group stays; this holds the page still even if one does.
 * Only a card entering a section is placed by the key: after the last kept card the key puts before
 * it (then held at that place by the feed's rules, useFeedHold.ts R1 to R5). A reload draws the
 * server's order: the memory is this mounted list's only.
 */
import { useLayoutEffect, useMemo, useRef } from 'react';

/**
 * `list` (in the key's order) with the cards of `drawn` (the order this visit drew the section in)
 * kept in that order, each card new to it after the nearest kept card before it in `list` (first when
 * none is). `list` itself when that is its order already. Pure.
 */
export function keptOrder<T extends { id: string }>(list: readonly T[], drawn: readonly string[] | undefined): readonly T[] {
  if (!drawn?.length) return list;
  const pos = new Map(drawn.map((id, i) => [id, i] as const));
  const kept = list.filter((t) => pos.has(t.id)).sort((a, b) => pos.get(a.id)! - pos.get(b.id)!);
  const after = new Map<string | null, T[]>();
  let last: string | null = null;
  for (const t of list) {
    if (pos.has(t.id)) { last = t.id; continue; }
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
export function useKeptOrder<L extends Readonly<Record<string, readonly T[]>>, T extends { id: string }>(on: boolean, lists: L): L {
  const drawn = useRef<Map<string, readonly string[]>>(new Map());
  const kept = useMemo(() => {
    if (!on) return lists;
    let same = true;
    const out: Record<string, readonly T[]> = {};
    for (const [key, list] of Object.entries(lists)) {
      out[key] = keptOrder(list, drawn.current.get(key));
      if (out[key] !== list) same = false;
    }
    return same ? lists : (out as L);
  }, [on, lists]);
  useLayoutEffect(() => {
    drawn.current = on ? new Map(Object.entries(kept).map(([key, list]) => [key, list.map((t) => t.id)] as const)) : new Map();
  }, [on, kept]);
  return kept;
}
