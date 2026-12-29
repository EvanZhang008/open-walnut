/**
 * What he is done with folds the moment he leaves the page, never while he looks (2026-12-29, the user: "any time that page is
 * gone, switched out and back, what is grayed out goes back to hidden"). He leaves as another page of Walnut covers Home, or as the
 * window or its tab is hidden: nothing of it is on the screen then, so no row moves under his eyes, and what he read
 * nearest the middle of his view stands where it stood as he comes back. A list taken off the page is drawn anew as it returns.
 * What was done with elsewhere meanwhile (his phone, the agent) folds as he comes back, before the first frame he sees of it.
 */
import { flushSync } from 'react-dom';
import { holdInBox, keepAt, placeInList, scrollerOf, type Place } from '@/hooks/scroll-jump';
import { insideAwayHome } from '@/utils/home-away';

/** What a thread is drawn as: its card, or an item of By conversation. */
export const CARDS = '.org-thread, .thread-time-item';

/** Words he did not send are in a field of it: its box stays open, grey or not (2026-12-29: held by another row, what he wrote in went 2,502 px down). */
const holdsWords = (x: Element): boolean => [...x.querySelectorAll('textarea')].some((f) => !!f.value.trim());
/** It asks him or is not done with: no fold takes it. */
const standsAsHeFolds = (x: Element): boolean => !x.matches('.org-request-fold, .is-line') && (x.matches('[data-kind="decision"]') || !!x.querySelector('[data-needs-him]') || holdsWords(x) || !x.matches('[data-grey], [data-late]'));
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

interface Leaving { /** It holds something to fold, and he does not type or speak in it. */ ends: () => boolean; fold: () => void }
/** What folds as he leaves: a card, or a list of items, by its element. */
const folds = new Map<HTMLElement, Leaving>();
const homes = new WeakMap<Element, true>();
/** The greys of a list (stay-clear-all.ts): what he pressed and could still undo there is let go as he leaves, so none of it stands open for that. */
const greys = new Set<Greys>();
interface Greys { /** It holds a grey it can let go. */ any: () => boolean; letGo: () => void }
/** `of` lets go of its greys as he leaves the page. The returned undo ends that. */
export function greysTillHeLeaves(of: Greys): () => void { greys.add(of); return () => { greys.delete(of); }; }

/** One thing that may stand still, and the place it stands at. `id`: the thread of a card, which may be drawn anew as its one line. */
interface Hold { el: HTMLElement; at: Place; id?: string | undefined }
/** Answers and decisions he has not dealt with, and Requests that hold one: no fold takes them. */
const STANDS = '.org-thread-boxes > li, .org-request-response[data-needs-him], [data-decision-box]';

/**
 * What to hold in `box`, best first: what he read nearest the middle of his view that no fold takes, then a card whose head he sees. With
 * none of those what filled his view folds, and its place is gone: the nearest of that card that stands, then its line, come into his view.
 */
function toHold(box: HTMLElement | null): Hold[] {
  const view = (box ?? document.documentElement).getBoundingClientRect(), mid = (view.top + view.bottom) / 2, low = view.top + (view.bottom - view.top) * 0.4;
  const off = (r: DOMRect) => (r.top > mid ? r.top - mid : Math.max(0, mid - r.bottom)), sees = (r: DOMRect) => r.height > 0 && r.bottom > view.top && r.top < view.bottom;
  const cards = [...(box ?? document).querySelectorAll<HTMLElement>(CARDS)].map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ r }) => sees(r)).sort((a, b) => off(a.r) - off(b.r));
  const rows = cards.flatMap(({ el }) => [...el.querySelectorAll<HTMLElement>(STANDS)].filter((x) => (x.matches('li') ? standsAsHeFolds(x) : true))).map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ r }) => r.height > 0);
  // Of two as near, the smaller: more of its card may fold over it inside the larger.
  const near = rows.filter(({ r }) => sees(r)).sort((a, b) => off(a.r) - off(b.r) || a.r.height - b.r.height), heads = cards.filter(({ r }) => r.top >= view.top), over = cards[0];
  const beside = over ? rows.filter(({ el, r }) => !sees(r) && over.el.contains(el)).sort((a, b) => off(a.r) - off(b.r)).slice(0, 2) : [];
  const hold = ({ el, r }: { el: HTMLElement; r: DOMRect }, top = r.top): Hold => ({ el, at: placeInList(el, top), id: el.matches(CARDS) ? el.dataset.threadId : undefined });
  return [...near.slice(0, 6).map((x) => hold(x)), ...heads.slice(0, 2).map((x) => hold(x)), ...beside.map((x) => hold(x, Math.min(Math.max(x.r.top, view.top + 8), low))), ...(over ? [hold(over, view.top + 8)] : [])];
}

type Held = ReadonlyMap<HTMLElement | null, readonly Hold[]>;
function leave(of: (el: HTMLElement) => boolean): Held | null {
  const held = new Map<HTMLElement | null, Hold[]>(), go: Leaving[] = [], greyed = [...greys].filter((x) => x.any());
  // Every place is read before the first of them folds.
  for (const [el, x] of folds) {
    if (!of(el) || !el.getClientRects().length || !(greyed.length || x.ends())) continue;
    const box = scrollerOf(el);
    if (!held.has(box)) held.set(box, toHold(box));
    if (x.ends()) go.push(x);
  }
  if (!go.length && !greyed.length) return null;
  // Drawn now, not a moment later: he may be back by then, and it would move under his eyes.
  flushSync(() => { for (const x of greyed) x.letGo(); for (const x of go) x.fold(); });
  return held;
}

/** One write of the scroll for all that folded, then the list's keeper goes on from there: each card for itself beside the keeper took him 3,913 px down (2026-12-29). */
function stand(held: Held): void {
  for (const [box, all] of held) {
    for (const h of all) {
      const el = h.el.isConnected ? h.el : h.id ? (box ?? document).querySelector<HTMLElement>(`:is(${CARDS})[data-thread-id="${CSS.escape(h.id)}"]`) : null;
      if (!el) continue;
      keepAt(el, h.at);
      if (box) holdInBox(box, { el });
      break;
    }
  }
}

let gone = false;
const hidden = (): void => {
  const was = gone;
  gone = document.visibilityState === 'hidden';
  const held = gone || was ? leave(() => true) : null;
  if (held) stand(held);
};

/** Folds what is done with in `el`, a card or a list, as he leaves the page it is on. The returned undo ends that. */
export function onLeaving(el: HTMLElement, x: Leaving): () => void {
  if (!folds.size) document.addEventListener('visibilitychange', hidden);
  folds.set(el, x);
  // Home behind another page: its class says so. Its layout is skipped meanwhile and no keeper reads it, so what he read is put back as it shows, before that frame is drawn.
  const home = el.closest('.main-page-wrapper');
  if (home && !homes.has(home) && typeof MutationObserver !== 'undefined') {
    homes.set(home, true);
    let away = insideAwayHome(home), held: Held | null = null;
    new MutationObserver(() => {
      const was = away;
      away = insideAwayHome(home);
      if (away === was) return;
      const now = leave((c) => home.contains(c));
      if (away) { held = now; return; }
      // What he read as he left says where he comes back to, not what folded since.
      if (held ?? now) stand((held ?? now)!);
      held = null;
    }).observe(home, { attributes: true, attributeFilter: ['class'] });
  }
  return () => { if (folds.get(el) === x) folds.delete(el); if (!folds.size) document.removeEventListener('visibilitychange', hidden); };
}
