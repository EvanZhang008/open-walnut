/**
 * What he opened by hand in the cards of a Threads list (a card's Conversation, its new answers, its
 * boxes behind Load earlier, its reply field) is there again after a reload of the page. 2026-12-28:
 * the page is to move itself to a newer build while hidden, and a card he had opened came back folded,
 * so what he was reading was gone and the list under it stood elsewhere.
 *
 * A reload and nothing else: opened for one look, a card drawn again on the same page (another view,
 * another node and back) starts folded as before. So nothing is written as he opens one. As the page
 * is hidden or left, what is open on it then goes to the tab's sessionStorage in one write; the next
 * page takes that once, and each card drawn on it takes its own part. What no card has taken yet (a
 * list still being read) is kept over another reload.
 *
 * A card is known by the list it is in (CardListName: its node and where on the page it is drawn, as
 * the list's place is, thread-place-store.ts), so one thread drawn in two places is two cards.
 */
import { createContext, useContext, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';

export const CARD_OPENS_KEY = 'walnut.threads.cardOpens';
/** Kept at most, the last ones read: a card he opened is one look, not a record. */
export const CARD_OPENS_MAX = 200;

/** Opened (true), or the message it was opened at. */
export type Opened = true | string;

type OpensStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The list a card is drawn in ('' outside one: a card alone above a chat). */
export const CardListName = createContext('');

export function parseOpens(raw: string | null): Map<string, Opened> {
  const out = new Map<string, Opened>();
  try {
    const list: unknown = JSON.parse(raw ?? '[]');
    if (Array.isArray(list)) {
      for (const pair of list) {
        if (!Array.isArray(pair) || typeof pair[0] !== 'string') continue;
        if (pair[1] === true || (typeof pair[1] === 'string' && pair[1])) out.set(pair[0], pair[1]);
      }
    }
  } catch { /* not ours: nothing was open */ }
  return out;
}

export interface CardOpens {
  /** What the page before this one had there, until a card takes it. */
  left: (key: string) => Opened | undefined;
  /** A card is on the page: what the page before left there is its own now. `read`: what it has open (null: nothing). Returns the release. */
  hold: (key: string, read: () => Opened | null) => () => void;
  /** What is open now goes to storage. */
  write: () => void;
}

/** Over `storage`, asked at each use: reading the tab's storage can throw. */
export function cardOpens(storage: () => OpensStorage | null): CardOpens {
  const held = new Map<symbol, { key: string; read: () => Opened | null }>();
  let before: Map<string, Opened> | null = null;
  const store = (): OpensStorage | null => { try { return storage(); } catch { return null; } };
  const lefts = (): Map<string, Opened> => {
    if (!before) { try { before = parseOpens(store()?.getItem(CARD_OPENS_KEY) ?? null); } catch { before = new Map(); } }
    return before;
  };
  return {
    left: (key) => lefts().get(key),
    hold: (key, read) => {
      lefts().delete(key);
      const id = Symbol(key);
      held.set(id, { key, read });
      return () => { held.delete(id); };
    },
    write: () => {
      const open = new Map(lefts());
      for (const { key, read } of held.values()) { const v = read(); if (v) open.set(key, v); }
      try {
        const s = store();
        if (!open.size) s?.removeItem(CARD_OPENS_KEY);
        else s?.setItem(CARD_OPENS_KEY, JSON.stringify([...open].slice(-CARD_OPENS_MAX)));
      } catch { /* storage off or full: a reload folds the cards, as before */ }
    },
  };
}

/** This tab's. */
const tab = cardOpens(() => (typeof sessionStorage === 'undefined' ? null : sessionStorage));
if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  window.addEventListener('pagehide', tab.write);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') tab.write(); });
}

/** One of a card's opens, by the card and which of them it is. Pure. */
export const cardOpenKey = (list: string, card: string, part: string): string => `${list}|${card}|${part}`;

type Kept<T> = [value: T, set: Dispatch<SetStateAction<T>>, back: boolean];

/**
 * useState for one thing he opens in card `card`, kept over a reload. `back`: it is open because the
 * page before had it open, and he has not touched it since; whoever moves a list as something opens
 * (utils/open-at-newest.ts) leaves it still then, the list has its own place to go back to.
 */
export function useKeptOpen(card: string, part: string, closed: boolean): Kept<boolean>;
export function useKeptOpen<T extends string | null>(card: string, part: string, closed: T): Kept<T>;
export function useKeptOpen<T extends boolean | string | null>(card: string, part: string, closed: T): Kept<T> {
  const key = cardOpenKey(useContext(CardListName), card, part);
  const [{ value, back }, setState] = useState<{ value: T; back: boolean }>(() => {
    const left = tab.left(key);
    // A flag was left as true, a message as its id: one of the other kind is no value of this one.
    const mine = left !== undefined && (typeof closed === 'boolean') === (left === true);
    return mine ? { value: left as T, back: true } : { value: closed, back: false };
  });
  const now = useRef(value);
  now.current = value;
  useEffect(() => tab.hold(key, () => (now.current ? now.current as Opened : null)), [key]);
  const set = useLeanCallback((next: SetStateAction<T>) => {
    setState((was) => ({ value: typeof next === 'function' ? (next as (v: T) => T)(was.value) : next, back: false }));
  }, []);
  return [value, set, back];
}
