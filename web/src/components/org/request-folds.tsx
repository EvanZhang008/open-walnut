/**
 * What he is done with takes one line where it stands, and only while he is not looking (threads_request_response;
 * 2026-12-24, the user: "this is acknowledged already, why does it not collapse?", "three dots, expand all", and "I
 * switch to another app and back, I want this to be the same"). A Request he is done with, or one still at work with
 * nothing for him, is its title and its status (RequestCard.tsx); messages he handled inside an open one, or updates
 * between Requests, are "Acknowledged · 2"; a decision he answered is its question and his answer (answered-line.ts). Nothing changes place, and what he has not read is never in a line.
 *
 * It folds as the card is drawn, and again (useFoldAway) once the whole card was out of his sight or he comes back from
 * elsewhere in Walnut. Another app is neither. Never while he types, speaks or has words he did not send, and never
 * where the line in front of him would move.
 */
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { STAY_LIVE } from '@/utils/stay-live';
import { holdInBox, keepAt, placeInList, scrollerOf, type Place } from '@/hooks/scroll-jump';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { insideAwayHome } from '@/utils/home-away';
import { STATUS5_WORDS } from '../../../../src/core/org/thread-status5';
import { DONE_OPEN, onClearAll, standsOpen } from './ack-stay-release';
import { drawAnew, drawsOther, foldBoxes, heldNow, type Held } from './drawn-open';
import { MIC_AT_WORK } from './stay-writing';
import { CARDS, heldRows, onLeaving } from './fold-as-he-leaves';
import { holdTall, letLineGo, linesUnder, lineRow, sawTall, tallOf, wrapAnew } from './pinned-line';

interface Line { open: boolean; /** Drawn as a line, and opened. */ opened: boolean; set: (open: boolean) => void }
/** Each line of a card, by its key: whether it is open, and how to turn it. */
interface Lines { note: (key: string, line: Line | null) => void; /** What he turned in the drawing that stands (drawn-open.ts). */ held: Held; /** Whether he opened the line `key`; one that only stands whole since he finished with it is not. */ isOpen: (key: string) => boolean }
const LinesContext = createContext<Lines | null>(null);
/** Expand all, among what he turned: a line drawn since, inside one it opened, opens too. */
const ALL_LINES = '*';
/** Whether he opened the line `key` of the card this is drawn on. */
export const useLineOpen = (): ((key: string) => boolean) => { const lines = useContext(LinesContext); return (key) => !!lines?.isOpen(key); };
const HeldContext = createContext<Held | null>(null);
/** What he turned in the drawing this stands in; another one, nothing of it. */
export function useHeld(): Held { const own = useState(heldNow)[0]; return useContext(HeldContext) ?? own; }
export const LinesProvider = LinesContext.Provider;
/** The drawing's, told as a value of its own: a new drawing draws every line again. */
export const HeldProvider = HeldContext.Provider;

/** What he turned under `key` in this drawing; else `initial`. */
export function useTurned(key: string, initial: boolean, held = useHeld()): [boolean, (open: boolean) => void] { // eslint-disable-line react-hooks/rules-of-hooks -- a default of a hook's own
  const [, again] = useReducer((n: number) => n + 1, 0);
  return [held.turns.get(key) ?? initial, (o) => { held.turns.set(key, o); held.open = true; again(); }];
}

/** Which of the things drawn here stand in a line, by their keys, as this drawing first had each. `drawn`: they were drawn in it before, so one that comes now comes under his eyes. */
export function useInLine(): { held: Held; has: (key: string) => boolean; get: (key: string) => boolean; set: (key: string, line: boolean) => void; drawn: boolean } {
  const held = useHeld(), at = useRef<{ of: Held; was: Map<string, boolean>; drawn: boolean } | null>(null);
  if (at.current?.of !== held) at.current = { of: held, was: new Map(held.again ? held.read : []), drawn: false };
  const here = at.current, { was, drawn } = here;
  here.drawn = true;
  return { held, has: (key) => was.has(key), get: (key) => !!was.get(key), set: (key, line) => { was.set(key, line); held.read.set(key, line); }, drawn };
}

/**
 * A line's own state, told to its card's Expand all. `folded`: it was drawn as a line, so it opens by his press; else he
 * finished with it while he looks, so it stands whole till he folds it. What he chose ends with `on`: news in it starts anew.
 */
export function useLine(key: string, on: boolean, folded = true): [boolean, (open: boolean) => void] {
  const held = useHeld(), [open, setOpen] = useTurned(key, !folded, held);
  useEffect(() => { if (!on) held.turns.delete(key); }, [on, held, key]);
  const lines = useContext(LinesContext);
  const set = useRef(setOpen);
  set.current = setOpen;
  useLayoutEffect(() => {
    if (!on || !lines) return undefined;
    return () => lines.note(key, null);
  }, [lines, key, on]);
  // Told apart from its end: taken out and put back, one he folded after Expand all was new, and opened at once (2026-12-25).
  useLayoutEffect(() => { if (on) lines?.note(key, { open, opened: folded && open, set: (o) => set.current(o) }); }, [lines, key, on, open, folded]);
  return [open, setOpen];
}

/** What a line tells its card. Made here, so it keeps no render of the card alive (useLeanCallback.ts). */
const linesOf = (all: Map<string, Line>, told: () => void, opens: boolean): Lines => {
  const lines: Lines = {
    held: heldNow(),
    isOpen: (key) => !!all.get(key)?.opened && lines.held.turns.get(key) === true,
    note: (key, line) => {
      if (!line) all.delete(key);
      else {
        // One he folded himself since: the lines inside it start folded again. One that came to rest under his eyes on a card that opens its lines stays open.
        if (all.get(key)?.open && !line.open) {
          if (opens && lines.held.turns.get(key) !== false) { all.set(key, line); line.set(true); told(); return; }
          lines.held.turns.delete(ALL_LINES);
          opens = false;
        }
        const joins = !all.has(key);
        all.set(key, line);
        if (joins && (opens || lines.held.turns.get(ALL_LINES)) && !line.open) line.set(true);
      }
      told();
    },
  };
  return lines;
};
/** A card drawn here opens each of its lines as it comes: he came back to it for what they hold (OneCardView.tsx). */
export const OpensLines = createContext(false);

/** The room of that key till it comes: a key too, so it is as tall as the real one on every screen (2026-12-29: 28 px were kept for it, and on a phone it came 44 px tall, under his press). */
export const ALL_SEAT = <button type="button" className="btn btn-sm btn-ghost org-request-all" data-seat="" disabled aria-hidden />;

/** The lines of one card, and the key that turns them all: "Expand all" while one is shut. */
export function useLines(): { value: Lines; key: ReactNode } {
  const all = useRef(new Map<string, Line>());
  const [, told] = useReducer((n: number) => n + 1, 0);
  const opens = useContext(OpensLines), [value] = useState(() => linesOf(all.current, told, opens));
  // The key he presses stays under his pointer: the lines open over it and under it alike (2026-12-25: at 390 px it went 592 px up).
  const at = useRef<{ el: HTMLElement; at: Place } | null>(null);
  useLayoutEffect(() => {
    const key = at.current;
    at.current = null;
    if (key?.el.isConnected) keepAt(key.el, key.at);
  });
  const some = [...all.current.values()];
  const shut = some.some((x) => !x.open);
  return { value, key: some.length > 0 && (
    <button type="button" className="btn btn-sm btn-ghost org-request-all" data-testid="org-request-all" {...STAY_LIVE} onClick={(e) => {
      const el = e.currentTarget, box = scrollerOf(el);
      at.current = { el, at: placeInList(el) };
      if (box) holdInBox(box, { el });
      value.held.turns.set(ALL_LINES, shut);
      some.forEach((x) => x.set(shut));
    }}>{shut ? 'Expand all' : 'Collapse all'}</button>
  ) };
}

/** Something he is done with stands open here while `on`: Clear all has something to fold (ack-stay-release.ts useDoneOpen). */
export function useStandsDone(on: boolean): void { useEffect(() => (on ? standsOpen() : undefined), [on]); }
/** On what he is done with while it stands open (ack-stay-release.ts DONE_OPEN). */
export const doneOpen = (open: boolean): Record<string, string> => (open ? { [DONE_OPEN]: '' } : {});
/** At the end of an open line: the key that folds it says so in a word (2026-12-28, the user: "there should be a button to collapse it back"). */
export const COLLAPSE = <span className="org-request-collapse">Collapse</span>;

/** What he did with one message, as its own word says it, and whether that word is the choice he made on it. `none`: nothing, it asked nothing of him. */
export interface Did { word: string; chose?: boolean; none?: true }

/** Each choice he made among `did`, said in full: folded or not, what he chose stays readable (2026-12-26: "Acknowledged \u00b7 2" stood over "Replied (Chose On Monday)"). */
export const choicesIn = (did: readonly Did[]): string[] => did.filter((x) => x.chose).map((x) => x.word);

/**
 * What a line of what he is done with says, whatever it holds: no count, no kind (2026-12-29, the user, over three dots and "Acknowledged \u00b7 4,
 * 6 updates, 1 of yours": "a bit ugly; an arrow and Acknowledged, can it be that? and why is there update?").
 */
const DONE_WORD = STATUS5_WORDS.acknowledged;

/** What the one line of handled Requests says at its end: the choices he made in them, then that he is through. Pure. */
export const requestsSay = (did: readonly Did[]): string => [...choicesIn(did), STATUS5_WORDS.acknowledged].join(', ');

/** The key of a Request's own line. */
export const requestLine = (thread: string, id: string): string => `thread-request\n${thread}\n${id}`;

/** Which Requests the one line of handled Requests holds; '' for none with a number. Pure. */
export function requestsName(numbers: readonly number[]): string {
  const n = numbers.length, first = numbers[0], last = numbers[n - 1];
  return !n ? '' : n === 1 ? `Request ${first}` : last! - first! === n - 1 ? `Requests ${first} to ${last}` : `${n} requests`;
}

/** The line of handled Requests side by side. They stand after it in the card's own list while it is open, so none is ever made anew as it joins or leaves (drawn-open.ts foldsOf). */
export function RunLine({ id, holds, says, from, within }: { id: string; /** The Requests in it, by what each is known by in the card: a list drawn again finds one he read here (view-place-parts.ts). */ within?: readonly string[] | undefined; /** How many stand behind it. */ holds: number; /** What he chose in them, else which they are. */ says: string; /** The merged threads their messages came from: a jump to one lands on this line (thread-merged-show.ts). */ from?: string | undefined }) {
  const [open, setOpen] = useLine(id, true);
  useStandsDone(open);
  return (
    <li className="org-request-fold" data-testid="org-request-fold" data-merged-from={open ? undefined : from} data-holds={holds} data-within={open ? undefined : within?.join('\n')} data-open={open ? '' : undefined} {...doneOpen(open)}>
      <DisclosureButton expanded={open} block className="org-request-fold-key" data-testid="org-request-read" {...STAY_LIVE} onClick={() => setOpen(!open)} trailing={open ? COLLAPSE : says && <span className="org-request-state">{says}</span>}>
        {DONE_WORD}
      </DisclosureButton>
    </li>
  );
}

/** `data-within` of a line that answers are put away in: each as a list drawn again looks for it (view-place-parts.ts partKey). */
export const repliesWithin = (ids: readonly (string | undefined)[] | undefined): string | undefined => ids?.flatMap((x) => (x ? [`reply:${x}`] : [])).join('\n') || undefined;

/** Messages he handled, side by side: one line, open in place. `answered`: it is one decision, its question and what he answered, that at the line's end till it is open. */
export function RunFold({ id, holds, answered, says, onTurn, replies, children }: { /** The answers in it, by their messages. */ replies?: readonly (string | undefined)[] | undefined; /** What he chose among them, readable though folded. */ says?: string | undefined; /** Told as it opens or shuts, where what stands in it depends on that. */ onTurn?: (() => void) | undefined; answered?: { asked: string; gave: string } | undefined; id: string; /** How many stand behind it. */ holds: number; children: ReactNode }) {
  const [open, setOpen] = useLine(id, true);
  useStandsDone(open);
  const body = useId(), turn = useRef(onTurn), answer = answered?.gave;
  turn.current = onTurn;
  useLayoutEffect(() => turn.current?.(), [open]);
  return (
    <div className="org-request-fold" data-testid="org-request-fold" data-holds={holds} data-within={open ? undefined : repliesWithin(replies)} data-open={open ? '' : undefined} {...doneOpen(open)}>
      <DisclosureButton expanded={open} block className={`org-request-fold-key${answer ? ' is-answered' : ''}`} data-testid="org-request-read" aria-controls={body} {...STAY_LIVE} onClick={() => setOpen(!open)} trailing={open ? COLLAPSE : (answer || says) && <span className="org-request-state">{answer || says}</span>}>
        {answer ? answered!.asked : DONE_WORD}
      </DisclosureButton>
      {open && <div id={body} className="org-request-fold-body">{children}</div>}
    </div>
  );
}

const FIELDS = 'textarea, [contenteditable="true"]';
/** He types or speaks here. Words he left keep the box they are in open, and that alone (thread-box-draft.ts repliesIn). */
export const busy = (card: Element): boolean => (!!document.activeElement?.matches(FIELDS) && card.contains(document.activeElement))
  || speaks(card);
/** What he says goes with its field. */
const speaks = (card: Element | null | undefined): boolean => !!card?.querySelector(MIC_AT_WORK);

/** Folds what `how` says of a card (none: all he is done with); the first of `rows` still there after it is held where it is. `must`: with none left, or none that holds, nothing folds. */
type Fold = (rows: readonly Element[], how?: () => () => void, must?: boolean) => void;

/**
 * Whether what he is done with folds by itself, out of his sight or as he comes back to the page. Off since 2026-12-29: a fold that did
 * not hold the line he read opened the card again and kept the scroll it had written, and took him 3,913 px down (three times in two
 * minutes). It still folds as the card is drawn first (a reload), as he leaves the page (fold-as-he-leaves.ts), at his Clear all and by his own key.
 */
export const FOLDS_BY_ITSELF: boolean = false;

/**
 * Folds the card of `ground` again once he does not see it. With nothing to fold (`ends`) nothing is read, written or drawn: it is
 * asked of every card he scrolls past. The words in front of him are held (the list's keeper, or the scroll by their drift);
 * where they cannot be, the card stays as it was.
 */
export function useFoldAway(id: string, ground: RefObject<HTMLElement | null>, on: boolean, of: { ends: () => boolean; anew: () => () => void } = { ends: () => drawsOther(id), anew: () => drawAnew(id) }): Fold {
  const [turn, redraw] = useState(0);
  const held = useRef<{ rows: { el: Element; at: Place; top: number }[]; undo: () => void; must: boolean } | null>(null);
  const drawn = useRef(of);
  drawn.current = of;
  const fold = useLeanCallback((rows: readonly Element[], how: () => () => void = () => drawn.current.anew(), must = false) => {
    const undo = how();
    held.current = rows.length ? { rows: rows.map((el) => ({ el, at: placeInList(el), top: el.getBoundingClientRect().top })), undo, must } : null;
    redraw((n) => n + 1);
  }, [id]);
  useLayoutEffect(() => {
    const h = held.current;
    held.current = null;
    if (!h) return;
    const stands = h.rows.find((x) => x.el.isConnected);
    if (!stands && !h.must) return;
    if (stands) {
      keepAt(stands.el, stands.at);
      if (Math.abs(stands.el.getBoundingClientRect().top - stands.top) <= 1) return;
    }
    h.undo();
    redraw((n) => n + 1);
  }, [turn]);
  // His Clear all: what he looks at is held by the list (keep-past-clear.ts), and nothing keeps a card from it.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `ground` is a ref
  useEffect(() => (on ? onClearAll(() => { if (drawn.current.ends() && !speaks(ground.current?.closest(CARDS))) fold([]); }) : undefined), [on, fold]);
  // eslint-disable-next-line react-hooks/exhaustive-deps -- `ground` is a ref
  useEffect(() => { const card = ground.current?.closest<HTMLElement>(CARDS); return on && card ? onLeaving(card, { ends: () => drawn.current.ends() && !busy(card), fold: () => fold([]) }) : undefined; }, [on, fold]);
  useEffect(() => {
    const card = ground.current?.closest<HTMLElement>(CARDS);
    if (!FOLDS_BY_ITSELF || !on || !card || typeof IntersectionObserver === 'undefined') return undefined;
    const box = scrollerOf(card);
    let seen = false, away = false, late = false;
    // He is back from elsewhere in Walnut: what he sees first stays where it is.
    const back = () => {
      if (!drawn.current.ends() || busy(card)) return;
      const view = (box ?? document.documentElement).getBoundingClientRect();
      const seenIn = (x: Element) => { const r = x.getBoundingClientRect(); return r.bottom > view.top && r.top < view.bottom; };
      // The list's first card in view, never this one's own when it is below: every card in view folds now, and each asks for one hold.
      const top = [...document.querySelectorAll(CARDS)].find((x) => scrollerOf(x) === box && seenIn(x)) ?? card;
      const held = heldRows(top, view);
      if (held[0] && box) holdInBox(box, { el: held[0] });
      fold(held);
    };
    const look = new IntersectionObserver((entries) => {
      const now = entries[entries.length - 1]!;
      if (now.isIntersecting) {
        if (away) back();
        seen = true; away = false; late = false;
        return;
      }
      if (!seen) return;
      seen = false;
      // Hidden with its page, it has no size. As the observer measured it: a read of the page here would lay it all out again, at each card he scrolls past.
      const size = now.boundingClientRect;
      if (size ? !size.height && !size.width : !card.getClientRects().length) away = true;
      else outOfSight();
    }, { root: box, threshold: 0 });
    // Out of his sight: not under his caret, then once that leaves it.
    const outOfSight = () => {
      late = drawn.current.ends() && busy(card);
      if (late || !drawn.current.ends()) return;
      // Under what he reads it moves nothing; over it, the list's keeper holds the card he reads.
      const view = (box ?? document.documentElement).getBoundingClientRect();
      if (card.getBoundingClientRect().top >= view.bottom) { fold([]); return; }
      const next = [...document.querySelectorAll(CARDS)].find((x) => x !== card && scrollerOf(x) === box && x.getBoundingClientRect().bottom > view.top && x.getBoundingClientRect().top < view.bottom);
      if (!next || !box) { fold([]); return; }
      const inner = [...heldRows(next, view), next];
      holdInBox(box, { el: inner[0]! });
      fold(inner);
    };
    look.observe(card);
    const left = () => requestAnimationFrame(() => { if (late && !seen && card.isConnected && card.getClientRects().length) outOfSight(); });
    card.addEventListener('focusout', left);
    // Home behind another page keeps its boxes and their places, so no observer of the list hears of it: its class does.
    const home = card.closest('.main-page-wrapper');
    let gone = insideAwayHome(card);
    const page = home && typeof MutationObserver !== 'undefined' ? new MutationObserver(() => {
      const was = gone;
      gone = insideAwayHome(card);
      if (was && !gone && seen) back();
    }) : null;
    if (home) page?.observe(home, { attributes: true, attributeFilter: ['class'] });
    return () => { look.disconnect(); page?.disconnect(); card.removeEventListener('focusout', left); };
  }, [id, on, ground, fold]);
  return fold;
}

/**
 * The messages of card `id` done with by no press of his while it stood open (`late`, each box's keys; `data-late`): each is a line once it
 * is out of his sight, the card in view or not (2026-12-25: a page open for hours kept an old post of four parts open over
 * the decision he was asked). Drawn after them, so it knows them all.
 */
export function FoldLate({ id, ground, late, fold }: { id: string; ground: RefObject<HTMLElement | null>; late: string; fold: Fold }) {
  useEffect(() => {
    const card = ground.current?.closest<HTMLElement>('.org-thread');
    if (!FOLDS_BY_ITSELF || !late || !card || typeof IntersectionObserver === 'undefined') return undefined;
    const box = scrollerOf(card);
    const look = new IntersectionObserver((entries) => {
      const out = entries.filter((e) => !e.isIntersecting && e.target.isConnected).map((e) => e.target as HTMLElement);
      if (!out.length || !card.getClientRects().length || busy(card)) return;
      const view = (box ?? document.documentElement).getBoundingClientRect();
      const inView = (x: Element) => { const r = x.getBoundingClientRect(); return r.bottom > view.top && r.top < view.bottom; };
      const top = [...document.querySelectorAll('.org-thread')].find((x) => scrollerOf(x) === box && inView(x));
      const held = top ? heldRows(top, view, out) : [];
      const seen = new Set([...card.querySelectorAll<HTMLElement>('[data-request]')].filter((x) => inView(x) && !out.includes(x)).map((x) => x.dataset.request!));
      if (held[0] && box) holdInBox(box, { el: held[0] });
      fold(held, () => foldBoxes(id, out.flatMap((x) => (x.dataset.late ?? '').split('\n')), seen), true);
    }, { root: box, threshold: 0 });
    card.querySelectorAll('[data-late]').forEach((x) => look.observe(x));
    return () => look.disconnect();
  }, [id, late, ground, fold]);
  return null;
}

/** What each watched name stands on; `own`: the card's own name, which the names of its Requests pin under. */
const onOf = new WeakMap<Element, { box: HTMLElement; own: boolean; wide?: number }>();
const ITEM = '.thread-time-item';
/** A card's own head, or a card's of a task below. */
const HEAD = ':scope > .org-thread-head, :scope > .ask-card > .ask-card-question';
let names: ResizeObserver | null = null;
/** One watch for every pinned name, every name read before any write: card by card, each write made the next read lay the page out again (2026-12-25, as box-last.tsx). */
const nameSizes = (): ResizeObserver => (names ??= new ResizeObserver((entries) => {
  for (const { target, contentRect: { width } } of entries) {
    const on = onOf.get(target);
    if (!on) continue;
    if (on.wide !== undefined && Math.abs(on.wide - width) >= 1) wrapAnew(target as HTMLElement);
    on.wide = width;
  }
  const read = entries.map((e) => {
    const head = e.target as HTMLElement, on = onOf.get(head), item = !!on?.box.matches(ITEM);
    return { head, on, px: Math.floor(head.getBoundingClientRect().height), row: on?.own ? lineRow(head) : linesUnder(head), tall: on?.own ? tallOf(head) : null, from: item ? parseFloat(getComputedStyle(on!.box).paddingTop) || 0 : 0 };
  });
  // On a narrow list the row under a card's name goes as he scrolls: a Request's name pins under the name alone. Under a Request's own first line, its lines go.
  for (const { head, on, px, row, tall, from } of read) if (on) {
    if (tall) sawTall(head, tall);
    if (on.own) on.box.style.setProperty('--thread-head', `${px - row}px`);
    letLineGo(head, on.box, row, from);
  }
}));
function watchName(head: HTMLElement, box: HTMLElement, own: boolean): () => void {
  const size = nameSizes();
  onOf.set(head, { box, own });
  size.observe(head);
  return () => { size.unobserve(head); letLineGo(head, box, 0); if (own) box.style.removeProperty('--thread-head'); };
}

/**
 * Tells the card's CSS how tall its pinned name is (`--thread-head`), so a Request's title pins right under it. Told by the watch's
 * first answer, before the card's first paint. An item of By conversation pins its Request's title (usePinnedTitle), else its thread's name.
 * `held`: his press holds the card as it stood, so its head keeps its height too, whatever its line says now (pinned-line.ts holdTall).
 */
export function usePinnedName(ground: RefObject<HTMLElement | null>, on: boolean, held: boolean): void {
  useLayoutEffect(() => {
    if (!on || typeof ResizeObserver === 'undefined') return undefined;
    const card = ground.current?.closest<HTMLElement>(`.org-thread, ${ITEM}`), item = !!card?.matches(ITEM);
    const head = card?.querySelector<HTMLElement>(item ? ':scope:not([data-titled]) > .thread-time-head' : HEAD);
    return card && head ? watchName(head, card, !item) : undefined;
  }, [ground, on]);
  useLayoutEffect(() => {
    const head = on && held ? ground.current?.closest<HTMLElement>('.org-thread')?.querySelector<HTMLElement>(HEAD) : null;
    return head ? holdTall(head) : undefined;
  }, [ground, on, held]);
}
/** The item of By conversation a titled Request stands in is told so (`data-titled`): that title is pinned there, not the thread's name (thread-time.css). Told before usePinnedName asks, and with no `:has()` over all of the item. */
export function useTitledItem(title: RefObject<HTMLElement | null>, titled: boolean): void {
  useLayoutEffect(() => {
    const item = titled ? title.current?.closest(ITEM) : null;
    item?.setAttribute('data-titled', '');
    return () => item?.removeAttribute('data-titled');
  }, [title, titled]);
}
/** A Request's title, pinned in every view the same way: its first line stays while its words are read, the lines under it go. */
export function usePinnedTitle(title: RefObject<HTMLElement | null>, on = true): void {
  useLayoutEffect(() => {
    const head = on ? title.current : null, box = head?.parentElement;
    return head && box && typeof ResizeObserver !== 'undefined' ? watchName(head, box, false) : undefined;
  }, [title, on]);
}
