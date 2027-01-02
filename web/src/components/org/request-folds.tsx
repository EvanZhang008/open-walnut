/**
 * What he is done with takes one line where it stands (threads_request_response), so what still needs him is all he sees. A Request with
 * nothing open is its title and its status (RequestCard.tsx); in one that has something open, the rest is one line, "Acknowledged"
 * (AckLine; which things: request-stands.ts); Requests put away together are one such line in their card (RunLine). Nothing changes place.
 *
 * It folds as the card is drawn, as he leaves the list (fold-as-he-leaves.ts), at his Hide all, and as the minute of what he was through
 * with ends. Never while he types, speaks or has words he did not send in it.
 */
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { STAY_LIVE } from '@/utils/stay-live';
import { holdInBox, keepAt, placeInList, scrollerOf, type Place } from '@/hooks/scroll-jump';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { insideAwayHome } from '@/utils/home-away';
import type { Each } from './request-each';
import { didOf, namesAsk } from './request-pieces';
import type { Thing } from './request-stands';
import { STATUS5_WORDS } from '../../../../src/core/org/thread-status5';
import { DONE_OPEN, onClearAll, standsOpen } from './ack-stay-release';
import { drawAnew, drawsOther, heldNow, type Held } from './drawn-open';
import { MIC_AT_WORK } from './stay-writing';
import { CARDS, heldRows, onLeaving } from './fold-as-he-leaves';
import { holdTall, letLineGo, linesUnder, lineRow, sawTall, tallOf, wrapAnew } from './pinned-line';

interface Line { open: boolean; /** Drawn as a line, and opened. */ opened: boolean; set: (open: boolean) => void }
/** Each line of a card, by its key: whether it is open, and how to turn it. */
interface Lines { note: (key: string, line: Line | null) => void; /** What he turned in the drawing that stands (drawn-open.ts). */ held: Held; /** Whether he opened the line `key`; one that only stands whole since he finished with it is not. */ isOpen: (key: string) => boolean; /** The key that turns them all is on the page (the lighter card has it with its handled ones alone): what it says draws the card. */ keyShown: boolean; /** What it said as the card was last drawn. */ keySaid: string }
const LinesContext = createContext<Lines | null>(null);
/** Expand all, among what he turned: a line drawn since, inside one it opened, opens too. */
const ALL_LINES = '*';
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

/** What the key that turns every line says; '' with no line, and no key. */
const keySays = (all: ReadonlyMap<string, Line>): '' | 'Expand all' | 'Collapse all' => (!all.size ? '' : [...all.values()].some((x) => !x.open) ? 'Expand all' : 'Collapse all');
/** What a line tells its card. Made here, so it keeps no render of the card alive (useLeanCallback.ts). */
const linesOf = (all: Map<string, Line>, told: () => void): Lines => {
  // Those he opened. A line that comes or goes and changes neither them nor what the key says draws nothing of the card.
  const drew = new Set<string>();
  const lines: Lines = {
    held: heldNow(),
    keyShown: true, keySaid: '',
    isOpen: (key) => !!all.get(key)?.opened && lines.held.turns.get(key) === true,
    note: (key, line) => {
      if (!line) all.delete(key);
      else {
        // One he folded himself since: the lines inside it start folded again.
        if (all.get(key)?.open && !line.open) lines.held.turns.delete(ALL_LINES);
        const joins = !all.has(key);
        all.set(key, line);
        if (joins && lines.held.turns.get(ALL_LINES) && !line.open) line.set(true);
      }
      const open = lines.isOpen(key), moved = open !== drew.has(key);
      if (open) drew.add(key); else drew.delete(key);
      if (moved || (lines.keyShown && keySays(all) !== lines.keySaid)) told();
    },
  };
  return lines;
};
/** One time he is on a card of the Card view: the records of what is drawn of it, and what stood in it before by its names, on one he came back to. */
export interface CardVisit { helds: Set<Held>; stood: ReadonlySet<string> }
export const CardVisitContext = createContext<CardVisit | null>(null);
/** All that stood open in it, what he handled there among it. */
export const stoodIn = (v: CardVisit | undefined): Set<string> => new Set([...(v?.stood ?? []), ...[...(v?.helds ?? [])].flatMap((h) => [...h.stood.keys()])]);
/**
 * On a card he comes back to, what he handled there a moment ago stands again for its minute, to look at and to change: it, and nothing else he
 * is done with. Every line of it opened instead: 40 messages, and his pick thousands of px under them.
 */
export function useCameBack(held: Held): void {
  const visit = useContext(CardVisitContext);
  if (!visit || visit.helds.has(held)) return;
  visit.helds.add(held);
  // A drawing that took the place of another (his Hide all) starts folded.
  if (!held.again) for (const name of visit.stood) if (!held.stood.has(name) || held.stood.get(name)!.freed) held.stood.set(name, { since: Date.now() });
}

/** The room of that key till it comes: a key too, so it is as tall as the real one on every screen (2026-12-29: 28 px were kept for it, and on a phone it came 44 px tall, under his press). */
export const ALL_SEAT = <button type="button" className="btn btn-sm btn-ghost org-request-all" data-seat="" disabled aria-hidden />;

/**
 * A key that opens or folds stays under his pointer as he presses it: what opens stands over it or under it, and the list's keeper, holding
 * another line then, took the key out of his sight (592 px up for Expand all, 815 px for one line). Its press calls what this returns.
 */
function useKeyStays(): (el: HTMLElement) => void {
  const at = useRef<{ el: HTMLElement; at: Place } | null>(null);
  useLayoutEffect(() => {
    const key = at.current;
    at.current = null;
    if (key?.el.isConnected) keepAt(key.el, key.at);
  });
  return useLeanCallback((el: HTMLElement) => {
    const box = scrollerOf(el);
    at.current = { el, at: placeInList(el) };
    if (box) holdInBox(box, { el });
  }, []);
}

/** The lines of one card, and the key that turns them all: "Expand all" while one is shut. */
export function useLines(): { value: Lines; key: ReactNode } {
  const all = useRef(new Map<string, Line>());
  const [, told] = useReducer((n: number) => n + 1, 0);
  const [value] = useState(() => linesOf(all.current, told));
  const stays = useKeyStays();
  const says = value.keySaid = keySays(all.current);
  return { value, key: !!says && (
    <button type="button" className="btn btn-sm btn-ghost org-request-all" data-testid="org-request-all" {...STAY_LIVE} onClick={(e) => {
      stays(e.currentTarget);
      // Each there is now: one that came since drew nothing here.
      const opens = says === 'Expand all';
      value.held.turns.set(ALL_LINES, opens);
      [...all.current.values()].forEach((x) => x.set(opens));
    }}>{says}</button>
  ) };
}

/** Something he is done with stands open here while `on`: Clear all has something to fold (ack-stay-release.ts useDoneOpen). */
export function useStandsDone(on: boolean): void { useEffect(() => (on ? standsOpen() : undefined), [on]); }
/** On what he is done with while it stands open (ack-stay-release.ts DONE_OPEN). */
export const doneOpen = (open: boolean): Record<string, string> => (open ? { [DONE_OPEN]: '' } : {});
/** At the end of an open line: the key that folds it says so in a word, so an opened line can be closed from where reading ends. */
export const COLLAPSE = <span className="org-request-collapse">Collapse</span>;

/** What he did with one message, as its own word says it, and whether that word is the choice he made on it. `none`: nothing, it asked nothing of him. */
export interface Did { word: string; chose?: boolean; none?: true; /** His answer did not reach the agent, and why: a failure, so a line says it though it says nothing else. */ lost?: string }
/** What of `did` never arrived, for the end of the line it is in. Pure. */
export const lostIn = (did: readonly Did[]): string => [...new Set(did.flatMap((x) => x.lost ?? []))].join(', ')

/** Each choice he made among `did`, said in full: folded or not, what he chose stays readable ("Acknowledged \u00b7 2" alone would hide "Replied (Chose Oak)"). */
export const choicesIn = (did: readonly Did[]): string[] => did.filter((x) => x.chose).map((x) => x.word);

/**
 * What a line of what he is done with says, whatever it holds: no count, no kind. An arrow and the one word are enough
 * to open it; counts and kinds of handled items add noise and ask for nothing.
 */
export const DONE_WORD = STATUS5_WORDS.acknowledged;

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
export function RunLine({ id, holds, names, lost, from, within }: { /** lostIn. */ lost: string; id: string; /** The Requests in it, by what each is known by in the card: a list drawn again finds one he read here (view-place-parts.ts). */ within?: readonly string[] | undefined; /** How many stand behind it. */ holds: number; /** Which they are, for one who hears the page: the line shows no more than that he is through. */ names: string; /** The merged threads their messages came from: a jump to one lands on this line (thread-merged-show.ts). */ from?: string | undefined }) {
  const [open, setOpen] = useLine(id, true), stays = useKeyStays();
  useStandsDone(open);
  return (
    <li className="org-request-fold" data-testid="org-request-fold" data-merged-from={open ? undefined : from} data-holds={holds} data-within={open ? undefined : within?.join('\n')} data-open={open ? '' : undefined} {...doneOpen(open)}>
      <DisclosureButton expanded={open} block className="org-request-fold-key" data-testid="org-request-read" aria-label={!open && names ? [`${DONE_WORD}: ${names}`, lost].filter(Boolean).join(', ') : undefined} {...STAY_LIVE} onClick={(e) => { stays(e.currentTarget); setOpen(!open); }} trailing={open ? COLLAPSE : lost && <span className="org-request-state">{lost}</span>}>
        {DONE_WORD}
      </DisclosureButton>
    </li>
  );
}

/** `data-within` of a line that answers are put away in: each as a list drawn again looks for it (view-place-parts.ts partKey). */
export const repliesWithin = (ids: readonly (string | undefined)[] | undefined): string | undefined => ids?.flatMap((x) => (x ? [`reply:${x}`] : [])).join('\n') || undefined;

/** The key of the one line in a Request. */
export const innerLine = (thread: string, id: string): string => `request-read\n${thread}\n${id}`;
/**
 * That line, `key`, among `things`, top to bottom, of which `stands` are in sight without it: whether it is open, how to turn it, and the
 * thing it stands over (`first`; none: it is not drawn). Open, it stays over the same one till he folds it or the card is drawn anew, also once
 * that one, or all it held, asks him again: gone or further down, it took the message he had pressed with it. `puts`: a line is drawn here
 * at all; `on`: the card's Expand all turns it, also where none is drawn.
 */
export function useAckLine(key: string, things: ReadonlyArray<{ id: string; names?: readonly (string | undefined)[] }>, stands: ReadonlySet<string>, puts = true, on = puts): { open: boolean; setOpen: (open: boolean) => void; first: string | undefined } {
  const held = useHeld(), at = useRef<{ held: Held; names: readonly (string | undefined)[] } | null>(null), was = at.current;
  const namesOf = (x: (typeof things)[number]) => [x.id, ...(x.names ?? [])];
  const over = things.find((x) => !stands.has(x.id));
  const kept = puts && was?.held === held && held.turns.get(key) ? things.find((x) => namesOf(x).some((n) => !!n && was.names.includes(n))) : undefined;
  const [open, setOpen] = useLine(key, on && !!(over ?? kept)), first = puts ? (open ? kept : undefined) ?? over : undefined;
  at.current = open && first ? { held, names: namesOf(first) } : null;
  return { open, setOpen, first: first?.id };
}
/**
 * The one line of what he is through with in a Request (request-stands.ts), where the first of it stands. It says no more than that he is through.
 * Open, each of them stands where it was said, among what stood open, so nothing is ever made anew as it goes in the line or comes out.
 */
export function AckLine({ open, onTurn, holds, of }: { open: boolean; onTurn: (open: boolean) => void; /** What stands behind it. */ holds: ReadonlyArray<Pick<Thing, 'names'>>; /** The answers in it. */ of: ReadonlyArray<{ each: Each }> }) {
  const asks = new Set(holds.flatMap((x) => (x.names ?? []).filter((n) => !!n && namesAsk(n)))), lost = lostIn(of.map((x) => didOf(x.each))), stays = useKeyStays();
  useStandsDone(open);
  return (
    <div className="org-request-fold" data-testid="org-request-fold" data-holds={holds.length} data-within={open ? undefined : [repliesWithin(of.map((x) => x.each.own?.id)), ...asks].filter(Boolean).join('\n') || undefined} data-open={open ? '' : undefined} {...doneOpen(open)}>
      <DisclosureButton expanded={open} block className="org-request-fold-key" data-testid="org-request-read" {...STAY_LIVE} onClick={(e) => { stays(e.currentTarget); onTurn(!open); }} trailing={open ? COLLAPSE : lost && <span className="org-request-state">{lost}</span>}>{DONE_WORD}</DisclosureButton>
    </div>
  );
}

const FIELDS = 'textarea, [contenteditable="true"]';
/** He types or speaks here. Words he left keep the box they are in open, and that alone (thread-box-draft.ts repliesIn). */
export const busy = (card: Element): boolean => (!!document.activeElement?.matches(FIELDS) && card.contains(document.activeElement))
  || speaks(card);
/** What he says goes with its field. */
const speaks = (card: Element | null | undefined): boolean => !!card?.querySelector(MIC_AT_WORK);

/** Folds all he is done with on a card; the first of `rows` still there after it is held where it is. */
type Fold = (rows: readonly Element[]) => void;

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
  const held = useRef<{ rows: { el: Element; at: Place; top: number }[]; undo: () => void } | null>(null);
  const drawn = useRef(of);
  drawn.current = of;
  const fold = useLeanCallback((rows: readonly Element[]) => {
    const undo = drawn.current.anew();
    held.current = rows.length ? { rows: rows.map((el) => ({ el, at: placeInList(el), top: el.getBoundingClientRect().top })), undo } : null;
    redraw((n) => n + 1);
  }, [id]);
  useLayoutEffect(() => {
    const h = held.current;
    held.current = null;
    if (!h) return;
    const stands = h.rows.find((x) => x.el.isConnected);
    if (!stands) return;
    keepAt(stands.el, stands.at);
    if (Math.abs(stands.el.getBoundingClientRect().top - stands.top) <= 1) return;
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
/** The item of By conversation a titled Request stands in is told so (`data-titled`): that title is pinned there, not the thread's name (thread-time.css). Told before usePinnedName asks, and with no `:has()` over all of the item. The lighter card pins neither, so its titles tell nothing: a write between the reads of what comes with it had the page laid out again for each. */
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
