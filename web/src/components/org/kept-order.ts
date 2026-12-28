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
 *    when none is, and is held there by the feed's rules (useFeedHold.ts R1 to R4): behind a dot
 *    when it would land among the cards he sees, drawn at once when its place is out of his view.
 *  - a card his Undo of a Clear all puts back (`back`) stands where it stood, after the card that was before it
 *    (2026-12-28: it came in by the true order, at place 5, where he had seen it at place 2);
 *  - a card he is in (`inside`) stays in the section it was drawn in as well: a decision a task takes back to work on, or a
 *    Working card it answers, would go to another group from under his eyes. It goes at the next read after he left it.
 *    One closed or put aside goes at once (a task's own such write is held by gone-stay.ts), so does one he sent on himself (sent-on.ts), and
 *    one a stay held there and lets go (his Clear all).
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
 * `lists` with each card he is in (`inside`) in the section this visit drew it in, as the last of it (keptOrder
 * gives it its drawn place); `lists` itself when each is there already. `inside` measures the page, so it is
 * asked only once a drawn card is in another section than before. Pure but for that.
 */
export function inDrawnSection<L extends Readonly<Record<string, readonly T[]>>, T extends { id: string }>(lists: L, drawn: ReadonlyMap<string, readonly string[]>, inside: (moved: readonly T[]) => ReadonlySet<string>): L {
  const from = new Map<string, string>();
  for (const [key, ids] of drawn) if (key in lists) for (const id of ids) from.set(id, key);
  const left = Object.entries(lists).flatMap(([key, list]) => list.filter((t) => from.has(t.id) && from.get(t.id) !== key));
  if (!left.length) return lists;
  const his = inside(left);
  const back = left.filter((t) => his.has(t.id));
  if (!back.length) return lists;
  return Object.fromEntries(Object.entries(lists).map(([key, list]) => [key, [...list.filter((t) => !back.includes(t)), ...back.filter((t) => from.get(t.id) === key)]])) as unknown as L;
}

/** The ids over each card as it left its section. */
export type LeftFrom = ReadonlyMap<string, readonly string[]>;

/** `drawn` with each of `ids` that comes `back` at the place it left (`left`): after the nearest card over it then that is drawn yet, first when none is. Pure. */
export function withBack(drawn: readonly string[], ids: readonly string[], left: LeftFrom, back: (id: string) => boolean): readonly string[] {
  let out: string[] | null = null;
  for (const id of ids) {
    const over = left.get(id);
    if (!over || drawn.includes(id) || !back(id)) continue;
    out ??= [...drawn];
    out.splice(Math.max(-1, ...over.map((x) => out!.indexOf(x))) + 1, 0, id);
  }
  return out ?? drawn;
}

const NONE_DRAWN: ReadonlyMap<string, readonly string[]> = new Map();

/**
 * Each section of `lists` in the order it is drawn in now (keptOrder), with `on`; `lists` as they
 * are with it off. `view`: which order he looks at; in another one (or the same one made again) nothing is kept from the last. The order drawn is read at each commit, so a card that left a section and comes
 * back enters it again. `inside`: of the cards that changed their section, those he is in now (useThreadsHold.ts).
 */
export function useKeptOrder<L extends Readonly<Record<string, readonly T[]>>, T extends { id: string }>(on: boolean, lists: L, inside: (moved: readonly T[]) => ReadonlySet<string>, view = '', back?: (id: string) => boolean): L {
  const left = useRef<{ view: string; of: ReadonlyMap<string, LeftFrom> }>({ view, of: new Map() });
  const last = useRef<{ view: string; drawn: ReadonlyMap<string, readonly string[]> }>({ view, drawn: NONE_DRAWN });
  const kept = useMemo(() => {
    if (!on) return lists;
    let same = true;
    const drawn = last.current.view === view ? last.current.drawn : NONE_DRAWN;
    const out: Record<string, readonly T[]> = {};
    for (const [key, list] of Object.entries(inDrawnSection(lists, drawn, inside))) {
      const were = drawn.get(key), from = back && left.current.view === view ? left.current.of.get(key) : undefined;
      out[key] = keptOrder(list, were && from ? withBack(were, list.map((t) => t.id), from, back!) : were);
      if (out[key] !== lists[key]) same = false;
    }
    return same ? lists : (out as L);
  }, [on, lists, inside, view, back]);
  useLayoutEffect(() => {
    // Where each card that leaves a section stood, for as long as he looks at this order.
    if (on && back) {
      const was = last.current.view === view ? last.current.drawn : NONE_DRAWN, of = new Map(left.current.view === view ? left.current.of : []);
      for (const [key, ids] of was) {
        const now = new Set((kept[key] ?? []).map((t) => t.id)), gone = ids.filter((id) => !now.has(id));
        if (gone.length) of.set(key, new Map([...(of.get(key) ?? []), ...gone.map((id) => [id, ids.slice(0, ids.indexOf(id))] as const)]));
      }
      left.current = { view, of };
    }
    last.current = { view, drawn: on ? new Map(Object.entries(kept).map(([key, list]) => [key, list.map((t) => t.id)] as const)) : NONE_DRAWN };
  }, [on, kept, view, back]);
  return kept;
}

/**
 * A card as it was when it came into the section it is drawn in: what his own act since then is read against (sent-on.ts).
 * `stayed`: a stay held it there (greyed: ack-stay.ts). When that stay lets it go, by his Clear all or its clock, it goes:
 * nothing holds it a second time.
 */
export interface Entered<T> { key: string; row: T; stayed: boolean }

/** `was` after a commit drew `lists`, the cards of `stays` held by a stay: a card still in its section keeps the row it came in with, one new to its section has the row it is drawn with. Pure. */
export function enteredIn<T extends { id: string }>(lists: Readonly<Record<string, readonly T[]>>, was: ReadonlyMap<string, Entered<T>>, stays: ReadonlySet<string>): Map<string, Entered<T>> {
  return new Map(Object.entries(lists).flatMap(([key, list]) => list.map((t) => {
    const e = was.get(t.id);
    const here = e?.key === key ? e : { key, row: t, stayed: false };
    return [t.id, here.stayed || !stays.has(t.id) ? here : { ...here, stayed: true }] as const;
  })));
}
