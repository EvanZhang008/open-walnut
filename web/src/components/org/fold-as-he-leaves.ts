/**
 * What he is done with folds the moment he leaves the page, never while he looks (2026-12-29, the user: "any time that page is
 * gone, switched out and back, what is grayed out goes back to hidden"). He leaves as another page of Walnut covers Home, or as the
 * window or its tab is hidden: nothing of it is on the screen then, so no row moves under his eyes, and the row nearest the middle
 * of his view that is still there stands where it stood as he comes back. A list taken off the page is drawn anew as it returns.
 */
import { holdInBox, scrollerOf } from '@/hooks/scroll-jump';
import { insideAwayHome } from '@/utils/home-away';

/** What a thread is drawn as: its card, or an item of By conversation. */
export const CARDS = '.org-thread, .thread-time-item';

/** It asks him or is not done with: no fold takes it. */
const standsAsHeFolds = (x: Element): boolean => !x.matches('.org-request-fold, .is-line') && (x.matches('[data-kind="decision"]') || !!x.querySelector('[data-needs-him]') || !x.matches('[data-grey], [data-late]'));
/**
 * What can stand still in `card` as others of it fold, best first: the rows he sees that ask him or are not done with, then
 * the other whole ones, then the lines. A row that folds is drawn as another element, so the first of these still there
 * after it is the one held. Never the card's name: pinned, it is at the top of his view wherever the rows under it go
 * (2026-12-25: a Request folded over the decision he read threw it 425 px up). `folding`: the rows that fold now.
 */
export function heldRows(card: Element, view: DOMRect, folding: readonly Element[] = []): HTMLElement[] {
  const pin = card.querySelector('.org-thread-head')?.getBoundingClientRect();
  const from = pin && pin.top <= view.top + 1 ? Math.max(view.top, pin.bottom) : view.top;
  const rows = [...card.querySelectorAll<HTMLElement>('.org-thread-boxes > li')].filter((x) => { const r = x.getBoundingClientRect(); return r.bottom > from + 1 && r.top < view.bottom && !folding.includes(x); });
  const rank = (x: HTMLElement) => (x.matches('.org-request-fold, .is-line') ? 2 : standsAsHeFolds(x) ? 0 : 1);
  return rows.sort((a, b) => rank(a) - rank(b));
}

interface Leaving { /** It holds something to fold, and he does not type or speak in it. */ ends: () => boolean; /** Folds it, `rows` held where they stand where no keeper of the list does. */ fold: (rows: readonly HTMLElement[]) => void }
const cards = new Map<HTMLElement, Leaving>();
const homes = new WeakMap<Element, true>();

/** What to hold in `box` as cards of it fold: the row nearest the middle of his view that no fold takes, else a card whose head he sees, else the one across the middle. */
function toHold(box: HTMLElement | null): HTMLElement | undefined {
  const view = (box ?? document.documentElement).getBoundingClientRect(), mid = (view.top + view.bottom) / 2;
  const places = [...(box ?? document).querySelectorAll<HTMLElement>(CARDS)].map((x) => ({ x, r: x.getBoundingClientRect() })).filter(({ r }) => r.height > 0 && r.bottom > view.top && r.top < view.bottom);
  const off = (x: Element) => { const r = x.getBoundingClientRect(); return r.top > mid ? r.top - mid : Math.max(0, mid - r.bottom); };
  const rows = places.flatMap(({ x }) => heldRows(x, view)).filter(standsAsHeFolds).sort((a, b) => off(a) - off(b));
  return rows[0] ?? places.find(({ r }) => r.top >= view.top)?.x ?? places.find(({ r }) => r.bottom > mid)?.x;
}

function leave(of: (card: HTMLElement) => boolean): void {
  const held = new Map<HTMLElement | null, HTMLElement | undefined>(), folds: Array<() => void> = [];
  // Every place is read before the first card folds, and one row is held for all of them, by the list's keeper where it has one: two that
  // each wrote the scroll took him 3,913 px down (2026-12-29).
  for (const [card, x] of cards) {
    if (!of(card) || !card.getClientRects().length || !x.ends()) continue;
    const box = scrollerOf(card);
    if (!held.has(box)) { const el = toHold(box); held.set(box, el && box && holdInBox(box, { el }) ? undefined : el); }
    folds.push(() => { const el = held.get(box); x.fold(el ? [el] : []); });
  }
  for (const fold of folds) fold();
}

const hidden = (): void => { if (document.visibilityState === 'hidden') leave(() => true); };

/** Folds `card` as he leaves the page it is on. The returned undo ends that. */
export function onLeaving(card: HTMLElement, x: Leaving): () => void {
  if (!cards.size) document.addEventListener('visibilitychange', hidden);
  cards.set(card, x);
  // Home behind another page keeps its boxes and their places: its class says so.
  const home = card.closest('.main-page-wrapper');
  if (home && !homes.has(home) && typeof MutationObserver !== 'undefined') {
    homes.set(home, true);
    let away = insideAwayHome(home);
    new MutationObserver(() => { const was = away; away = insideAwayHome(home); if (away && !was) leave((c) => home.contains(c)); }).observe(home, { attributes: true, attributeFilter: ['class'] });
  }
  return () => { if (cards.get(card) === x) cards.delete(card); if (!cards.size) document.removeEventListener('visibilitychange', hidden); };
}
