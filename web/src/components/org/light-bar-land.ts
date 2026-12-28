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
import { LIGHT_DECIDES, sweepFramesOf } from './thread-sweep-frame';
import { HOLDS } from './thread-light-news';
import { bringUnderBar, headRoomOf, listBarOf, whileSettling } from './thread-focus';
import { barLinePx, barStuck } from './thread-list-bar-model';
import type { PageSweep } from './thread-sweep-page-model';
import type { TimeNeeds } from './time-needs';

/** What waits for him: a question he decides, or an answer he acknowledges. */
export type AskKind = keyof SweepAsks;

/** A jump to one answer of the card `id`: the answer once it is drawn (the card itself when it draws none), and what ends its mark. `next`: on to the next that waits for him, once he acted on this one by a key; false with none. */
export interface Landing { id: string; next?: () => boolean; find: () => HTMLElement | null; landed: (el: HTMLElement) => void; end: () => void }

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
  read: `:is([data-needs-him]:not([data-each="decide"]), .org-thread-box:not(.is-request, [data-kind="decision"]):has([data-testid="org-thread-entry-ack"]))${LIVE}`,
};
/** The answers of `kind` a card draws that wait for him, each once. */
export function asksIn(card: Element, kind: AskKind): HTMLElement[] {
  const all = [...card.querySelectorAll<HTMLElement>(`${ASKS[kind]}, ${news(kind)}`)];
  return all.filter((el) => !all.some((x) => x !== el && x.contains(el)));
}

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

/** The room the options of a question keep over them for the question itself (px). */
const QUESTION = 80;
/** Where the options of the question `el` stand, or null. Read from the options themselves: their list draws no box of its own. */
function optionsOf(el: HTMLElement): { top: number; bottom: number } | null {
  const all = [...(el.querySelector('.org-answer-options')?.children ?? [])].map((x) => x.getBoundingClientRect()).filter((x) => x.height > 0);
  return all.length ? { top: Math.min(...all.map((x) => x.top)), bottom: Math.max(...all.map((x) => x.bottom)) } : null;
}
/** What comes to the top for the answer `el`, and how much stays over it. */
function placeOf(root: HTMLElement, el: HTMLElement): { to: HTMLElement; over: number } {
  const bar = headRoomOf(root), card = el.closest<HTMLElement>('.org-thread:not(.thread-decision-only), .thread-time-item');
  if (!card || card === el) return { to: el, over: bar };
  const list = scrollerOf(card), view = viewOf(card), pad = list ? parseFloat(getComputedStyle(list).scrollPaddingTop) || 0 : 0;
  const at = el.getBoundingClientRect(), options = optionsOf(el);
  const room = view.bottom - view.top - pad - bar, end = options?.bottom ?? at.bottom;
  const first = (box: Element): boolean => { const a = asksIn(box, 'decide')[0], b = asksIn(box, 'read')[0], other = a === el ? b : a; return (a === el || b === el) && (!other || !!(el.compareDocumentPosition(other) & Node.DOCUMENT_POSITION_FOLLOWING)); };
  const fits = (box: Element): boolean => end - box.getBoundingClientRect().top <= room * (options ? 1 : 0.8);
  // A long answer is read from its start: that is in the upper half of the view.
  const starts = (box: Element): boolean => !options && at.top - box.getBoundingClientRect().top <= room * 0.5;
  const request = el.closest<HTMLElement>('.org-thread-box.is-request');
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
    on.landed(el);
  }, () => { for (const el of moved) el.style.scrollMarginTop = ''; });
}

/** Where the last press brought him: its answer, the kind, and how far under the bar it stood then. */
export interface Here { kind: AskKind; el: HTMLElement; off: number }

/** He has gone on from the answer once it stands this far from where it was put (px). */
export const GONE_ON = 200;

/** Under what an answer is brought to stand: the bar the list keeps at its top, with the room of the line under it once cards are scrolled there. */
const lineOf = (root: HTMLElement): number => { const bar = listBarOf(root); return bar ? bar.getBoundingClientRect().bottom + (barLinePx(bar) && barStuck(bar) ? barLinePx(bar) : 0) : viewOf(root).top; };
/** How far `el` stands under the bar. */
export const offOf = (root: HTMLElement, el: HTMLElement): number => el.getBoundingClientRect().top - lineOf(root);
const topOf = (root: HTMLElement, s: Stop): number => (!s.el ? Infinity : (s.drawn ? placeOf(root, s.el).to : s.el).getBoundingClientRect().top);

/** Where a press of the key goes now, and whether that is over what he sees. Null with nowhere to go. */
export function nextStop(root: HTMLElement, stops: readonly Stop[], kind: AskKind, here: Here | null): { stop: Stop; up: boolean } | null {
  if (!stops.length) return null;
  const line = lineOf(root);
  let i = -1;
  if (here?.kind === kind && here.el.isConnected && Math.abs(offOf(root, here.el) - here.off) <= GONE_ON) {
    // The last one he was brought to, or, acted on since, what stands before its place.
    stops.forEach((s, k) => { if (s.el && (s.el === here.el || s.el.compareDocumentPosition(here.el) & Node.DOCUMENT_POSITION_FOLLOWING)) i = k; });
  } else if ((scrollerOf(root)?.scrollTop ?? 0) >= 8) {
    // Its place is never under the answer itself, so one that is over the line needs no look at where its Request starts.
    const below = stops.findIndex((s) => !s.el || (s.el.getBoundingClientRect().top > line + 24 && topOf(root, s) > line + 24));
    i = (below < 0 ? stops.length : below) - 1;
  }
  const stop = stops[(i + 1) % stops.length]!;
  return { stop, up: topOf(root, stop) < line - 4 };
}
