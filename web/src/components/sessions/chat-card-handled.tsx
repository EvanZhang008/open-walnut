/**
 * When a thread's card in the chat folds to its one row "Acknowledged" (threads_light_card): once he is done with it, and never
 * in front of his eyes. One he was done with before this page drew it is folded from the start. One he is done with here stands
 * greyed where it is for the stay's minute (org/ack-stay.ts ACK_STAY_MS), and folds after it once it is out of his sight and the chat stands still.
 * The words it answers, a row of the chat right over it, fold with it, and so they come back.
 */
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ACK_STAY_MS } from '@/components/org/ack-stay';
import { fieldEmpty } from '@/components/org/open-reply';
import { pointerHeld } from '@/utils/still-watch';
import { SCROLL_QUIET_MS } from './reader-anchor';

/** When he was done with each card of this visit, by its key: a card the chat draws anew goes on from there. */
const doneAt = new Map<string, number>();
/** When he was done with it here; none: before this visit. */
export const doneHereAt = (key: string): number | undefined => doneAt.get(key);
/** He did it now, on a card whose turn still goes on: how that stands is known only at the turn's end, and its row is drawn anew then. */
export const doneNow = (key: string): void => { if (!doneAt.has(key)) doneAt.set(key, Date.now()); };

/** Whether a card first read as done folds at once: not one of the last minute, which still stands where he left it. Pure. */
export const foldsFromStart = (at: number | undefined, now: number): boolean => at === undefined || now - at >= ACK_STAY_MS;

/** Read as done only this long after the card was drawn, its threads came late: he may be at it by now, so it folds as one he was done with here does. */
const LATE_MS = 1_000;
/** Since when each card stands with its thread not read yet, by its key, and when it was last taken away: one the chat draws anew goes on from there. */
const unread = new Map<string, { since: number; left?: number }>();
const unreadSince = (key: string): number | undefined => { const x = unread.get(key); return x && (x.left === undefined || Date.now() - x.left < LATE_MS) ? x.since : undefined; };

/** The card's row under its words, of a card and of a decision. */
const LAST_ROW = '.chat-lighter-foot, .thread-decision-only .org-thread-entry-meta';
/** One watch for every card that waits to be out of sight, and only for those. */
const waiting = new Map<Element, () => void>(), away = new Set<Element>();
let sight: IntersectionObserver | null = null, rest: ReturnType<typeof setTimeout> | undefined;
/** Nothing scrolled for this long: a chat on its way is never held in its place as a row above it gets shorter (reader-anchor.ts, SCROLL_QUIET_MS). */
const AT_REST_MS = SCROLL_QUIET_MS * 2;
/** Folds what is out of sight once the page stands still, his finger off it. */
function atRest(): void {
  clearTimeout(rest);
  if (!away.size) { document.removeEventListener('scroll', atRest, true); return; }
  rest = setTimeout(() => { if (pointerHeld()) atRest(); else for (const el of [...away]) waiting.get(el)?.(); }, AT_REST_MS);
}
function onceOutOfSight(el: Element, fold: () => void): () => void {
  if (typeof IntersectionObserver === 'undefined') return () => {};
  sight ??= new IntersectionObserver((all) => {
    for (const e of all) { if (e.isIntersecting || !waiting.has(e.target)) away.delete(e.target); else away.add(e.target); }
    if (away.size) document.addEventListener('scroll', atRest, { capture: true, passive: true });
    atRest();
  });
  waiting.set(el, fold);
  sight.observe(el);
  return () => { waiting.delete(el); away.delete(el); sight?.unobserve(el); };
}

/** A field of the card holds words of his, a picture, or a voice on its way into it: no press folds the card over them. */
export const fieldHolds = (card: Element | null): boolean => !!card && [...card.querySelectorAll('.reply-composer')].some((x) => !x.closest('[inert]') && !fieldEmpty(x));

/**
 * `done`: he is through with it; null: not known yet. `holds`: words of his are in it or wait for an answer, so it stays.
 * `unseen`: it ended with no act of his, and nothing says he saw it: it stands till its last row was on his screen, and folds once it left that.
 */
export function useHandledFold(card: RefObject<HTMLElement | null>, key: string, done: boolean | null, holds: boolean, unseen = false): { folded: boolean; fold: () => void } {
  const [was, setWas] = useState<{ done: boolean | null; folded: boolean; before?: boolean }>({ done: null, folded: false });
  let now = was;
  if (done !== null && done !== was.done) {
    // Done as it is first read, it was so before; done after that, he was looking at it.
    now = { done, folded: done && was.done === null && !holds && !(unseen && !doneAt.has(key)) && foldsFromStart(doneAt.get(key), Date.now()) && Date.now() - (unreadSince(key) ?? Date.now()) < LATE_MS, before: done && was.done === null };
    setWas(now);
  }
  useLayoutEffect(() => {
    if (done !== null) { unread.delete(key); return undefined; }
    const since = unreadSince(key);
    unread.set(key, { since: since ?? Date.now() });
    return () => { const x = unread.get(key); if (x) x.left = Date.now(); };
  }, [done === null, key]); // eslint-disable-line react-hooks/exhaustive-deps -- known or not, never which
  useLayoutEffect(() => {
    if (done === false) doneAt.delete(key);
    else if (done && !unseen && !now.folded && !doneAt.has(key)) doneAt.set(key, now.before ? 0 : Date.now());
  }, [done, unseen, now.folded, now.before, key]);
  const [saw, setSaw] = useState(false), waits = unseen && !saw && !doneAt.has(key);
  useEffect(() => {
    const end = done && waits ? [...(card.current?.querySelectorAll(LAST_ROW) ?? [])].at(-1) ?? card.current : null;
    if (!end || typeof IntersectionObserver === 'undefined') return undefined;
    const sees = new IntersectionObserver((all) => { if (all.some((e) => e.isIntersecting)) { doneAt.set(key, 0); setSaw(true); } });
    sees.observe(end);
    return () => sees.disconnect();
  }, [done, waits, key, card]);
  useEffect(() => {
    if (!done || holds || waits || now.folded) return undefined;
    let off: (() => void) | undefined;
    const timer = setTimeout(() => { if (card.current) off = onceOutOfSight(card.current, () => setWas((w) => ({ ...w, folded: true }))); }, Math.max(0, (doneAt.get(key) ?? 0) + ACK_STAY_MS - Date.now()));
    return () => { clearTimeout(timer); off?.(); };
  }, [done, holds, waits, now.folded, key, card]);
  return { folded: now.folded, fold: () => setWas((w) => ({ ...w, folded: true })) };
}

/** The chat's rows that say what he wrote from a card: the card says them, in their place under its answer. */
const onCards = new Map<string, number>(), heard = new Set<() => void>();
export const rowsOnCards = { has: (row: string | undefined): boolean => !!row && onCards.has(row), subscribe: (on: () => void) => { heard.add(on); return () => { heard.delete(on); }; } };

/** A row of the chat a card has in its place; `m`: his message on the card that says it (none: the card folded with the row, which comes back as it opens). */
export interface RowAway { row: string; m?: string }
/** Every row out of the chat, with who says where its words are: null while the card that has them opens, undefined for a card of another chat. */
const homes = new Map<string, Set<(chat: Element) => Element | null | undefined>>();
/** Where a jump to `row` of `chat` goes while a card has that row's words: his bubble on the card; null: it opens. Undefined: no card has them. */
export function wordsOnCard(row: string, chat: Element): Element | null | undefined {
  for (const home of homes.get(row) ?? []) { const at = home(chat); if (at !== undefined) return at; }
  return undefined;
}

/** What hides a row of his, once saved and while it is on its way: there not one that says why it waits, for the card does not say that, nor has its way on. */
const awayAs = (id: string): string => { const q = JSON.stringify(id); return `.session-history [data-msg-role="user"][data-message-id=${q}],.session-history [data-queue-id=${q}]:not(:has(.thread-queue-note))`; };
/** Rows of the chat the card `card` says itself (`said`), or folds with it: not drawn while it does. `onOpen` opens the card. */
export function RowsAway({ rows, said = false, card, onOpen }: { rows: readonly RowAway[]; said?: boolean; card: RefObject<HTMLElement | null>; onOpen: () => void }) {
  const key = rows.map((r) => r.row).join('\n'), now = useRef({ rows, onOpen });
  useLayoutEffect(() => { now.current = { rows, onOpen }; });
  useLayoutEffect(() => {
    if (!key) return undefined;
    const ids = key.split('\n'), tell = () => heard.forEach((on) => on());
    const home = (id: string) => (chat: Element): Element | null | undefined => {
      const at = card.current, m = now.current.rows.find((r) => r.row === id)?.m;
      if (!at || !chat.contains(at)) return undefined;
      const bubble = m === undefined ? null : at.querySelector(`[data-testid="chat-thread-card-sent"] [data-message-id="${CSS.escape(m)}"]`);
      if (!bubble) now.current.onOpen();
      return bubble;
    };
    const mine = ids.map((id) => [id, home(id)] as const);
    for (const [id, at] of mine) { homes.set(id, (homes.get(id) ?? new Set()).add(at)); if (said) onCards.set(id, (onCards.get(id) ?? 0) + 1); }
    if (said) tell();
    return () => {
      for (const [id, at] of mine) {
        const all = homes.get(id);
        if (all?.delete(at) && !all.size) homes.delete(id);
        if (!said) continue;
        const n = (onCards.get(id) ?? 1) - 1;
        if (n > 0) onCards.set(id, n); else onCards.delete(id);
      }
      if (said) tell();
    };
  }, [key, said, card]);
  return rows.length ? <style>{rows.map((r) => awayAs(r.row)).join(',')}{'{display:none}'}</style> : null;
}
