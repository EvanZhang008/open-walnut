/**
 * The second wall of a Threads list that never jumps (experiment threads_feed_stable): which order a
 * list is drawn in. ONE rule for a new card and for a card with new content, driven by the rule
 * every view of these threads shares (shows-new-at-top.ts showsNewAtTop):
 *
 *  - a card drawn in this visit is placed again only when HE asks for the order (below), never
 *    because the lists changed under him: every card keeps the place this visit drew it at, new
 *    content or not, wherever he is (2026-12-23: a card above the view whose reply was rewritten
 *    went to the top of its section at once and what he read moved 4 px; then, at the very top, the
 *    card he had just written in went over the card above it when its answer was written, 261 px,
 *    while he read it);
 *  - a card entering a section is placed after the last kept card the order puts before it, first
 *    when none is: at the very top with no field typed in it shows there at once, else it is held
 *    by the feed's rules (useFeedHold.ts R1 to R5);
 *  - he asks for the order while at the very top and typing in no field (his scroll back to the
 *    top, the end of the input that ended his writing): the list is drawn in its true order,
 *    newest change first (core/org/thread-view.ts orderedForHim);
 *  - he comes back (the page shown again or the window focused again, as R5 lands what waits, unless
 *    he is typing or dictating in a field of the list; the list mounted again; or he scrolls back to
 *    the very top, typing in no field): the list takes its true order again;
 *  - he leaves the field he typed in: the list takes its true order only once the input that left
 *    it has ENDED, wherever that input was: the card he wrote in (its Send), another card, the chat
 *    (shows-new-at-top.ts useShowsNewAtTop, on let-go-input.ts). Leaving a field is the start of a
 *    press, and a list sorted again then moved under his pointer before his click landed; for the
 *    same reason nothing is placed again while any press of his is down.
 * No clock per card: the order is read at each draw, and drawn again when he comes back.
 */
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { listTopOf, type ListTopRule } from './shows-new-at-top';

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
 * Each section of `lists` in the order it is drawn in now (orderNow), with `on`; `lists` as they are
 * with it off. `top`: the shared rule of this list (useShowsNewAtTop); `rootRef`: the list's root.
 * The order drawn is read at each commit, so a card that left a section and comes back enters it again.
 */
export function useKeptOrder<L extends Readonly<Record<string, readonly T[]>>, T extends { id: string }>(on: boolean, lists: L, rootRef: RefObject<HTMLElement | null>, top: ListTopRule): L {
  const drawn = useRef<Map<string, readonly string[]>>(new Map());
  // He came back (R5): the next draw is in the true order, once.
  const back = useRef(false);
  // The order drawn is not the true one: his return to the very top draws it again.
  const stale = useRef(false);
  const [turn, setTurn] = useState(0);
  // The asks for the order this hook has drawn: a draw for the same asks is a change of the lists alone.
  const asks = `${turn}:${top.turn}`;
  const drawnFor = useRef('');
  const kept = useMemo(() => {
    if (!on) return lists;
    // Read in render, as the feed reads the page (useFeedHold.ts): where he is now decides the order.
    // The rule is read at every draw (while he writes it notes that a draw is owed at his writing's
    // end), but only HIS ask places a drawn card again: a node's write alone moves no card he may read.
    const at = top.free();
    const free = back.current || (drawnFor.current !== asks && at);
    let same = true;
    const out: Record<string, readonly T[]> = {};
    for (const [key, list] of Object.entries(lists)) {
      out[key] = orderNow(list, drawn.current.get(key), free);
      if (out[key] !== list) same = false;
    }
    stale.current = !same;
    return same ? lists : (out as L);
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `turn` and the rule's own turn ask for the order again; the root is read, not watched
  }, [on, lists, turn, top.turn]);
  useLayoutEffect(() => {
    back.current = false;
    drawnFor.current = asks;
    drawn.current = on ? new Map(Object.entries(kept).map(([key, list]) => [key, list.map((t) => t.id)] as const)) : new Map();
  }, [on, kept, asks]);
  useEffect(() => {
    const root = rootRef.current;
    if (!on || !root) return;
    const box = scrollBoxOf(root);
    let frame = 0;
    // Once a frame of his scroll: back at the very top with no field being typed in, a held order is
    // drawn true again. Never at a field's blur or a dictation's end: those wait for his input's end.
    const look = () => { frame = 0; if (stale.current && top.free()) setTurn((n) => n + 1); };
    const ask = () => { if (!frame) frame = requestAnimationFrame(look); };
    // His return, unless he is writing in a field of the list: the cards around it stay.
    const returned = () => {
      if (document.visibilityState !== 'visible' || !stale.current || listTopOf(root).typing) return;
      back.current = true;
      setTurn((n) => n + 1);
    };
    box?.addEventListener('scroll', ask, { passive: true });
    document.addEventListener('visibilitychange', returned);
    window.addEventListener('focus', returned);
    return () => {
      cancelAnimationFrame(frame);
      box?.removeEventListener('scroll', ask);
      document.removeEventListener('visibilitychange', returned);
      window.removeEventListener('focus', returned);
    };
  }, [on, rootRef, top.free]);
  return kept;
}
