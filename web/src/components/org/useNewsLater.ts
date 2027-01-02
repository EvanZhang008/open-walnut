/**
 * When an answer that came waits behind "1 new" (news-later.ts holds the rule): only on a lighter card he has in sight, the page in
 * view. Each card with a head for the key tells its place here (NewsKey, thread-light-news.tsx), so one that is folded, a bounded one
 * and one not drawn yet have none, and draw all there is. Three things let go of it: the key, the card out of his sight, the page
 * out of his view; then the card grows where he does not see it, and the list's keeper holds the rest (useScrollAnchor).
 *
 * Every place that draws a card's boxes takes its thread through here, after useReplacedLater: ThreadItem (the pop-out card too),
 * ConversationList. There an item is one Request, so what comes for another one of its thread waits for that one alone.
 */
import { createContext, useContext, useEffect, useLayoutEffect, useMemo, useReducer, useRef, useSyncExternalStore, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { seenFrom } from '@open-walnut/thread-view';
import { RouteShownSignalContext } from '@/contexts/RouteShownContext';
import { serverNow } from '@/hooks/useHostStatus';
import { viewOf } from '@/utils/clip-ancestors';
import { scrollBoxOf } from '@/utils/open-at-newest';
import { replyBox } from '../../../../src/core/org/thread-requests';
import type { LiveFor } from './card-stream';
import { NO_LONGER_ASKED } from './decision-ended';
import { pinEnd, pinnedOf } from './keys-below';
import { useCame } from './long-answer';
import { ANY, POST, drawnOf, knownOf, readOn, showWaits, type Known, type Waits } from './news-later';
import { HEAD_GAP, bringUnderBar, headRoomOf, listBarOf, shownUnderBar } from './thread-focus';
import { boxesIn, type Conversation } from './thread-time-model';

/** Where one drawn card stands. `ids`: the messages of his it draws; none: it is the whole card. */
interface Spot { el: Element; ids: ReadonlySet<string> | null }
const draws = (s: Spot, w: Pick<Waits, 'on'>): boolean => !s.ids || s.ids.has(w.on);
/** The page is in his view, and some of `el` is. */
function inSight(el: Element): boolean {
  if (document.visibilityState !== 'visible' || !el.isConnected || !el.getClientRects().length) return false;
  const r = el.getBoundingClientRect(), view = viewOf(el);
  return r.bottom > view.top + 1 && r.top < view.bottom - 1;
}

/** The list `card` is in: what its bar is a part of. */
function listOf(card: Element): Element {
  for (let el = card.parentElement; el; el = el.parentElement) if (listBarOf(el)) return el;
  return card.parentElement ?? card;
}

/** What the threads of one list hold back. */
export class NewsLater {
  private readonly had = new Map<string, Known>();
  private readonly spots = new Map<string, Set<Spot>>();
  private readonly told = new Set<() => void>();
  /** The cards that show the words of an answer as it is written: he has it already when it is stored. */
  readonly writing = new Set<string>();
  /** When he came to this page, last (ms, the server's clock). A page at rest reads its threads as it is shown again: what was stored before that is none that came while he looked. */
  private since = serverNow();
  readonly cameBack = (): void => { this.since = serverNow(); };
  /** Draws the list again. */
  again: () => void = () => {};
  readonly on = (fn: () => void): (() => void) => { this.told.add(fn); return () => { this.told.delete(fn); }; };
  private readonly tell = (): void => { for (const fn of [...this.told]) fn(); };

  /** `t` as its card draws it. */
  read(t: OrgThread): OrgThread {
    const had = this.had.get(t.id);
    if (!had) { this.had.set(t.id, knownOf(t)); return t; }
    readOn(had, t, (on, filedAt) => !(Date.parse(filedAt) <= this.since) && !this.writing.has(t.id) && this.sees(t.id, on));
    return drawnOf(had);
  }
  /** He has the card of `thread` in sight, where it draws message `on`; left out: any of it. */
  sees(thread: string, on?: string): boolean { return [...(this.spots.get(thread) ?? [])].some((s) => (on === undefined || draws(s, { on })) && inSight(s.el)); }
  at(thread: string, spot: Spot): () => void {
    const all = this.spots.get(thread) ?? new Set<Spot>();
    this.spots.set(thread, all.add(spot));
    return () => { all.delete(spot); };
  }
  waits(thread: string, spot: Pick<Spot, 'ids'> | null): Waits[] { return [...(this.had.get(thread)?.waits.values() ?? [])].filter((w) => !spot || draws(spot as Spot, w)); }
  /** The names the page draws those answers by: each its own, and in a numbered Request that of its box there (had-on-screen.ts). */
  namesOf(thread: string, of: readonly Waits[]): ReadonlySet<string> {
    const row = this.had.get(thread)?.row, ids = new Set(of.map((w) => w.reply.id)), all = (row ? [row.opener, ...row.messages] : []) as ReadonlyArray<{ req?: number; reqNode?: string; replies?: ReadonlyArray<{ id?: string; name: string }> } | undefined>;
    return new Set(all.flatMap((m) => (m?.replies ?? []).flatMap((r) => (!r.id || !ids.has(r.id) ? [] : [r.id, ...(m!.req !== undefined ? [replyBox({ req: m!.req, node: m!.reqNode, name: r.name })] : [])]))));
  }
  over(thread: string): ReadonlySet<string> | undefined { return this.had.get(thread)?.over; }
  /** Shows what waits for the card at `spot`. */
  show(thread: string, spot: Pick<Spot, 'ids'>): boolean {
    const had = this.had.get(thread), any = !!had && showWaits(had, (w) => draws(spot as Spot, w));
    if (any) { this.again(); this.tell(); }
    return any;
  }
  /** Lets go of all he does not see now. */
  letGo(): void {
    let any = false;
    for (const [id, had] of this.had) {
      if (!had.waits.size) continue;
      const seen = [...(this.spots.get(id) ?? [])].filter((s) => inSight(s.el));
      if (showWaits(had, (w) => !seen.some((s) => draws(s, w)))) any = true;
    }
    if (any) { this.again(); this.tell(); }
  }
  /** The cards something waits for. */
  watched(): Element[] { return [...this.had].flatMap(([id, had]) => (had.waits.size ? [...(this.spots.get(id) ?? [])].map((s) => s.el) : [])); }
}
export const NewsLaterOf = createContext<NewsLater | null>(null);

/** `threads` as their cards draw them, and what holds the rest. Off: the threads, and none. */
export function useNewsLaterIn(threads: readonly OrgThread[], on: boolean): { threads: readonly OrgThread[]; news: NewsLater | null } {
  const ref = useRef<NewsLater | null>(null), [turn, again] = useReducer((n: number) => n + 1, 0);
  if (!on) ref.current = null; else ref.current ??= new NewsLater();
  const news = ref.current;
  if (news) news.again = again;
  const made = useMemo(() => {
    if (!news) return threads;
    const all = threads.map((t) => news.read(t));
    return all.every((t, i) => t === threads[i]) ? threads : all;
  }, [threads, news, turn]); // eslint-disable-line react-hooks/exhaustive-deps -- `turn`: what waits changed
  // He comes to the page: its tab in front again, or its route.
  const route = useContext(RouteShownSignalContext);
  useEffect(() => {
    if (!news) return undefined;
    const shown = () => { if (document.visibilityState === 'visible') news.cameBack(); };
    document.addEventListener('visibilitychange', shown);
    const off = route?.watch((on) => { if (on) news.cameBack(); });
    return () => { document.removeEventListener('visibilitychange', shown); off?.(); };
  }, [news, route]);
  // Out of his sight it waits no more.
  useEffect(() => {
    const cards = news?.watched() ?? [];
    if (!news || !cards.length) return undefined;
    const look = () => news.letGo();
    const io = typeof IntersectionObserver === 'undefined' ? null : new IntersectionObserver((all) => { if (all.some((x) => !x.isIntersecting)) look(); });
    for (const el of cards) io?.observe(el);
    document.addEventListener('visibilitychange', look);
    return () => { io?.disconnect(); document.removeEventListener('visibilitychange', look); };
  }, [news, made]);
  // A card folded, or gone from the page, has no place any more.
  useLayoutEffect(() => { news?.letGo(); });
  return { threads: made, news };
}
/** One card of them. */
export function useNewsLater(t: OrgThread, on: boolean): { t: OrgThread; news: NewsLater | null } {
  const { threads, news } = useNewsLaterIn(useMemo(() => [t], [t]), on);
  return { t: threads[0]!, news };
}

export interface CardNews { n: number; decide: number; his: number; /** What of it is drawn nowhere yet, his to read or decide (HOLDS, thread-light-news.tsx). */ behind: { decide: number; his: number }; show: () => void; /** The first of it that is drawn. */ drawn: () => HTMLElement | null }
const QUIET = '0 0 0 0', none = (): (() => void) => () => {};
/** How many answers wait for the card `thread` here, how many of them ask him to decide, and how many decisions it draws those took the place of. `ids`: only those under these messages. */
export function useWaiting(thread: string, ids: ReadonlySet<string> | null = null): { n: number; decide: number; over: number; /** Those his to read or decide: what an Acknowledge leaves unread, and what a dot says. */ his: number } {
  const news = useContext(NewsLaterOf);
  const says = useSyncExternalStore(news?.on ?? none, () => { if (!news) return QUIET; const w = news.waits(thread, { ids }); return [w.length, w.filter((x) => x.decides).length, [...(news.over(thread) ?? [])].filter((x) => x !== ANY).length, w.filter((x) => x.his).length].join(' '); });
  const [n = 0, decide = 0, over = 0, his = 0] = says.split(' ').map(Number);
  return { n, decide, over, his };
}
/** What a decision drawn here, put to him at `at`, says once it asks him no more, for what came took its place or took it back; null: it asks him. */
export function useAskedAgain(thread: string, at: string | null | undefined): string | null {
  const news = useContext(NewsLaterOf);
  return useSyncExternalStore(news?.on ?? none, () => { const over = news?.over(thread); return over && (over.has(ANY) || (!!at && over.has(at))) ? (news!.waits(thread, null).some((w) => w.decides) ? 'Asked again' : NO_LONGER_ASKED) : null; });
}
/** The words of an answer being written, on a card he looked at before they began: none of them, for they are an answer that comes. Once drawn they are drawn to their end. */
export function useLiveLater(thread: string, live: LiveFor | null): LiveFor | null {
  const news = useContext(NewsLaterOf), drawn = useRef<boolean | null>(null);
  if (!live) drawn.current = null; else drawn.current ??= !news?.sees(thread);
  const shows = !!live && !!drawn.current;
  useEffect(() => { if (!news || !shows) return undefined; news.writing.add(thread); return () => { news.writing.delete(thread); }; }, [news, thread, shows]);
  return shows ? live : null;
}
/** The messages of his an item of By conversation draws. */
export function newsPlaceOf(c: Conversation): ReadonlySet<string> {
  const boxes = boxesIn(c), ids = boxes.flatMap((b) => b.messages.map((m) => m.id));
  return new Set(boxes.some((b) => !b.messages.length && b.kind !== 'decision') || !ids.length ? [...ids, POST] : ids);
}

/** The first of the answers `shown` as `card` draws them: by the reply it is (`says`, their names there), a decision by when it was put to him (several may stand side by side), else the last one the card draws; an answer that names no reply, by its words. */
export function firstShown(card: Element, shown: readonly Waits[], says: ReadonlySet<string>): HTMLElement | null {
  const text = (x: Element) => x.textContent?.replace(/\s+/g, ' ') ?? '';
  const starts = shown.map((w) => w.reply.text.replace(/[*_`#]/g, '').replace(/\s+/g, ' ').trim().slice(0, 24)).filter(Boolean);
  const all = [...card.querySelectorAll<HTMLElement>('.org-request-response')];
  const asks = shown.filter((w) => w.decides), put = new Set(asks.flatMap((w) => [w.reply.at, seenFrom(w.reply)]));
  const decisions = asks.length ? [...card.querySelectorAll<HTMLElement>('.org-thread-box[data-kind="decision"]')] : [];
  return all.find((x) => !!x.dataset.reply && says.has(x.dataset.reply)) ?? decisions.find((x) => put.has(x.dataset.saidAt ?? '')) ?? all.find((x) => starts.some((w) => text(x).includes(w))) ?? decisions.at(-1) ?? null;
}

/** `card` scrolls in a box of its own (the Card view), which the list's bar does not lie over. */
const inOwnBox = (card: HTMLElement): boolean => { const bar = listBarOf(listOf(card)); return !!bar && scrollBoxOf(card)?.contains(bar) === false; };
/** What stays pinned over the answer `el` of `card`, in px from the top of the list, or of that box. */
const pinnedOver = (card: HTMLElement, el: HTMLElement): number => Math.max(inOwnBox(card) ? HEAD_GAP : headRoomOf(listOf(card)), pinnedOf(card).under + 6, pinEnd(el.closest('.is-request')?.querySelector<HTMLElement>('.org-request-title')) + 6);
/** `el` of `card` to where he reads, clear of the names pinned there; `focus`: the key he pressed is gone, so the next Tab goes on from it. */
function bring(card: HTMLElement, el: HTMLElement, focus: boolean, over?: number): void {
  const root = listOf(card);
  if (!shownUnderBar(root, el).top || over) bringUnderBar(root, el, over ?? (inOwnBox(card) ? pinnedOver(card, el) : undefined));
  el.style.scrollMarginTop = '';
  if (focus) { el.tabIndex = -1; el.focus({ preventScroll: true }); }
}

/** The key's own: what waits undrawn, and what is drawn and has not been on his screen (long-answer.ts useCame). `at`, on what stands where the key does, tells the place of the card round it. A press goes to the first; each is counted till he has had it. */
export function useCardNews(thread: string, ids: ReadonlySet<string> | null, at: RefObject<HTMLElement | null>): CardNews {
  const news = useContext(NewsLaterOf), waits = useWaiting(thread, ids), came = useCame(), was = useRef<{ shown: readonly Waits[]; names: ReadonlySet<string>; focus: boolean } | null>(null);
  const cardOf = () => at.current?.closest<HTMLElement>('.thread-light') ?? null;
  const key = ids && [...ids].join(' ');
  useLayoutEffect(() => { const el = cardOf(); return news && el ? news.at(thread, { el, ids }) : undefined; }, [news, thread, key]); // eslint-disable-line react-hooks/exhaustive-deps -- `key` says `ids`
  // Pressed: the first that came is brought to him only where it stands out of his sight.
  useLayoutEffect(() => {
    const had = was.current, card = cardOf();
    if (!had || !card || waits.n) return;
    was.current = null;
    const el = firstShown(card, had.shown, had.names);
    if (!el) return;
    bring(card, el, had.focus);
    at.current?.dispatchEvent(new CustomEvent<HTMLElement>(NEWS_SHOWN, { bubbles: true, detail: el }));
  });
  const show = () => {
    const shown = news?.waits(thread, { ids }) ?? [], drawn = came.of?.came() ?? [], focus = !!at.current?.contains(document.activeElement) || (document.activeElement as HTMLElement | null)?.dataset.testid === NEWS_BAR_KEY;
    if (shown.length) { was.current = { shown, names: news!.namesOf(thread, shown), focus }; news!.show(thread, { ids }); } else {
      const el = drawn[0]?.el, card = el?.closest<HTMLElement>('.org-thread, .thread-time-item');
      if (el && card) bring(card, el, focus, pinnedOver(card, el));
    }
  };
  return { n: waits.n + came.n, decide: waits.decide + came.decide, his: waits.his + came.n, behind: waits, show, drawn: () => came.of?.came()[0]?.el ?? null };
}
/** What waited is drawn: `detail` is the first of it. */
export const NEWS_SHOWN = 'walnut:news-shown';
/** Told as the key of some card says something else than before. */
export const newsHeard = new Set<() => void>();
/** The key of the bar over the list that says it for every card (ThreadLightBar.tsx). */
export const NEWS_BAR_KEY = 'thread-light-new';
