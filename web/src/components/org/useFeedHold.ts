/**
 * Where a card coming into a Threads list lands, so nothing he sees moves (experiment
 * threads_feed_stable). One rule for every list, the groups and the plain list beside a task's chat:
 * each list is a section (a group, or the plain list's open cards, in progress, snoozed, closed) and a
 * card enters a section where the list's order puts it, newest change first (core/org/thread-view.ts
 * orderedForHim: a new card is first of its section), at a place: after the card drawn before it,
 * before the one drawn after it, or where its section starts.
 *
 *  - R1, the place is in the view with something he sees below it: the card waits, and ONE plain red
 *    dot sits at that place (FeedDots.tsx: a button, out of the layout); his click or Enter on it, or
 *    the place leaving the view, lands it there.
 *  - R2, in the view with nothing below it: it lands at once (it pushes nothing).
 *  - R3, above the view, or before every row he sees: it lands at once, out of his view. The scroll
 *    keeper holds the screen (useScrollAnchor, at the very top too) and a card for him
 *    (serverShows) not seen since gets ONE dot at the top edge of the list, whose click scrolls to
 *    it; once the card was in view it goes.
 *  - R4, below the view: it lands at once, no mark.
 * What the user sees is the anchor wherever the list is scrolled: a row in view never changes its
 * place, so a card that would push it waits behind a dot, and a card out of view lands at once. This
 * holds at the very top of the list too, typing or not, and when the user comes back to the window. A waiting card lands by his click or Enter on its dot, by a jump of his to it, or when
 * its place has left his view (his scroll, a resize); never by a clock, the end of his typing, the
 * page shown again or the window focused again (a return to the page
 * lands no waiting card). The rule that drew a new card in view at the very top (shows-new-at-top.ts) answers no.
 * Nothing waits on the first draw, in a section he just opened, or in a folded one.
 * A card that waits and is open in a card floating over the page (floating-card.ts) goes on waiting whatever he presses there, and
 * after it closes: drawn by that press, the list and its bar moved under the card he was reading. With nothing left on it for him
 * its dot goes, as it would point at what he has dealt with; the next news on it lights the dot again.
 * Any other move the user's own action caused never waits (else a card would vanish on Unsnooze and stand
 * behind a dot until a click): R1 is for what others send. His actions are
 * known where every write of his passes (api/own-thread-writes.ts ownMove), never per key.
 *
 * Measured each render for the cards new to their section (the page as the last commit laid it out)
 * and, while one waits or a top dot shows, on his scroll and resizes once a frame, each waiting card at
 * its own place; the list draws again only when the set of waiting cards changes.
 *
 * `waitingIn` below is the one place where the list decides what of the server's rows it draws now. A
 * later hold of a card's own growth (its new box waiting behind the card's dot until he clicks) is
 * decided there too, per card.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import type { OrgThread } from '@/api/org-threads';
import { coveredTop, scrollBoxOf } from '@/utils/open-at-newest';
import { barEndOf } from './thread-focus';
import { onOwnWrite, ownMove } from '@/api/own-thread-writes';
import { isFloating } from './floating-card';
import { showsNewAtTopIn } from './shows-new-at-top';

/** The view's top and bottom on the page: the scroll box clipped to the window. */
export interface ViewSpan { top: number; bottom: number }

export type Landing = 'wait' | 'above' | 'below' | 'now';

/**
 * Where a card whose place is at `y` lands (null: nothing to measure, it lands). `rowAbove`: a row
 * he sees ends at or above the place; `contentEnd`: where the list's rows end. Pure.
 */
export function landingOf(y: number | null, view: ViewSpan, rowAbove: boolean, contentEnd: number): Landing {
  if (y === null) return 'now';
  if (y >= view.bottom - 1) return 'below';
  if (y <= view.top + 1 || !rowAbove) return 'above';
  return contentEnd > y + 2 ? 'wait' : 'now';
}

/** The sections a list draws, in its order, and how each finds where it starts on the page (an empty one has no card to measure by). */
export interface FeedSections {
  lists: Readonly<Record<string, readonly OrgThread[]>>;
  /** The sections whose cards are drawn (open). */
  open: ReadonlySet<string>;
  /** Where section `key` starts (its group, its fold line), or null while it is not drawn. */
  startOf: (root: HTMLElement, key: string) => Element | null;
}

/** A card's place: between the drawn card before it and the one after it (either may be missing). */
export interface Place { section: string; after: string | null; before: string | null }

const CARD = (id: string) => `[data-testid="org-thread"][data-thread-id="${CSS.escape(id)}"]:not([data-copy])`;
/** The rows he reads by: a card, a group's head, a fold line. */
const ROWS = '[data-testid="org-thread"]:not([data-copy]), [data-testid="org-thread-group-head"], .org-threads-closed-toggle';
const boxOf = (el: Element | null) => (el && el.getClientRects().length ? el.getBoundingClientRect() : null);

/**
 * The part of the page he sees of the list: its scroll box, less a header drawn over its top and the
 * bar the list keeps there over its cards (the sweep's, thread-focus.ts barEndOf: what is under it
 * is not in view, and the dot at the view's top edge sits below it), within the window.
 */
export function viewOf(root: HTMLElement): ViewSpan {
  const box = scrollBoxOf(root);
  const r = box?.getBoundingClientRect();
  const bar = barEndOf(root) ?? 0;
  return { top: Math.max((r?.top ?? 0) + (box ? coveredTop(box) : 0), bar, 0), bottom: Math.min(r?.bottom ?? window.innerHeight, window.innerHeight) };
}

/** Where on the page a card at `place` lands; with no drawn neighbour, where its section (or the next drawn one) starts. */
export function placeY(root: HTMLElement, place: Place, sections: FeedSections): number | null {
  const after = place.after ? boxOf(root.querySelector(CARD(place.after))) : null;
  const before = place.before ? boxOf(root.querySelector(CARD(place.before))) : null;
  if (after && before) return (after.bottom + before.top) / 2;
  if (after) return after.bottom + 3;
  if (before) return before.top - 3;
  const keys = Object.keys(sections.lists);
  for (let i = keys.indexOf(place.section); i >= 0 && i < keys.length; i++) {
    const start = boxOf(sections.startOf(root, keys[i]!));
    if (start) return i === keys.indexOf(place.section) ? start.bottom : start.top - 4;
  }
  return null;
}

/**
 * The cards of `list` that stand where the last commit drew them (`drawn`, in the order it drew
 * them): still in the list, and ahead of no card that was drawn before them. A card with new content
 * goes up its section (kept-order.ts: newest change first) in the same commit as a card entering it,
 * and the page still has it at its old place: read as the entering card's neighbour, its old place
 * was taken for where the new card lands (a card below the view that moved to the top beside a new
 * one: the new one was judged below the view and landed into what he reads, with no dot). Pure.
 */
export function stayedIn(list: readonly OrgThread[], drawn: ReadonlySet<string>): Set<string> {
  const was = new Map([...drawn].map((id, i) => [id, i] as const));
  const out = new Set<string>();
  let first = Infinity;
  for (let k = list.length - 1; k >= 0; k--) {
    const at = was.get(list[k]!.id);
    if (at === undefined) continue;
    if (at < first) out.add(list[k]!.id);
    first = Math.min(first, at);
  }
  return out;
}

/** The place of `id` in its section: the nearest drawn cards before and after it. */
export function placeIn(list: readonly OrgThread[], drawn: ReadonlySet<string>, section: string, id: string): Place {
  const i = list.findIndex((t) => t.id === id);
  let after: string | null = null;
  let before: string | null = null;
  for (let k = i - 1; k >= 0 && !after; k--) if (drawn.has(list[k]!.id)) after = list[k]!.id;
  for (let k = i + 1; k < list.length && !before; k++) if (drawn.has(list[k]!.id)) before = list[k]!.id;
  return { section, after, before };
}

/** How a card at `y` lands on the page as it is now (landingOf, read from the root). */
function landingAt(root: HTMLElement, y: number | null, view: ViewSpan): Landing {
  if (y === null) return 'now';
  let rowAbove = false;
  for (const el of root.querySelectorAll(ROWS)) {
    const r = boxOf(el);
    if (r && r.bottom > view.top + 1 && r.bottom <= y + 1) { rowAbove = true; break; }
  }
  let end = -Infinity;
  for (const el of Array.from(root.children)) {
    if (el.hasAttribute('data-feed-layer')) continue;
    const r = boxOf(el);
    if (r && r.height > 0) end = Math.max(end, r.bottom);
  }
  return landingOf(y, view, rowAbove, end);
}

export interface Decided { waiting: Map<string, Place>; landed: Map<string, Landing> }

/**
 * Of `sections`, the cards new to an open section the last commit drew (`drawn`) and how each lands
 * now; `free`: cards he landed himself (a dot, a jump to it) and cards he just acted on (ownMove).
 * `atTop`: the shared rule of this list (shows-new-at-top.ts), read once and only when a card
 * enters; it answers no since 2026-12-23, so every card lands by where its place is. Pure but for
 * the page.
 */
export function waitingIn(root: HTMLElement | null, sections: FeedSections, drawn: ReadonlyMap<string, ReadonlySet<string>> | null, free: Pick<ReadonlySet<string>, 'has'>, atTop: () => boolean = () => showsNewAtTopIn(root)): Decided {
  const out: Decided = { waiting: new Map(), landed: new Map() };
  if (!root || !drawn) return out;
  const view = viewOf(root);
  let top: boolean | undefined;
  for (const [key, list] of Object.entries(sections.lists)) {
    const before = drawn.get(key);
    if (!before || !sections.open.has(key)) continue;
    // Measured by the cards that keep their place only: one that moved in this commit is not there yet.
    const kept = stayedIn(list, before);
    for (const t of list) {
      if (before.has(t.id)) continue;
      const place = placeIn(list, kept, key, t.id);
      // His own (a dot's click, a jump, a write of his to it): drawn now; else by where it would
      // land (R1 to R4). The shared rule (shows-new-at-top.ts) is asked and answers no.
      const how = free.has(t.id) || (top ??= atTop()) ? 'now' : landingAt(root, placeY(root, place, sections), view);
      if (how === 'wait') out.waiting.set(t.id, place); else out.landed.set(t.id, how);
    }
  }
  return out;
}

/**
 * `landed` (the cards he landed himself) with the cards he just acted on: none of them waits. Known by this
 * page's own writes (api/own-thread-writes.ts), and by what the list read of the card (`sent`: his words on
 * the thread, whichever way they went, sent-on.ts, or a stay of it that ended). `letterOf`: the letter a card
 * holds, so his answer to that letter is a write to its card. Only the card his act named: no act of his
 * frees another card. `away`: a card that waits and that he pressed on elsewhere, floating over the page: only its dot, or a jump to it, frees it.
 */
export const orHisOwn = (landed: ReadonlySet<string>, now?: number, letterOf?: (id: string) => string | undefined, sent?: (id: string) => boolean, away?: (id: string) => boolean): Pick<ReadonlySet<string>, 'has'> => ({ has: (id) => landed.has(id) || (!away?.(id) && (ownMove(id, now, letterOf?.(id)) || !!sent?.(id))) });

/** The card `id` of `sections`, if one of them holds it. */
function cardIn(sections: FeedSections | null, id: string): OrgThread | undefined {
  if (!sections) return undefined;
  for (const list of Object.values(sections.lists)) { const t = list.find((x) => x.id === id); if (t) return t; }
  return undefined;
}

/** The letter the card `id` of `sections` holds, if it holds one. */
export const letterIn = (sections: FeedSections | null, id: string): string | undefined => cardIn(sections, id)?.letter?.id;

/** One dot for each place where cards wait. */
export interface FeedDot { key: string; ids: string[]; place: Place }

export interface FeedHold {
  /** The cards not drawn yet. */
  waiting: ReadonlySet<string>;
  /** Those of them he dealt with where they floated over the page, with nothing new for him since: they wait with no dot. */
  quiet?: ReadonlySet<string>;
  dots: FeedDot[];
  /** A card for him that landed above the view, not seen since: the top dot scrolls to it. */
  above: string | null;
  /** Draw these cards now (a dot's click, a jump to one of them). */
  land: (ids: readonly string[]) => void;
  /** He saw the card the top dot named (its click scrolled to it). */
  seen: (id: string) => void;
}

const sig = (m: ReadonlyMap<string, Place>) => [...m.keys()].sort().join(',');

export function useFeedHold(on: boolean, rootRef: RefObject<HTMLElement | null>, sections: FeedSections | null, forHim: (t: OrgThread) => boolean, atTop?: () => boolean, goesNow: (t: OrgThread) => boolean = () => false): FeedHold {
  // What the last commit drew in each open section (null before the first: nothing waits then).
  const drawnRef = useRef<Map<string, Set<string>> | null>(null);
  const [free, setFree] = useState<ReadonlySet<string>>(() => new Set());
  const [unseen, setUnseen] = useState<readonly string[]>([]);
  const [, setLook] = useState(0);
  // The cards that waited as the last commit drew the list, and those of them he pressed on where they float over the page.
  const waited = useRef<ReadonlySet<string>>(new Set());
  const pressedAway = useRef<ReadonlySet<string>>(new Set());
  const staysAway = (id: string): boolean => waited.current.has(id) && (pressedAway.current.has(id) || isFloating(id));
  // Read in render: the page as the last commit laid it out is where a new card would land.
  const decided = on && sections ? waitingIn(rootRef.current, sections, drawnRef.current, orHisOwn(free, undefined, (id) => letterIn(sections, id), (id) => { const t = cardIn(sections, id); return !!t && goesNow(t); }, staysAway), atTop) : { waiting: new Map<string, Place>(), landed: new Map<string, Landing>() };
  const waitSig = sig(decided.waiting);
  const latest = useRef({ sections, decided, waitSig, atTop });
  latest.current = { sections, decided, waitSig, atTop };
  useLayoutEffect(() => {
    const ids = [...decided.waiting.keys()];
    pressedAway.current = new Set(ids.filter(staysAway));
    waited.current = new Set(ids);
    if (!on || !sections) { drawnRef.current = null; return; }
    const next = new Map<string, Set<string>>();
    for (const [key, list] of Object.entries(sections.lists)) if (sections.open.has(key)) next.set(key, new Set(list.filter((t) => !decided.waiting.has(t.id)).map((t) => t.id)));
    drawnRef.current = next;
    // R3: a card for him that landed above the view is marked until he has seen it.
    const all = Object.values(sections.lists).flat();
    const marked = [...decided.landed].filter(([id, how]) => how === 'above' && all.some((t) => t.id === id && forHim(t))).map(([id]) => id);
    if (marked.length) setUnseen((u) => [...u.filter((x) => !marked.includes(x)), ...marked]);
    if (free.size && [...free].some((id) => !decided.waiting.has(id))) setFree((f) => new Set([...f].filter((id) => decided.waiting.has(id))));
  });
  // A marked card that left the list is no mark.
  const present = unseen.filter((id) => !!sections && Object.values(sections.lists).some((l) => l.some((t) => t.id === id)));
  const land = useLeanCallback((ids: readonly string[]) => setFree((f) => new Set([...f, ...ids])), []);
  const seen = useLeanCallback((id: string) => setUnseen((u) => u.filter((x) => x !== id)), []);
  // A write of his to a card that waits (it went behind its dot before the write was sent) lands it.
  useEffect(() => {
    if (!on) return;
    return onOwnWrite(() => { if ([...latest.current.decided.waiting.keys()].some((id) => ownMove(id, undefined, letterIn(latest.current.sections, id)))) setLook((n) => n + 1); });
  }, [on]);
  // His scroll or a resize, once a frame while a card waits or a top dot shows: each waiting card at
  // its own place, drawn anew only when the set of waiting cards changes; a marked card whose head is
  // in view is seen (only its foot showing under the top edge is not).
  const watching = decided.waiting.size > 0 || present.length > 0;
  useEffect(() => {
    const root = rootRef.current;
    const box = watching && root ? scrollBoxOf(root) : null;
    if (!root || !box) return;
    let frame = 0;
    const look = () => {
      frame = 0;
      const { sections: s, waitSig: was, atTop: top } = latest.current;
      if (!s) return;
      if (sig(waitingIn(root, s, drawnRef.current, new Set(), top).waiting) !== was) setLook((n) => n + 1);
      const view = viewOf(root);
      setUnseen((u) => {
        const left = u.filter((id) => { const r = boxOf(root.querySelector(CARD(id))); return !(r && r.top >= view.top - 1 && r.top < view.bottom - 1); });
        return left.length === u.length ? u : left;
      });
    };
    const ask = () => { if (!frame) frame = requestAnimationFrame(look); };
    box.addEventListener('scroll', ask, { passive: true });
    window.addEventListener('resize', ask);
    return () => { cancelAnimationFrame(frame); box.removeEventListener('scroll', ask); window.removeEventListener('resize', ask); };
  }, [watching, rootRef]);
  const dots = new Map<string, FeedDot>();
  for (const [id, place] of decided.waiting) {
    const key = `${place.section}|${place.after ?? ''}|${place.before ?? ''}`;
    const d = dots.get(key);
    if (d) d.ids.push(id); else dots.set(key, { key, ids: [id], place });
  }
  const quiet = new Set([...decided.waiting.keys()].filter((id) => staysAway(id) && !forHim(cardIn(sections, id)!)));
  return { waiting: new Set(decided.waiting.keys()), quiet, dots: [...dots.values()].filter((d) => d.ids.some((id) => !quiet.has(id))), above: present[0] ?? null, land, seen };
}
