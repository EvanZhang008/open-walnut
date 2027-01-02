/**
 * Whether an answer has been on his screen on the page he has open: THE one judge of it, for every drawing of a thread's card. An
 * answer he has not had there is read by no press that reads several ("Acknowledge all 2", "Acknowledge 3 requests", Enter); its own
 * Acknowledge reads it, and once a line of it has been in his sight it counts like the others. One that came while he reads another
 * and one that stood under the view from the start are the same case.
 *
 * How to use it:
 *  - what draws one answer calls `useHadOnScreen` with the element of that answer;
 *  - what reads several asks `useUnopened` (long-answer.ts) and leaves out each answer in it: one set for these and for the long
 *    answers he has not opened. The count such a key says is of the same list (tests/web/reads-several-guard.test.ts);
 *  - what draws a card holds the set: `useLongAnswers`, given on by `LongAnswersOf`, around its answers and its keys;
 *  - his reply and his pick read what stood before them in their Request (src/core/org/request-replied.ts), less `notHad`: words-begun.ts
 *    and box-reply-ref.ts put these in what the send says, so the page and the server leave the same ones unread;
 *  - a click or a key in a chat marks its task read (SessionPanel.tsx), but not while a card of it stands unread under his view (`unseenBelow`);
 *  - `NewsKey` (thread-light-news.tsx) in the card's head says how many of them came since the card was drawn, and goes to them.
 *
 * One observer for the page, and an entry only for an answer that is his to read and was not in sight as it was drawn. What the page
 * draws over an answer (a pinned name, a row of keys) is no sight of it, so one that comes in under such a row is looked at again as
 * he scrolls, till a line of it stands clear.
 */
import { useContext, useLayoutEffect, useRef, type RefObject } from 'react';
import type { OrgThread } from '@/api/org-threads';
import { whenPressServed } from '@/utils/press-served';
import { scrollBoxOf } from '@/utils/scroll-box';
import { asksNow } from '../../../../src/core/org/kept-served';
import { replyBox, type ThreadReply } from '../../../../src/core/org/thread-requests';
import { LongAnswersOf } from './long-answer';

/** Written on an answer he has not had in sight. */
export const UNSEEN = 'data-not-on-screen';
/** The answer (or the box) the key `key` stands in is one of them. */
export const isUnseen = (key: Element): boolean => !!key.closest(`[${UNSEEN}]`);
/** Written on a Request while its one Acknowledge for several answers is not drawn only because too few of them have been on his screen (RequestCard.tsx). */
export const KEY_WAITS = 'data-key-waits';

/** Its own rows of keys: pinned to the end of the view while the words are further down. */
const KEY_ROWS = '.org-request-foot, .org-thread-entry-meta';
/** Where its words stand: the room round them is no sight of them. */
const WORDS = '.org-request-words, .org-thread-decision-question, .org-thread-compact-words, .chat-thread-card-words';
/** This much of them at least, in px: a line. */
const LINE = 20;
/** At most so many places of a view are looked at. */
const LOOKS = 24;
/**
 * And for `ms`: what a list draws on its way to his place, or goes by in one turn of the wheel, he has not had. While he scrolls it is looked at once in
 * `every` ms, and once after the last turn: each look asks the browser what is drawn at a place, dear on every frame, and none counts before `ms`.
 */
export const SIGHT = { ms: 250, every: 100 };

/** Where the page can tell what is in sight. */
const canTell = (): boolean => typeof document !== 'undefined' && typeof document.elementsFromPoint === 'function' && typeof IntersectionObserver !== 'undefined';

/** In a view that may open in the middle of an answer (the Card view, at a thread's question) its last lines are no sight of it: its beginning is. */
const FROM_START = '[data-from-start]';
/** Where the view of `box` ends for him: a chat runs on behind its glass message box, and what stands there he has not had (session-scroll-glass.css). */
const viewEnd = (box: HTMLElement | null): number => Math.min((box?.getBoundingClientRect().bottom ?? window.innerHeight) - ((box && parseFloat(getComputedStyle(box).getPropertyValue?.('--sp-composer-h'))) || 0), window.innerHeight);

/** A line of the words of `el` is in the view now, and not under a row of the list that is drawn over it. */
export function onScreen(el: HTMLElement): boolean {
  if (document.visibilityState === 'hidden') return false;
  const said = [...el.querySelectorAll<HTMLElement>(WORDS)].find((x) => x.getBoundingClientRect().height > 0) ?? el;
  const r = said.getBoundingClientRect(), box = scrollBoxOf(el), view = box?.getBoundingClientRect();
  const top = Math.max(r.top, view?.top ?? 0, 0), bottom = Math.min(r.bottom, viewEnd(box));
  if (r.width <= 0 || r.height <= 0 || bottom - top < Math.min(LINE, r.height)) return false;
  const x = Math.min(Math.max((r.left + r.right) / 2, 0), window.innerWidth - 1), half = Math.min(LINE, bottom - top) / 2;
  // Line by line from the middle out, for in a short view the pinned names and rows leave a strip anywhere; no more than LOOKS of them.
  const mid = (top + bottom) / 2, step = Math.max(LINE, (bottom - top) / LOOKS), far = (bottom - top) / 2 - half;
  const clear = (y: number): boolean => {
    // A menu or a window over the list is not of it, and is looked through.
    const at = document.elementsFromPoint(x, y).find((n) => (box ? box.contains(n) : n.contains(el) || el.contains(n)));
    return !!at && el.contains(at) && !at.closest(KEY_ROWS);
  };
  if (el.closest(FROM_START)) return r.top >= (view?.top ?? 0) - 4 && clear(top + half);
  if (clear(mid)) return true;
  for (let off = step; off < far; off += step) if (clear(mid - off) || clear(mid + off)) return true;
  return far > 0 && (clear(top + half) || clear(bottom - half));
}

/** What puts a question to him, with choices of its own. */
const ASKS = '[data-each="decide"], [data-decision-box]';
/**
 * Words in `body` said after `from` have not been on his screen, nor stand there at this press; so too where none of them is drawn. For the
 * Card view, whose card he is on may get more (OneCardView.tsx). `option`: the one he presses. Another question with choices of its own
 * says nothing of what he picks here, so it is left out: it waits on, unread, where it stands.
 */
export function newsUnseen(body: Element, from: string, option?: Element): boolean {
  const all = [...body.querySelectorAll<HTMLElement>('[data-said-at]')].filter((el) => el.dataset.saidAt! > from);
  return !all.length || all.some((el) => el.hasAttribute(UNSEEN) && !(option && el.matches(ASKS) && !el.contains(option)) && !onScreen(el));
}

/** One answer as it is drawn, or a card of the chat, which may hold several (`ids`). `also`: what else its words say, drawn nowhere else, each by its own time where it has one. `at`: when it was said. */
export interface Drawn { thread: string; ids: ReadonlyArray<string | undefined>; also?: ReadonlyArray<string | { id: string; at: string }>; at: string | undefined; decides?: boolean }
interface Watch extends Drawn { seen: () => void; /** It is drawn, and out of his sight. */ missed: () => void }
/**
 * The answers he has had in sight, on this page, by `thread\nanswer`: drawn again in another view, one is still one he has had. A
 * box takes later words in the same name, and an answer that says more keeps its id and is of the time it grew: up to when he has had it.
 */
const had = new Map<string, readonly string[]>();
const hadAt = (thread: string, id: string): readonly string[] => had.get(`${thread}\n${id}`) ?? [];
/** A name that stands for whichever answer its box draws (his message, the first post, the summary), not for one answer: it is had at the time that one was said, and says nothing of the others kept there. */
const isPlace = (id: string): boolean => id === 'opener' || id === 'description' || id.startsWith('tm-');
const isHad = (thread: string, id: string, at = ''): boolean => hadAt(thread, id).some((to) => (isPlace(id) ? at === to : at <= to));
const hasAll = (x: Drawn): boolean => x.ids.every((id) => !id || isHad(x.thread, id, x.at));
/** Each answer `x` draws, by its name and its time. */
const namesOf = (x: Drawn): Array<{ id: string; at: string }> => [...x.ids, ...(x.also ?? [])].flatMap((n) => (!n ? [] : typeof n === 'string' ? [{ id: n, at: x.at ?? '' }] : [n]));
function nowHad(x: Drawn): void { for (const { id, at } of namesOf(x)) if (!isHad(x.thread, id, at)) had.set(`${x.thread}\n${id}`, [...hadAt(x.thread, id), at]); }
const watched = new Map<HTMLElement, Watch>();
/** Those in the view that no clear line was seen of yet. */
const near = new Set<HTMLElement>();
let io: IntersectionObserver | null = null;

/** Those in sight now, had once they have been so for SIGHT.ms. */
const sighted = new Set<HTMLElement>();
let timer: ReturnType<typeof setTimeout> | undefined;
function look(): void {
  for (const el of [...near]) if (watched.has(el) && onScreen(el)) sighted.add(el); else { sighted.delete(el); watched.get(el)?.missed(); }
  stays();
}
let lookedAt = -Infinity, later: ReturnType<typeof setTimeout> | undefined;
function lookNow(): void { clearTimeout(later); later = undefined; lookedAt = performance.now(); look(); }
/** A look now, or the one that is due; whether it was now. */
function lookSoon(): boolean {
  const left = SIGHT.every - (performance.now() - lookedAt);
  if (left <= 0) { lookNow(); return true; }
  later ??= setTimeout(lookNow, left);
  return false;
}
function stays(): void {
  if (timer !== undefined || !sighted.size) return;
  const those = [...sighted];
  // It reads where they stand, so it waits for a press being served: what he pressed for is drawn first.
  timer = setTimeout(() => whenPressServed('answers in sight', stays, () => {
    timer = undefined;
    for (const el of those) if (sighted.delete(el) && watched.has(el)) { if (onScreen(el)) sawIt(watched.get(el)!); else watched.get(el)!.missed(); }
    stays();
  }), SIGHT.ms);
}
function hears(on: boolean): void {
  const turn = on ? document.addEventListener : document.removeEventListener;
  turn.call(document, 'scroll', lookSoon, { capture: true, passive: true } as AddEventListenerOptions);
  turn.call(document, 'visibilitychange', lookNow);
}
function setNear(el: HTMLElement, is: boolean): void {
  const was = near.size;
  if (is) near.add(el); else { near.delete(el); sighted.delete(el); }
  if (!was !== !near.size) hears(near.size > 0);
}
/** He has it now: on every card that draws it. */
function sawIt(x: Drawn): void {
  nowHad(x);
  for (const w of [...watched.values()]) if (w.thread === x.thread && hasAll(w)) w.seen();
}
/** At his press what of `body` stands in sight is before him, however short it has been there; `brought`: this one, which his press puts there. */
export function hadAtPress(body: Element, brought?: Element | null): void {
  for (const [el, w] of [...watched]) if (el === brought || (body.contains(el) && onScreen(el))) sawIt(w);
}
function watch(el: HTMLElement, w: Watch): () => void {
  io ??= new IntersectionObserver((all) => {
    const here = all.map((x) => x.target as HTMLElement).filter((el) => watched.has(el));
    for (const x of all) if (watched.has(x.target as HTMLElement)) setNear(x.target as HTMLElement, x.isIntersecting);
    const looked = lookSoon();
    // One in the view that is not looked at yet is left to the look that is due.
    for (const el of here) if (!sighted.has(el) && (looked || !near.has(el))) watched.get(el)?.missed();
  }, { threshold: [0, 0.5, 1] });
  watched.set(el, w);
  io.observe(el);
  return () => { if (watched.get(el) !== w) return; watched.delete(el); io?.unobserve(el); setNear(el, false); sighted.delete(el); };
}

/**
 * An answer to read stands in `box`, drawn, under the end of its view, and has not been on his screen: a press higher up reads none of it, so what
 * says a new one is there (the chat's "not read yet") stays. One above his place is older than what he reads, and says nothing here.
 */
export function unseenBelow(box: Element | null): boolean {
  if (!box || !canTell()) return false;
  for (const [el, w] of watched) {
    if (!box.contains(el) || hasAll(w)) continue;
    if (el.getBoundingClientRect().bottom > viewEnd(scrollBoxOf(el)) && !onScreen(el)) return true;
  }
  return false;
}

/**
 * For one press of his: every answer of `thread` still unread stays so, had or not (he changes a pick on a card that stayed for that answer).
 * Till his next press, or for KEEP_MS: a pick is sent once its mark is painted. null: the press is no such one.
 */
export function keepUnread(thread: string | null): void {
  clearTimeout(keepEnds);
  keeps = thread;
  if (thread) keepEnds = setTimeout(() => { keeps = null; }, KEEP_MS);
}
const KEEP_MS = 1_000;
let keepEnds: ReturnType<typeof setTimeout> | undefined;
let keeps: string | null = null;

/**
 * The unread answers of `t`, and the questions it asks, that he has not had on his screen, by id: those in sight nowhere yet, and those
 * drawn nowhere, whatever drew the card he presses on: one that counts them in a line, or shows the newest alone, says nothing of the
 * rest, and that is no sight of them. So what draws an answer says it is drawn (`useHadOnScreen`), else his pick leaves it unread. A
 * box named by its place draws one answer there, the one said at its time. A page that cannot tell names none.
 */
export function notHad(t: Pick<OrgThread, 'id' | 'opener' | 'messages' | 'askId' | 'state'>): string[] {
  if (!canTell()) return [];
  // At his press what stands in sight is before him, however short it has been there.
  const waits = [...watched].flatMap(([el, w]) => (w.thread === t.id && !hasAll(w) ? [{ w, here: onScreen(el) }] : [])), post = t.opener as Host | undefined;
  return [post, ...(t.messages as readonly Host[])].flatMap((m) => (m?.replies ?? []).flatMap((r) => {
    const id = r.id ?? (r.from === 'opener' ? post?.id : undefined);
    if (!id || r.acted) return [];
    if (keeps === t.id && r.kind !== 'ask') return [id];
    // A question never goes by its message's box: another stands there beside it.
    const places = r.kind === 'ask' ? [] : [...(m === post ? ['opener'] : m!.id ? [m!.id] : []), ...(r.from === 'summary' ? ['description'] : [])];
    const own = [id, ...(m!.req !== undefined ? [replyBox({ req: m!.req, node: m!.reqNode, name: r.name })] : [])];
    const its = waits.filter(({ w }) => namesOf(w).some((n) => own.includes(n.id) || (n.at === r.at && places.includes(n.id))));
    if (its.some((x) => x.here) || [...own, ...places].some((n) => isHad(t.id, n, r.at))) return [];
    // A question a later asking took the place of is drawn nowhere: it goes with that one.
    return its.length || r.kind !== 'ask' || asksNow(r as ThreadReply, m!.replies as ThreadReply[], t) ? [id] : [];
  }));
}
type Reply = { id?: string; name: string; at: string; from?: string; kind?: string; askId?: string | null; acted?: unknown };
type Host = { id?: string; req?: number; reqNode?: string; replies?: readonly Reply[] };

const PRESSES = ['pointerdown', 'click', 'keydown'] as const;
/** `ref` draws `x` (see the header); null: nothing for him to read or decide. Known before the card is painted, so no key says a number it takes back. */
export function useHadOnScreen(ref: RefObject<HTMLElement | null>, x: Drawn | null): void {
  const of = useContext(LongAnswersOf), last = useRef(x), key = x && x.ids.some(Boolean) ? [x.thread, x.at ?? '', !!x.decides, ...x.ids.filter(Boolean), ...(x.also ?? []).map((n) => (typeof n === 'string' ? n : `${n.id} ${n.at}`))].join('\n') : null;
  last.current = x;
  useLayoutEffect(() => {
    const el = ref.current, now = last.current;
    if (!key || !now || !el || !canTell()) return undefined;
    if (hasAll(now)) { nowHad(now); return undefined; }
    // This look says only whether its keys leave it out as the card is first painted: the list may still put him back where he was. That he has
    // had it is said by what was painted.
    let off: Array<() => void> | null = null;
    const missed = (): void => {
      if (off) return;
      el.toggleAttribute(UNSEEN, true);
      // A card of the chat has no key that reads several, so nothing there holds the set.
      off = of ? now.ids.flatMap((id) => (id ? [of.notSeen(id, { el, at: now.at, decides: !!now.decides })] : [])) : [];
    };
    const end = (): void => { stop(); for (const fn of off ?? []) fn(); off = null; el.toggleAttribute(UNSEEN, false); for (const x of PRESSES) el.removeEventListener(x, pressed, true); };
    // What he presses in, or writes in, stands before him; not by its row of keys, which is pinned in sight while the words are further down.
    const pressed = (e: Event): void => { if (!(e.target as Element | null)?.closest?.(KEY_ROWS)) sawIt(now); };
    const stop = watch(el, { ...now, seen: end, missed });
    for (const x of PRESSES) el.addEventListener(x, pressed, true);
    if (!onScreen(el)) missed();
    return end;
  }, [of, key, ref]);
}
