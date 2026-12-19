/**
 * Where a Threads list stands for its search (useThreadsViewSearch.ts): the first card whose top is
 * in its view and that card's place on screen, and the one write that puts the list back as the
 * search ends (2026-12-10, QA: closing the search with Esc left a scrolled list 56 to 81 px from where
 * it stood, a scroll position saved and written back as a number while the field's row came and went
 * above the list).
 *
 * The place is the card, not the number: a scroll position means another place once the box above the
 * list changed height or the list's own room moved, the card on screen is what he sees.
 *
 * Which place an ending owes (placeOwed, 2026-12-10 review): the one read as his words came only when
 * the hits stood over the list he looked at; with the list itself on screen as the search ends, what
 * is on screen then, so his own scrolling is never thrown away. Where the cards list draws, the hits
 * cover the list only once the first answer came: the place is read again just before they do
 * (useThreadsViewSearch.ts noteCover), so a scroll of his while the request ran is kept too. Either way the list moves back up by
 * what opening the field moved it down (`shift`, measured as it opened) when the field goes. Off a
 * phone layout the field always shows (threads-view-search.ts searchFieldOpen): it never opens or
 * goes, so only the words coming and going are steps there.
 *
 * Every mounted view of a node notes its own place (watchSearchPlace): two views of one node (a
 * task's pane and the Org page's Threads view) share its search, and the one that did not open it
 * keeps its own list as well.
 *
 * The new Threads screen (threads_request_view, OrgRequestView.tsx) opens a hit as its thread's page,
 * which stands in place of the list (showHitPage): while it does the list he searched is not on
 * screen, so an ending owes the place read as his words came, and the page gives the list back
 * (leaveHitPages) in the same render that ends the search.
 */
import { tellKeepersMoved } from '@/hooks/scroll-jump';
import { firstReaching, firstWhole } from '@/hooks/useScrollAnchor';
import { markProgrammaticScroll } from '@/utils/programmatic-scroll';
import { searchFieldOpen, type ThreadsViewSearchKept } from './threads-view-search';
import { THREAD_CARD_ROWS, threadRowKey } from './useThreadsHold';

export interface ListPlace {
  /** The first card whose top is in view (its thread in its group), null when the list draws none. */
  key: string | null;
  /** That card's top on screen (viewport y) when the place was read. */
  y: number;
  /** The box's scroll then: the place of a list with no card. */
  scrolled: number;
  /** That card's offset in the box's content then (its top under the box's top, plus the scroll): what no scroll changes. */
  inside: number;
}

/** The rows a place is read by: the cards, and the new screen's threads in their groups (OrgRequestView.tsx). */
export const LIST_PLACE_ROWS = `${THREAD_CARD_ROWS}, [data-testid="org-request-thread"]`;

/** Where `scroller`'s list stands now: the first card whose top is in view, as the list's keeper picks it (firstWhole). */
export function placeOf(scroller: HTMLElement): ListPlace {
  const list = Array.from(scroller.querySelectorAll(LIST_PLACE_ROWS));
  const edge = scroller.getBoundingClientRect().top;
  const i = firstReaching(list, edge, 0);
  if (i < 0) return { key: null, y: 0, scrolled: scroller.scrollTop, inside: 0 };
  const card = list[firstWhole(scroller, list, i, edge, scroller.clientHeight)]!;
  const y = card.getBoundingClientRect().top;
  return { key: threadRowKey(card), y, scrolled: scroller.scrollTop, inside: y - edge + scroller.scrollTop };
}

function cardOf(scroller: HTMLElement, key: string): Element | null {
  for (const card of Array.from(scroller.querySelectorAll(LIST_PLACE_ROWS))) {
    if (threadRowKey(card) === key && card.getClientRects().length > 0) return card;
  }
  return null;
}

/** How far the card of `place` moved on screen since it was read (0 when it is gone). */
export function movedSince(scroller: HTMLElement, place: ListPlace): number {
  const card = place.key ? cardOf(scroller, place.key) : null;
  return card ? card.getBoundingClientRect().top - place.y : 0;
}

/**
 * How far the card of `place` moved inside the box since it was read, scrolls taken out (0 when it is
 * gone): what the box's own layout moved under the rows (on Threads only, the field's row taking the
 * view's top padding), which the list's keeper cannot see.
 */
export function movedInside(scroller: HTMLElement, place: ListPlace): number {
  const card = place.key ? cardOf(scroller, place.key) : null;
  return card ? card.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop - place.inside : 0;
}

/**
 * The list's keeper reads its place again from the layout now (scroll-jump.ts tellKeepersMoved), when
 * the cards moved inside the box since `before` was read. Nothing moved inside (the field's row
 * outside the box: the pane beside a chat, the Org rail): it is told nothing, and its hold stands.
 */
export function tellIfMoved(scroller: HTMLElement, before: ListPlace): void {
  if (Math.abs(movedInside(scroller, before)) >= 0.5) tellKeepersMoved(scroller);
}

/**
 * Puts the list back at `place`, `shift` px lower than it was read (the field's row gone: minus what
 * opening moved it): its card there on screen (a card gone since: the scroll it had). `before`: where
 * the list stood as the search changed, before the change was drawn; after the write, or after
 * deciding to write nothing, the list's keeper reads its place again when the cards moved inside the
 * box since (tellIfMoved). Never before the write: that would mark the place the write leaves.
 */
export function restorePlace(scroller: HTMLElement, place: ListPlace, shift = 0, before: ListPlace | null = null): void {
  const card = place.key ? cardOf(scroller, place.key) : null;
  const to = card ? scroller.scrollTop + card.getBoundingClientRect().top - (place.y + shift) : place.scrolled;
  if (Math.abs(to - scroller.scrollTop) >= 0.5) { markProgrammaticScroll(scroller); scroller.scrollTop = to; }
  if (before) tellIfMoved(scroller, before);
}

/** Where the search stands: the field shown, and words in it. */
export interface SearchStep { open: boolean; words: boolean }

/** `phone`: the phone layout, where the field shows only once opened; off it the field always shows, so only `words` changes. */
export function searchStepOf(k: ThreadsViewSearchKept, phone: boolean): SearchStep {
  const open = searchFieldOpen(k, phone);
  return { open, words: open && !!k.q.trim() };
}

/**
 * The place a change of the search owes the list, or null when nothing ended: the words gone or the
 * field closed. `covered`: the hits stood over the list as it ended (words, no hit's card on show,
 * and where the cards list draws, the first answer come: until then the list is his to scroll).
 * Pure.
 */
export function placeOwed(was: SearchStep, will: SearchStep, covered: boolean): 'words' | 'now' | null {
  if (!searchEnds(was, will)) return null;
  return was.words && covered ? 'words' : 'now';
}

/** The search ends: its words go or its field closes. Pure. */
export const searchEnds = (was: SearchStep, will: SearchStep): boolean => (was.open && !will.open) || (was.words && !will.words);

/** A thread page of the new screen a hit opened, on show in place of the list: `back` gives back what he stood on as the search began (the list, or the page he had open). */
export interface HitPage { thread: string; back: () => void }

const hitPagesOf = new Map<string, Set<HitPage>>();

/** A view of `node` shows `page` in place of its list from now on; the return ends it. */
export function showHitPage(node: string, page: HitPage): () => void {
  const pages = hitPagesOf.get(node) ?? new Set<HitPage>();
  hitPagesOf.set(node, pages);
  pages.add(page);
  return () => {
    pages.delete(page);
    if (!pages.size && hitPagesOf.get(node) === pages) hitPagesOf.delete(node);
  };
}

/** A hit's page stands in place of a list of `node` now. */
export const hitPageShown = (node: string): boolean => !!hitPagesOf.get(node)?.size;

/** The node's search ends: each page a hit opened gives back its list (or the page he had open). */
export function leaveHitPages(node: string): void {
  for (const page of Array.from(hitPagesOf.get(node) ?? [])) page.back();
}

/**
 * One mounted view's noter: reads its own list's place as the node's search changes. `jump`: the
 * search gives way to a jump to a thread (thread-focus.ts), whose own scroll places the list, so
 * this ending owes it no place.
 */
export type PlaceNoter = { current: (was: ThreadsViewSearchKept, will: ThreadsViewSearchKept, jump: boolean) => void };

const viewsOf = new Map<string, Set<PlaceNoter>>();

/** A view of `node` notes its place on each change of the node's search from now on; the return stops it. */
export function watchSearchPlace(node: string, noter: PlaceNoter): () => void {
  const views = viewsOf.get(node) ?? new Set<PlaceNoter>();
  viewsOf.set(node, views);
  views.add(noter);
  return () => {
    views.delete(noter);
    if (!views.size && viewsOf.get(node) === views) viewsOf.delete(node);
  };
}

/** The node's search is about to change from `was` to `will`: every view of it notes its own place (`jump`: PlaceNoter). */
export function noteSearchPlaces(node: string, was: ThreadsViewSearchKept, will: ThreadsViewSearchKept, jump = false): void {
  for (const noter of Array.from(viewsOf.get(node) ?? [])) noter.current(was, will, jump);
}
