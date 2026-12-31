/**
 * What the user is done with folds the moment he leaves the page, never while he looks: a fold in view would move the rows he reads,
 * and greyed rows are hidden again on every return. He leaves as another page of Walnut covers Home, or as the
 * window or its tab is hidden: nothing of it is on the screen then, so no row moves under his eyes, and what he read
 * nearest the middle of his view stands where it stood as he comes back. A list taken off the page is drawn anew as it returns.
 * What was done with elsewhere meanwhile (his phone, the agent) folds as he comes back, before the first frame he sees of it;
 * a hidden window reads its threads only once it is shown, so there it folds with the first read he comes back to.
 */
import { flushSync } from 'react-dom';
import { holdInBox, keepAt, placeInList, scrollerOf, type Place } from '@/hooks/scroll-jump';
import { atPin, pinOf } from '@/hooks/scroll-anchor-field';
import { insideAwayHome } from '@/utils/home-away';

/** What a thread is drawn as: its card, or an item of By conversation. */
export const CARDS = '.org-thread, .thread-time-item';

/** Words he did not send are in a field of it: its box stays open, grey or not (held by another row, the field he writes in could move far down). */
export const holdsWords = (x: Element): boolean => [...x.querySelectorAll('textarea')].some((f) => !!f.value.trim());
/** It asks him or is not done with: no fold takes it. */
const standsAsHeFolds = (x: Element): boolean => !x.matches('.org-request-fold, .is-line') && (x.matches('[data-kind="decision"]') || !!x.querySelector('[data-needs-him]') || holdsWords(x) || !x.matches('[data-grey], [data-late]'));
/**
 * What can stand still in `card` as others of it fold, best first: the rows he sees that ask him or are not done with, then
 * the other whole ones, then the lines. A row that folds is drawn as another element, so the first of these still there
 * after it is the one held. Never the card's name: pinned, it is at the top of his view wherever the rows under it go
 * (a Request that folds over the decision he reads would throw it up). `folding`: the rows that fold now.
 */
export function heldRows(card: Element, view: DOMRect, folding: readonly Element[] = []): HTMLElement[] {
  const pin = card.querySelector('.org-thread-head')?.getBoundingClientRect();
  const from = pin && pin.top <= view.top + 1 ? Math.max(view.top, pin.bottom) : view.top;
  const rows = [...card.querySelectorAll<HTMLElement>('.org-thread-boxes > li')].filter((x) => { const r = x.getBoundingClientRect(); return r.bottom > from + 1 && r.top < view.bottom && !folding.includes(x); });
  const rank = (x: HTMLElement) => (x.matches('.org-request-fold, .is-line') ? 2 : standsAsHeFolds(x) ? 0 : 1);
  return rows.sort((a, b) => rank(a) - rank(b));
}

interface Leaving { /** It holds something to fold, and he does not type or speak in it. */ ends: () => boolean; fold: () => void }
/** What folds as he leaves, with the card or the list of items it is in: a card has more than one (its Requests, what he opened of it by hand). */
const folds = new Map<Leaving, HTMLElement>();
const homes = new WeakMap<Element, true>();
/** The greys of a list (stay-clear-all.ts): what he pressed and could still undo there is let go as he leaves, so none of it stands open for that. */
const greys = new Set<Greys>();
/** Which greys stay as the others go: those of threads `but`, and with `his` every one of his own presses (what another's write took goes). */
export interface GreysStay { but: ReadonlySet<string>; his: boolean }
interface Greys { /** It holds a grey it can let go. */ any: (stay: GreysStay) => boolean; letGo: (stay: GreysStay) => void }
/** `of` lets go of its greys as he leaves the page. The returned undo ends that. */
export function greysTillHeLeaves(of: Greys): () => void {
  listen(document.querySelector('.main-page-wrapper'));
  greys.add(of);
  return () => { greys.delete(of); unlisten(); };
}

/** One thing that may stand still, and the place it stands at. `id`: the thread of a card, which may be drawn anew as its one line. */
interface Hold { el: HTMLElement; at: Place; id?: string | undefined; /** His field: the card it is in and its words, by which it is found drawn anew. */ field?: { of: string; words: string }; /** The group it stood in: gone to another one, its place is no more. */ group?: string | undefined }
const groupOf = (el: Element): string | undefined => el.closest<HTMLElement>('[data-testid="org-thread-group"]')?.dataset.group;
/** Answers and decisions he has not dealt with, and Requests that hold one: no fold takes them. */
const STANDS = '.org-thread-boxes > li, .org-request-response[data-needs-him], [data-decision-box]';

/** Whether `box` holds the row `field` is in at the bottom of its view now: a row that may be, at its own place in its card, moves with it. */
const pinnedNow = (box: HTMLElement | null, field: Element, card: Element): boolean => { const pin = pinOf(field, card); return !!pin && (!box || atPin(box, pin)); };
/** His fields with words not sent in a card. */
const fieldsOf = (card: Element): HTMLTextAreaElement[] => [...card.querySelectorAll('textarea')].filter((f) => !!f.value.trim());
/**
 * What to hold in `box`, best first: a field with words of his in what he read, or nearer the middle than that, else right after it (what is over it in its own
 * message may be drawn again as he comes back: 2026-12-30, held by that message it stood 163 px lower), but one pinned to the view's bottom, then what he read nearest the middle of his view that no fold takes, then a card whose head he sees. With
 * none of those what filled his view folds, and its place is gone: the nearest of that card that stands, then its line, come into his view.
 */
function toHold(box: HTMLElement | null): Hold[] {
  const view = (box ?? document.documentElement).getBoundingClientRect(), mid = (view.top + view.bottom) / 2, low = view.top + (view.bottom - view.top) * 0.4;
  const off = (r: DOMRect) => (r.top > mid ? r.top - mid : Math.max(0, mid - r.bottom)), sees = (r: DOMRect) => r.height > 0 && r.bottom > view.top && r.top < view.bottom;
  const cards = [...(box ?? document).querySelectorAll<HTMLElement>(CARDS)].map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ r }) => sees(r)).sort((a, b) => off(a.r) - off(b.r));
  const rows = cards.flatMap(({ el }) => [...el.querySelectorAll<HTMLElement>(STANDS)].filter((x) => (x.matches('li') ? standsAsHeFolds(x) : true))).map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ r }) => r.height > 0);
  const fields = cards.flatMap(({ el }) => fieldsOf(el).map((f) => ({ el: f, r: f.getBoundingClientRect(), of: el.dataset.threadId ?? '', card: el }))).filter(({ el, r, card }) => sees(r) && !pinnedNow(box, el, card)).sort((a, b) => off(a.r) - off(b.r));
  // Of two as near, the smaller: more of its card may fold over it inside the larger.
  const near = rows.filter(({ r }) => sees(r)).sort((a, b) => off(a.r) - off(b.r) || a.r.height - b.r.height), heads = cards.filter(({ r }) => r.top >= view.top), over = cards[0];
  const beside = over ? rows.filter(({ el, r }) => !sees(r) && over.el.contains(el)).sort((a, b) => off(a.r) - off(b.r)).slice(0, 2) : [];
  const hold = ({ el, r }: { el: HTMLElement; r: DOMRect }, top = r.top): Hold => ({ el, at: placeInList(el, top), ...(el.matches(CARDS) ? { id: el.dataset.threadId, group: groupOf(el) } : {}) });
  const at = near[0], mine = fields[0], his = mine ? [{ ...hold(mine), field: { of: mine.of, words: mine.el.value } }] : [];
  // Right after what he read nearest the middle, else first: that may fold, and another message held then would take his field along by what folds between them.
  const first = at && mine && !at.el.contains(mine.el) && off(at.r) <= off(mine.r) ? 1 : 0, read = near.slice(0, 6).map((x) => hold(x));
  return [...read.slice(0, first), ...his, ...read.slice(first), ...heads.slice(0, 2).map((x) => hold(x)), ...beside.map((x) => hold(x, Math.min(Math.max(x.r.top, view.top + 8), low))), ...(over ? [hold(over, view.top + 8)] : [])];
}

type Held = ReadonlyMap<HTMLElement | null, readonly Hold[]>;
const NONE: GreysStay = { but: new Set(), his: false };
/** Folds what `of` says of the cards, and lets the greys go but those that `stay`. `stood`: the places to hold, read before the page drew something new. */
function leave(of: (el: HTMLElement) => boolean, stay = NONE, stood?: Held): Held | null {
  const held = new Map<HTMLElement | null, readonly Hold[]>(stood), go: Leaving[] = [], greyed = [...greys].filter((x) => x.any(stay));
  // Every place is read before the first of them folds.
  for (const [x, el] of folds) {
    if (!of(el) || !el.getClientRects().length) continue;
    const ends = x.ends();
    if (!greyed.length && !ends) continue;
    const box = scrollerOf(el);
    if (!held.has(box)) held.set(box, toHold(box));
    if (ends) go.push(x);
  }
  if (!go.length && !greyed.length) return null;
  // Drawn now, not a moment later: he may be back by then, and it would move under his eyes.
  flushSync(() => { for (const x of greyed) x.letGo(stay); for (const x of go) x.fold(); });
  return held;
}

/** One write of the scroll for all that folded, then the list's keeper goes on from there: each card writing for itself beside the keeper would add up and take him far down. */
function stand(held: Held): void {
  for (const [box, all] of held) {
    for (const h of all) {
      const id = h.id ?? h.field?.of, card = h.el.isConnected || !id ? null : (box ?? document).querySelector<HTMLElement>(`:is(${CARDS})[data-thread-id="${CSS.escape(id)}"]`);
      const el = h.el.isConnected ? h.el : h.field && card ? fieldsOf(card).find((f) => f.value === h.field!.words) : card;
      if (!el || (h.field && !el.getClientRects().length) || (h.id && groupOf(el) !== h.group)) continue;
      keepAt(el, h.at);
      // Pinned as it was measured, it is at its own place now: from there.
      if (h.field) keepAt(el, h.at);
      if (box) holdInBox(box, { el });
      break;
    }
  }
}

/** An answer drawn this soon after he is back catches the page up; one that comes later finds him reading, and folds nothing (ms). */
const CATCH_UP_MS = 2_000;
/** He came back at `at`, having left at `left`: the node lists read since, and the cards he pressed or typed in since, which are in his hands. */
let back: { left: number; at: number; read: Set<string>; touched: Set<Element> } | null = null;
const touches = (e: Event): void => { const card = (e.target as Element | null)?.closest?.(CARDS); if (card) back?.touched.add(card); };
const TOUCHES = ['pointerdown', 'keydown', 'click'] as const;
let gone = false, left = 0;
const hidden = (): void => {
  const was = gone;
  gone = document.visibilityState === 'hidden';
  if (gone && !was) left = Date.now();
  if (gone || was) for (const kind of TOUCHES) document[!gone && (folds.size || greys.size) ? 'addEventListener' : 'removeEventListener'](kind, touches, true);
  back = was && !gone ? { left, at: Date.now(), read: new Set(), touched: new Set() } : gone ? null : back;
  const held = gone || was ? leave(() => true) : null;
  if (held) stand(held);
};

/**
 * An answer for the threads of `node`, asked for at `asked`, is about to be drawn. The first one since he is back says what was handled
 * while he was away: that folds in the same frame, before he sees it stand open. A later one, or a slow one,
 * tells him something while he looks, and folds nothing; nor does a card fold that he pressed or typed in since he is back.
 */
export function foldsWithFirstRead(node: string, asked: number): void {
  const now = back;
  // One asked for before he left says nothing of the time he was away: the next one does.
  if (!now || gone || asked < now.left || now.read.has(node)) return;
  now.read.add(node);
  if (Date.now() > now.at + CATCH_UP_MS) return;
  const stood = new Map<HTMLElement | null, readonly Hold[]>();
  for (const el of new Set(folds.values())) { const box = el.getClientRects().length ? scrollerOf(el) : undefined; if (box !== undefined && !stood.has(box)) stood.set(box, toHold(box)); }
  // After the store took it, before React would draw it on its own.
  queueMicrotask(() => {
    if (back !== now) return;
    flushSync(() => {});
    // By its thread too: the read may have drawn the card anew. A list (the Time view) is in his hands with any card of it.
    const touched = [...now.touched], but = new Set(touched.flatMap((x) => (x as HTMLElement).dataset.threadId ?? []));
    const held = leave((el) => !touched.some((x) => el.contains(x)) && !but.has(el.dataset.threadId ?? ''), { but, his: true }, stood);
    if (held) stand(held);
  });
}

/** Hears him leave, for whatever goes then: the window or tab hidden, and `home` behind another page. Before the first of them is kept. */
function listen(home: Element | null): void {
  if (!folds.size && !greys.size) document.addEventListener('visibilitychange', hidden);
  // Home behind another page: its class says so. Its layout is skipped meanwhile and no keeper reads it, so what he read is put back as it shows, before that frame is drawn.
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
}
/** After the last of them is gone. */
function unlisten(): void { if (!folds.size && !greys.size) document.removeEventListener('visibilitychange', hidden); }

/** Folds what is done with in `el`, a card or a list, as he leaves the page it is on. The returned undo ends that. */
export function onLeaving(el: HTMLElement, x: Leaving): () => void {
  listen(el.closest('.main-page-wrapper'));
  folds.set(x, el);
  return () => { folds.delete(x); unlisten(); };
}
