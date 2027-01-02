/**
 * Where the two keys of the lighter bar go (threads_light_card; useLightBar.ts counts, ThreadLightBar.tsx draws them): the
 * answers of a list that wait for him, one by one, in the order he reads down the page. A press goes to the next of its kind
 * after the one the last press brought him to, or, once he moved on by himself, after what stands under the bar; past the last
 * it starts again at the first.
 *
 * An answer comes to the top with what it is about over it: its card's name where it is the first thing on the card that waits
 * for him, else its Request's title and his words, and alone where those would leave it out of sight. Its words are never under
 * the bar, and it is marked at its left till he goes on.
 *
 * DOM only: what counts and which cards have some is the count's (useLightBar.ts); a card not drawn yet (cards-soon.tsx, one
 * folded to its line, a conversation further down) stands for its first answer until it is drawn.
 */
import type { RefObject } from 'react';
import { scrollerOf } from '@/hooks/scroll-jump';
import { viewOf } from '@/utils/clip-ancestors';
import type { OrgThread } from '@/api/org-threads';
import type { SweepAsks } from '../../../../src/core/org/thread-sweep';
import type { AckStays } from './ack-stay';
import { pinnedOf } from './keys-below';
import { LIGHT_DECIDES, SWEEP_FRAME, sweepFramesOf } from './thread-sweep-frame';
import { HOLDS } from './thread-light-news';
import { bringUnderBar, headRoomOf, listBarOf, whileSettling } from './thread-focus';
import { barLinePx, barStuck, listRowOf } from './thread-list-bar-model';
import type { PageSweep } from './thread-sweep-page-model';
import type { TimeNeeds } from './time-needs';

/** What waits for him: a question he decides, or an answer he acknowledges. */
export type AskKind = keyof SweepAsks;

/** A jump to one answer of the card `id`: the answer once it is drawn (the card itself when it draws none), and what ends its mark. `next`: on to the next that waits for him, once he acted on this one by a key; false with none. `at`: what it brought him to last (landOn). */
export interface Landing { id: string; at?: HTMLElement; next?: () => boolean; find: () => HTMLElement | null; landed: (el: HTMLElement) => void; end: () => void }

/** What the sweep hands the two keys (useThreadSweep.ts). */
export interface LightSweep {
  sweep: PageSweep & Partial<Pick<TimeNeeds, 'of' | 'decides'>>;
  rows: readonly OrgThread[];
  stays: AckStays['stays'];
  now: number;
  root: RefObject<HTMLElement | null>;
  go: (id: string, on?: Landing) => void;
}

const LIVE = ':not([data-ack-stay], [data-ack-stay] *, [data-asked-again], [data-asked-again] *)';
/** The key of what came while he looked (thread-light-news.tsx): it stands for those answers till it is pressed. */
const news = (kind: AskKind): string => `[${HOLDS}~="${kind}"]`;
export const isNews = (el: Element | null): boolean => !!el?.hasAttribute(HOLDS);
const ASKS: Record<AskKind, string> = {
  decide: `${LIGHT_DECIDES}:not(.org-thread-box[data-grey])${LIVE}`,
  // A message with a status, and the box of one that has none (an older server's), known by its key.
  read: `:is([data-needs-him]:not([data-each="decide"], [data-kind="decision"]), .org-thread-box:not(.is-request, [data-kind="decision"]):has([data-testid="org-thread-entry-ack"]))${LIVE}`,
};
const asks = (kind: AskKind): string => `${ASKS[kind]}, ${news(kind)}`;
/** `el` itself still waits for him as one of `kind`. */
export const waits = (el: Element, kind: AskKind): boolean => el.matches(asks(kind));
/** The answers of `kind` a card draws that wait for him, each once. */
export function asksIn(card: Element, kind: AskKind): HTMLElement[] {
  const all = [...card.querySelectorAll<HTMLElement>(asks(kind))];
  return all.filter((el) => !all.some((x) => x !== el && x.contains(el)));
}

/** A card, or an item of By conversation; and a Request in one. */
export const CARD = '.org-thread:not(.thread-decision-only), .thread-time-item', REQUEST = '.org-thread-box.is-request';

/** One place a key can go: an answer (`el`), or a card that has some and draws none of them yet (`el` its stand-in, null when even that is not drawn). */
export interface Stop { card: string; el: HTMLElement | null; drawn: boolean }

/** Every place of `kind` in the list `root`, down the page. `cards`: those that need him, as the page draws them; `frames`: theirs (sweepFramesOf), read once for both kinds; `have`: those counted to have some of this kind. */
export function stopsOf(root: HTMLElement, cards: readonly string[], have: Pick<ReadonlySet<string>, 'has'>, kind: AskKind, frames: ReadonlyMap<string, HTMLElement> = sweepFramesOf(root)): Stop[] {
  let lines: Map<string, HTMLElement> | undefined;
  // What stands for a card not drawn whole: its folded line, or its room.
  const lineOf = (id: string): HTMLElement | null => {
    if (!lines) { lines = new Map(); for (const el of root.querySelectorAll<HTMLElement>('[data-thread-id]:not([data-copy])')) if (!lines.has(el.dataset.threadId!)) lines.set(el.dataset.threadId!, el); }
    return lines.get(id) ?? null;
  };
  return cards.flatMap((card): Stop[] => {
    const frame = frames.get(card) ?? null, drawn = frame ? asksIn(frame, kind) : [];
    if (drawn.length) return drawn.map((el) => ({ card, el, drawn: true }));
    if (!have.has(card)) return [];
    // Drawn, and what it says is of the other kind: nothing to go to here. One that marks no answer of its own (a task's card) is gone to whole.
    if (frame && asksIn(frame, kind === 'read' ? 'decide' : 'read').length) return [];
    return [{ card, el: frame ?? lineOf(card), drawn: false }];
  });
}

/** The place of the answer `el` among those the key goes through, `stops`: 3 of 8. A card not drawn yet stands there with all it has (`many`), for each is counted. 0: it is none of them. Pure. */
export function turnOf(stops: readonly Stop[], el: Element, many: ReadonlyMap<string, number>): number {
  let before = 0;
  for (const s of stops) {
    if (s.el === el) return before + 1;
    before += s.drawn ? 1 : many.get(s.card) ?? 1;
  }
  return 0;
}

/** The places a key goes through, kept from one look to the next (keepWalks). */
export interface Walk {
  stops: readonly Stop[];
  /** Each stands on the page after the one before it, so those over the bar come first. False: each is looked at. */
  down: boolean;
  /** How many come before the first that is not drawn at all, which stands nowhere yet. */
  end: number;
  /** Where the last look found the first one under the bar: the next look starts there, for most scrolls move it by one or none. */
  near: number;
  /** The answer he was brought to, and the last of `stops` that is it or stands before it. */
  past?: { el: Element; i: number };
  /** What comes to the top for an answer (placeOf), as it was last worked out, and what it was worked out by (placeKept). */
  to: Map<Element, { to: HTMLElement; by: string }>;
}
function walkOf(stops: Stop[]): Walk {
  const drawn = stops.flatMap((s) => (s.el ? [s.el] : [])), end = stops.findIndex((s) => !s.el);
  return { stops, end: end < 0 ? stops.length : end, down: drawn.every((el, i) => !i || !!(drawn[i - 1]!.compareDocumentPosition(el) & Node.DOCUMENT_POSITION_FOLLOWING)), near: 0, to: new Map() };
}

/** What the places are found by: the attributes of the selectors above (their own words, so none is forgotten), and those a card is known by. */
const FOUND_BY = [...new Set([...[...Object.values(ASKS), LIVE].join().matchAll(/\[([\w-]+)/g)].map((m) => m[1]!)), HOLDS, SWEEP_FRAME, 'data-copy', 'data-thread-id', 'data-group', 'class'];

/** The places of both kinds in one list, as it draws them now. */
export interface KeptWalks { root: HTMLElement; column: () => Column; of: (count: { cards: readonly string[]; have: Record<AskKind, Pick<ReadonlySet<string>, 'has'>> }) => Record<AskKind, Walk>; stop: () => void }
/**
 * Keeps them: found again only once the list drew something else or the count is another. A scroll changes neither, and looks at
 * places alone (2026-12-28: a frame after each scroll looked through every card four times, and measured every answer over the bar).
 */
export function keepWalks(root: HTMLElement): KeptWalks {
  let kept: { count: object; walks: Record<AskKind, Walk> } | null = null, column: Column | null = null;
  const heard = (all: MutationRecord[]) => {
    if ((!kept && !column) || !all.length) return;
    // The bar stands in the list and says where he is as he scrolls: no card of it. A class counts on a box alone.
    const bar = listRowOf(root);
    if (all.some((m) => !bar?.contains(m.target) && (m.attributeName !== 'class' || (m.target as Element).matches('.org-thread-box')))) kept = column = null;
  };
  const drawn = new MutationObserver(heard);
  drawn.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: FOUND_BY });
  return {
    root,
    column: () => { heard(drawn.takeRecords()); return (column ??= columnOf(root)); },
    of: (count) => {
      heard(drawn.takeRecords());
      if (kept?.count !== count) {
        const frames = sweepFramesOf(root), walk = (kind: AskKind) => walkOf(stopsOf(root, count.cards, count.have[kind], kind, frames));
        kept = { count, walks: { decide: walk('decide'), read: walk('read') } };
      }
      return kept.walks;
    },
    stop: () => { drawn.disconnect(); kept = column = null; },
  };
}

/** The room the options of a question keep over them for the question itself (px). */
const QUESTION = 80;
/** Where the options of the question `el` stand, or null. Read from the options themselves: their list draws no box of its own. */
function optionsOf(el: HTMLElement): { top: number; bottom: number } | null {
  const all = [...(el.querySelector('.org-answer-options')?.children ?? [])].map((x) => x.getBoundingClientRect()).filter((x) => x.height > 0);
  return all.length ? { top: Math.min(...all.map((x) => x.top)), bottom: Math.max(...all.map((x) => x.bottom)) } : null;
}
/** The card, or the item of By conversation, an answer stands in. */
export const cardOf = (el: Element): HTMLElement | null => el.closest<HTMLElement>(CARD);
/** What comes to the top for the answer `el`, and how much stays over it. */
function placeOf(root: HTMLElement, el: HTMLElement): { to: HTMLElement; over: number } {
  const bar = headRoomOf(root), card = cardOf(el);
  if (!card || card === el) return { to: el, over: bar };
  const list = scrollerOf(card), view = viewOf(card), pad = list ? parseFloat(getComputedStyle(list).scrollPaddingTop) || 0 : 0;
  const at = el.getBoundingClientRect(), options = optionsOf(el);
  const room = view.bottom - view.top - pad - bar, end = options?.bottom ?? at.bottom;
  const first = (box: Element): boolean => { const a = asksIn(box, 'decide')[0], b = asksIn(box, 'read')[0], other = a === el ? b : a; return (a === el || b === el) && (!other || !!(el.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING)); };
  const fits = (box: Element): boolean => end - box.getBoundingClientRect().top <= room * (options ? 1 : 0.8);
  // A long answer is read from its start: that is in the upper half of the view.
  const starts = (box: Element): boolean => !options && at.top - box.getBoundingClientRect().top <= room * 0.5;
  const request = el.closest<HTMLElement>(REQUEST);
  if (first(card) && (fits(card) || starts(card))) return { to: card, over: bar };
  const { head } = pinnedOf(card);
  if (request && request !== el && (fits(request) || (first(request) && starts(request)))) return { to: request, over: bar + head };
  // A question taller than the view: its options in sight, as much of its words over them as there is room for.
  const past = options ? Math.max(0, Math.min(options.bottom - at.top + 14 - (room - head), options.top - at.top - QUESTION)) : 0;
  return { to: el, over: bar + head - past };
}

/** The answer of `on` to its place under the bar, held there while the list settles or until he scrolls or acts. Returns the stop. */
export function landOn(root: HTMLElement, on: Landing): () => void {
  const moved = new Set<HTMLElement>();
  let first = true;
  return whileSettling(root, (his) => {
    const el = on.find();
    if (!el) return;
    const { to, over } = placeOf(root, el);
    moved.add(to);
    if (bringUnderBar(root, to, over) && first) { first = false; his.restart(); }
    on.at = el;
    on.landed(el);
  }, () => { for (const el of moved) el.style.scrollMarginTop = ''; });
}

/** Where the last press brought him: its answer, the kind, and how far under the bar it stood then. */
export interface Here { kind: AskKind; el: HTMLElement; off: number }

/** He has gone on from the answer once it stands this far from where it was put (px). */
export const GONE_ON = 200;

/** Under what an answer is brought to stand: the bar the list keeps at its top, with the room of the line under it once cards are scrolled there. */
export const lineOf = (root: HTMLElement): number => { const bar = listBarOf(root); return bar ? bar.getBoundingClientRect().bottom + (barLinePx(bar) && barStuck(bar) ? barLinePx(bar) : 0) : viewOf(root).top; };
/** How far `el` stands under the bar. */
export const offOf = (root: HTMLElement, el: HTMLElement): number => el.getBoundingClientRect().top - lineOf(root);
const topOf = (el: Element): number => el.getBoundingClientRect().top;

/** How tall the list and the view it scrolls in are: with where an answer stands in its card, all that what comes to the top for it goes by. */
const sizeOf = (root: HTMLElement, list: HTMLElement | null): string => `${root.getBoundingClientRect().height} ${list?.clientHeight ?? 0}`;
/** What comes to the top for `el`, worked out again only once it stands elsewhere in its card (`at`) or the list has another `size`: a scroll changes neither. */
function placeKept(root: HTMLElement, walk: Walk, el: HTMLElement, at: string, size: string): HTMLElement {
  const by = `${at} ${size}`, was = walk.to.get(el);
  if (was?.by === by && was.to.isConnected) return was.to;
  const { to } = placeOf(root, el);
  walk.to.set(el, { to, by });
  return to;
}
/** What comes to the top for `s` is `over` (true of every height over one it is true of). It is never under the answer nor over its card, so only between the two is it worked out. */
function placeIs(over: (top: number) => boolean, root: HTMLElement, walk: Walk, s: Stop, size: string): boolean {
  if (!s.el) return false;
  const at = s.el.getBoundingClientRect(), card = s.drawn ? cardOf(s.el) : null;
  if (!card || card === s.el) return over(at.top);
  const top = topOf(card);
  // One with no box (in a part of the card he folded) says nothing of where its place is.
  if (at.height > 0) { if (over(at.top)) return true; if (!over(top)) return false; }
  return over(topOf(placeKept(root, walk, s.el, `${Math.round(at.top - top)} ${Math.round(at.height)}`, size)));
}

/** The first of 0 to `n` that `is`, where all after one that is are too; `n` with none. Looked for outward from `near`, in ever longer steps, then between the two it lies in: as many looks for a long list as for a short one while it is near. */
function firstNear(n: number, near: number, is: (i: number) => boolean): number {
  let not = -1, yes = n;
  for (let i = Math.min(near, n - 1), step = 1; yes - not > 1; step *= 2) {
    if (is(i)) yes = i; else not = i;
    i = Math.min(yes - 1, Math.max(not + 1, not < 0 ? yes - step : yes === n ? not + step : (not + yes) >> 1));
  }
  return yes;
}

/** The cards of a list, one under the other. `near`: which one was found last, where the next look starts; `inside`: the cards and Requests in one, read as it is first asked. */
export interface Column { cards: readonly HTMLElement[]; near: number; inside: Map<HTMLElement, readonly HTMLElement[]> }
export const columnOf = (root: HTMLElement): Column => ({ cards: [...root.querySelectorAll<HTMLElement>(CARD)].filter((x) => !x.closest('[data-copy]') && !x.parentElement?.closest(CARD)), near: 0, inside: new Map() });
/**
 * The card at `y` (the window's px) and every card and Request in it that holds `y`, the outer ones first. By places alone: a hit test
 * (`elementFromPoint`) has the browser bring its whole paint tree up to date in the middle of a frame.
 */
export function heldAt(column: Column, y: number): HTMLElement[] {
  const { cards } = column, holds = (el: Element): boolean => { const r = el.getBoundingClientRect(); return r.height > 0 && r.top <= y && r.bottom > y; };
  let i = firstNear(cards.length, column.near, (k) => { const r = cards[k]!.getBoundingClientRect(); return !r.height || r.bottom > y; });
  // One with no box stands nowhere, and says nothing of those after it.
  for (; i < cards.length; i += 1) { const r = cards[i]!.getBoundingClientRect(); if (r.height && r.bottom > y) break; }
  column.near = Math.min(i, Math.max(0, cards.length - 1));
  const card = cards[i];
  if (!card || !holds(card)) return [];
  let inside = column.inside.get(card);
  if (!inside) column.inside.set(card, (inside = [...card.querySelectorAll<HTMLElement>(`${CARD}, ${REQUEST}`)]));
  return [card, ...inside.filter(holds)];
}

/** The first of `walk` whose place is under `line`, or the first that is not drawn at all. Their count with none. */
function firstUnder(root: HTMLElement, walk: Walk, line: number, size: string): number {
  const { stops } = walk;
  // One with no box stands nowhere: the search goes by those before it, and the look at each from there passes it.
  const maybe = (k: number) => { const at = stops[k]!.el!.getBoundingClientRect(); return !at.height || at.top > line; };
  let i = walk.down ? firstNear(walk.end, walk.near, maybe) : 0;
  // An answer under the line whose card or Request starts over it is passed too.
  for (; i < stops.length; i += 1) { const s = stops[i]!; if (!s.el || (topOf(s.el) > line && !placeIs((top) => top <= line, root, walk, s, size))) break; }
  walk.near = i;
  return i;
}

/** Where a press of the key goes now, and whether that is over what he sees. Null with nowhere to go. */
export function nextStop(root: HTMLElement, walk: Walk, kind: AskKind, here: Here | null): { stop: Stop; up: boolean } | null {
  const { stops } = walk;
  if (!stops.length) return null;
  const line = lineOf(root), list = scrollerOf(root), size = sizeOf(root, list);
  let i = -1;
  if (here?.kind === kind && here.el.isConnected && Math.abs(offOf(root, here.el) - here.off) <= GONE_ON) {
    // The last one he was brought to, or, acted on since, what stands before its place.
    if (walk.past?.el !== here.el) {
      stops.forEach((s, k) => { if (s.el && (s.el === here.el || s.el.compareDocumentPosition(here.el) & Node.DOCUMENT_POSITION_FOLLOWING)) i = k; });
      walk.past = { el: here.el, i };
    }
    i = walk.past.i;
  } else if ((list?.scrollTop ?? 0) >= 8) i = firstUnder(root, walk, line + 24, size) - 1;
  const stop = stops[(i + 1) % stops.length]!;
  return { stop, up: placeIs((top) => top < line - 4, root, walk, stop, size) };
}
