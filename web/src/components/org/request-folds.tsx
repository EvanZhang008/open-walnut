/**
 * What he is done with takes one line where it stands, and only while he is not looking (threads_request_response;
 * 2026-12-24, the user: "this is acknowledged already, why does it not collapse?", "three dots, expand all", and "I
 * switch to another app and back, I want this to be the same"). A Request he is done with, or one still at work with
 * nothing for him, is its title and its status (RequestCard.tsx); messages he handled inside an open one, or updates
 * between Requests, are "Acknowledged · 2". Nothing changes place, and what he has not read is never in a line.
 *
 * It folds as the card is drawn, and again (useFoldAway) once the whole card was out of his sight or he comes back from
 * elsewhere in Walnut. Another app is neither. Never while he types, speaks or has words he did not send, and never
 * where the line in front of him would move.
 */
import { createContext, useContext, useEffect, useId, useLayoutEffect, useMemo, useReducer, useRef, useState, type ReactNode, type RefObject } from 'react';
import { useRowDisclosure } from '@/components/sessions/row-disclosure';
import { ICON_MORE } from '@/components/common/Icons';
import { DisclosureButton } from '@/components/controls/Disclosure';
import { STAY_LIVE } from '@/utils/stay-live';
import { holdInBox, keepAt, placeInList, scrollerOf, type Place } from '@/hooks/scroll-jump';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { insideAwayHome } from '@/utils/home-away';
import { drawAnew } from './drawn-open';

/** Each line of a card, by its key: whether it is open, and how to turn it. */
interface Lines { note: (key: string, line: { open: boolean; set: (open: boolean) => void } | null) => void; /** Expand all was the last word on them: a line drawn since, inside one it opened, opens too. */ all: { open: boolean } }
const LinesContext = createContext<Lines | null>(null);
export const LinesProvider = LinesContext.Provider;

/**
 * A line's own state, told to its card's Expand all. `folded`: it was drawn as a line, so it opens by his press; else he
 * finished with it while he looks, so it stands whole till he folds it. What he chose ends with `on`: news in it starts anew.
 */
export function useLine(key: string, on: boolean, folded = true): [boolean, (open: boolean) => void] {
  const [opened, setOpened] = useRowDisclosure(key, false);
  const [shut, setShut] = useRowDisclosure(`${key}\nshut`, false, { trueIs: 'shut' });
  const open = folded ? opened : !shut;
  const setOpen = (o: boolean) => { if (folded) setOpened(o); else setShut(!o); };
  useEffect(() => { if (!on) { setOpened(false); setShut(false); } }, [on]); // eslint-disable-line react-hooks/exhaustive-deps -- once as it ends
  const lines = useContext(LinesContext);
  const set = useRef(setOpen);
  set.current = setOpen;
  useLayoutEffect(() => {
    if (!on || !lines) return undefined;
    lines.note(key, { open, set: (o) => set.current(o) });
    return () => lines.note(key, null);
  }, [lines, key, on, open]);
  return [open, setOpen];
}

/** What a line tells its card. Made here, so it keeps no render of the card alive (useLeanCallback.ts). */
const linesOf = (all: Map<string, { open: boolean; set: (open: boolean) => void }>, told: () => void): Lines => {
  const last = { open: false };
  return {
    all: last,
    note: (key, line) => {
      if (!line) all.delete(key);
      else {
        // One he folded himself since: the lines inside it start folded again.
        if (all.get(key)?.open && !line.open) last.open = false;
        const joins = !all.has(key);
        all.set(key, line);
        if (joins && last.open && !line.open) line.set(true);
      }
      told();
    },
  };
};

/** The lines of one card, and the key that turns them all: "Expand all" while one is shut. */
export function useLines(): { value: Lines; key: ReactNode } {
  const all = useRef(new Map<string, { open: boolean; set: (open: boolean) => void }>());
  const [, told] = useReducer((n: number) => n + 1, 0);
  const [value] = useState(() => linesOf(all.current, told));
  const some = [...all.current.values()];
  const shut = some.some((x) => !x.open);
  return { value, key: some.length > 0 && (
    <button type="button" className="btn btn-sm btn-ghost org-request-all" data-testid="org-request-all" {...STAY_LIVE} onClick={() => { value.all.open = shut; some.forEach((x) => x.set(shut)); }}>{shut ? 'Expand all' : 'Collapse all'}</button>
  ) };
}

/** What a line of handled messages says: "Acknowledged" only when he acknowledged each. Pure. */
export const runName = (n: number, acknowledged: boolean, first: boolean): string => (acknowledged ? `Acknowledged \u00b7 ${n}` : `${n}${first ? ' earlier' : ''} message${n > 1 ? 's' : ''}`);

/** What the one line of handled Requests says: which they are, and how many updates stand among them (2026-12-25, the user: "you have that three dots thing, collapse everything together"). Pure. */
export function requestsName(numbers: readonly number[], updates: number): string {
  const n = numbers.length, first = numbers[0], last = numbers[n - 1];
  const asked = !n ? '' : n === 1 ? `Request ${first}` : last! - first! === n - 1 ? `Requests ${first} to ${last}` : `${n} requests`;
  const said = updates ? `${updates} update${updates > 1 ? 's' : ''}` : '';
  return [asked, said].filter(Boolean).join(' and ');
}

/** Messages he handled, side by side: one line, open in place. */
export function RunFold({ id, name, span, says, as: As = 'div', children }: { id: string; name: string; /** When they were said. */ span?: string; /** The status they all have. */ says?: string; as?: 'div' | 'li'; children: ReactNode }) {
  const [open, setOpen] = useLine(id, true);
  const body = useId();
  return (
    <As className="org-request-fold" data-testid="org-request-fold" data-open={open ? '' : undefined}>
      <DisclosureButton expanded={open} block className="org-request-fold-key" data-testid="org-request-read" aria-controls={body} {...STAY_LIVE} onClick={() => setOpen(!open)} trailing={says ? <span className="org-request-state">{says}</span> : span && <span className="org-request-when">{span}</span>}>
        <span className="org-request-fold-name">{ICON_MORE}{name}</span>
      </DisclosureButton>
      {open && (As === 'li' ? <ol id={body} className="org-thread-boxes">{children}</ol> : <div id={body} className="org-request-fold-body">{children}</div>)}
    </As>
  );
}

const FIELDS = 'textarea, [contenteditable="true"]';
/** He types, speaks, or has words here he did not send. */
const busy = (card: Element): boolean => (!!document.activeElement?.matches(FIELDS) && card.contains(document.activeElement))
  || [...card.querySelectorAll<HTMLTextAreaElement>('textarea')].some((x) => !!x.value.trim()) || !!card.querySelector('[aria-pressed="true"][data-testid*="mic"], [data-recording]');

/**
 * Folds the card of `ground` again once he does not see it. `rests`: how many of its messages a fold would take now that
 * stand open; none, nothing is done. The words in front of him are held (the list's keeper, or the scroll by their drift);
 * where they cannot be, the card stays as it was.
 */
export function useFoldAway(id: string, ground: RefObject<HTMLElement | null>, on: boolean): void {
  const [turn, redraw] = useState(0);
  const held = useRef<{ el: Element; at: Place; top: number; undo: () => void } | null>(null);
  const fold = useLeanCallback((el: Element | null) => {
    const undo = drawAnew(id);
    held.current = el && { el, at: placeInList(el), top: el.getBoundingClientRect().top, undo };
    redraw((n) => n + 1);
  }, [id]);
  useLayoutEffect(() => {
    const h = held.current;
    held.current = null;
    if (!h?.el.isConnected) return;
    keepAt(h.el, h.at);
    if (Math.abs(h.el.getBoundingClientRect().top - h.top) <= 1) return;
    h.undo();
    redraw((n) => n + 1);
  }, [turn]);
  useEffect(() => {
    const card = ground.current?.closest<HTMLElement>('.org-thread');
    if (!on || !card || typeof IntersectionObserver === 'undefined') return undefined;
    const box = scrollerOf(card);
    let seen = false, away = false;
    // He is back from elsewhere in Walnut: what he sees first stays where it is.
    const back = () => {
      if (busy(card)) return;
      const view = (box ?? document.documentElement).getBoundingClientRect();
      const seenIn = (x: Element) => { const r = x.getBoundingClientRect(); return r.bottom > view.top && r.top < view.bottom; };
      // The list's first card in view, never this one's own when it is below: every card in view folds now, and each asks for one hold.
      const top = [...document.querySelectorAll('.org-thread')].find((x) => scrollerOf(x) === box && seenIn(x)) ?? card;
      const held = [...top.querySelectorAll<HTMLElement>('[data-needs-him], .org-request-title')].find(seenIn) ?? top.querySelector('.org-thread-head');
      if (held && box) holdInBox(box, { el: held });
      fold(held);
    };
    const look = new IntersectionObserver((entries) => {
      const now = entries[entries.length - 1]!;
      if (now.isIntersecting) {
        if (away) back();
        seen = true; away = false;
        return;
      }
      if (!seen) return;
      seen = false;
      if (!card.getClientRects().length) { away = true; return; }
      if (busy(card)) return;
      // Under what he reads it moves nothing; over it, the list's keeper holds the card he reads.
      const view = (box ?? document.documentElement).getBoundingClientRect();
      if (card.getBoundingClientRect().top >= view.bottom) { fold(null); return; }
      const next = [...document.querySelectorAll('.org-thread')].find((x) => x !== card && scrollerOf(x) === box && x.getBoundingClientRect().bottom > view.top && x.getBoundingClientRect().top < view.bottom);
      if (!next || !box) return;
      const inner = [...next.querySelectorAll('[data-testid="org-thread-entry"], .org-thread-head')].find((x) => x.getBoundingClientRect().bottom > view.top) ?? next;
      holdInBox(box, { el: inner });
      fold(inner);
    }, { root: box, threshold: 0 });
    look.observe(card);
    // Home behind another page keeps its boxes and their places, so no observer of the list hears of it: its class does.
    const home = card.closest('.main-page-wrapper');
    let gone = insideAwayHome(card);
    const page = home && typeof MutationObserver !== 'undefined' ? new MutationObserver(() => {
      const was = gone;
      gone = insideAwayHome(card);
      if (was && !gone && seen) back();
    }) : null;
    if (home) page?.observe(home, { attributes: true, attributeFilter: ['class'] });
    return () => { look.disconnect(); page?.disconnect(); };
  }, [id, on, ground, fold]);
}

/** Tells the card's CSS how tall its pinned name is (`--thread-head`), so a Request's title pins right under it. */
export function usePinnedName(ground: RefObject<HTMLElement | null>, on: boolean): void {
  useLayoutEffect(() => {
    const card = ground.current?.closest<HTMLElement>('.org-thread');
    const head = card?.querySelector<HTMLElement>(':scope > .org-thread-head, :scope > .ask-card > .ask-card-question');
    if (!on || !card || !head || typeof ResizeObserver === 'undefined') return undefined;
    const say = () => card.style.setProperty('--thread-head', `${Math.floor(head.getBoundingClientRect().height)}px`);
    say();
    const size = new ResizeObserver(say);
    size.observe(head);
    return () => { size.disconnect(); card.style.removeProperty('--thread-head'); };
  }, [ground, on]);
}
