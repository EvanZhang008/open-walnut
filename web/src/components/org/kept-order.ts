/**
 * The second wall of a Threads list that never jumps (experiment threads_feed_stable): which order a
 * list is drawn in. What he sees is his anchor (2026-12-23, the user: "the thread in my page, you
 * may not move its place ... if you want to add a new one, show a dot and let the user click it; if
 * it is not in my view, fine, you can show it"), so within one visit:
 *
 *  - a card drawn in this visit keeps the place it was drawn at, new content or not, wherever he
 *    is: at the very top too, after he typed, and when he comes back to the window (2026-12-23: a
 *    card above the view whose reply was rewritten went to the top of its section and what he read
 *    moved 4 px; at the very top a new card pushed away the card he was talking to, and the card he
 *    had just written in went over the card above it when its answer was written, 261 px);
 *  - a card entering a section is placed after the last kept card the order puts before it, first
 *    when none is, and is held there by the feed's rules (useFeedHold.ts R1 to R5): behind a dot
 *    when it would land among the cards he sees, drawn at once when its place is out of his view.
 * The list's true order (newest change first, core/org/thread-view.ts orderedForHim) is what a new
 * visit draws: the list mounted again (the view opened again, another task, a reload).
 */
import { useLayoutEffect, useMemo, useRef } from 'react';

/**
 * `list` (in its own order) with the cards of `drawn` (the ids this visit drew the section in, in
 * that order) kept in that order, each card new to it after the nearest kept card before it in
 * `list` (first when none is). `list` itself when that is its order already. Pure.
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
 * The order a section is drawn in now: its true order while `free` (he is at the very top and not
 * typing, or he just came back), else the order this visit drew it in (keptOrder). Pure.
 */
export function orderNow<T extends { id: string }>(list: readonly T[], drawn: readonly string[] | undefined, free: boolean): readonly T[] {
  return free ? list : keptOrder(list, drawn);
}

/**
 * Each section of `lists` in the order it is drawn in now (keptOrder), with `on`; `lists` as they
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
