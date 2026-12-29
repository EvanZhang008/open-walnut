/**
 * What he opened by hand in the cards of a Threads list and is NOT done with (its reply field, the answers
 * he has not seen) is there again after a reload of the page. 2026-12-28: the page is to move itself to a
 * newer build while hidden, and what he had in hand on a card was shut.
 *
 * The rule: a part is kept here only if it can never draw what he is done with (grey). 2026-12-29, the user, of
 * grey messages he had opened himself: "even if I opened it, it must collapse back by itself", and "I switch out
 * and back: what is grey goes back to hidden". So a card's Conversation, its boxes behind Load earlier and a row of
 * Watching opened in place are plain state: once the page is left, reloaded by him or moved to a newer build, they
 * are one line again. Every part kept is named with its reason in tests/web/card-opens.test.ts.
 *
 * A reload and nothing else: a card drawn again on the same page (another view, another node and back) starts
 * folded. So nothing is written as he opens one. As the page is hidden or left, what is open on it then goes to
 * the tab's sessionStorage in one write; the next page takes that once, and each card drawn on it takes its own
 * part. What no card has taken yet (a list still being read) is kept over another reload.
 *
 * A card is known by the list it is in (CardListName: its node and where on the page it is drawn, as
 * the list's place is, thread-place-store.ts), so one thread drawn in two places is two cards.
 */
import { createContext, useContext, useEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';

export const CARD_OPENS_KEY = 'walnut.threads.cardOpens';
/** Kept at most, the last ones read: a card he opened is one look, not a record. */
export const CARD_OPENS_MAX = 200;

type OpensStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

/** The list a card is drawn in ('' outside one: a card alone above a chat). */
export const CardListName = createContext('');

export function parseOpens(raw: string | null): Set<string> {
  try {
    const list: unknown = JSON.parse(raw ?? '[]');
    if (Array.isArray(list)) return new Set(list.filter((key): key is string => typeof key === 'string' && !!key));
  } catch { /* not ours: nothing was open */ }
  return new Set();
}

export interface CardOpens {
  /** The page before this one had it open, and no card has taken that yet. */
  left: (key: string) => boolean;
  /** A card is on the page: what the page before left there is its own now. `read`: whether it is open. Returns the release. */
  hold: (key: string, read: () => boolean) => () => void;
  /** What is open now goes to storage. */
  write: () => void;
}

/** Over `storage`, asked at each use: reading the tab's storage can throw. */
export function cardOpens(storage: () => OpensStorage | null): CardOpens {
  const held = new Map<symbol, { key: string; read: () => boolean }>();
  let before: Set<string> | null = null;
  const store = (): OpensStorage | null => { try { return storage(); } catch { return null; } };
  const lefts = (): Set<string> => {
    if (!before) { try { before = parseOpens(store()?.getItem(CARD_OPENS_KEY) ?? null); } catch { before = new Set(); } }
    return before;
  };
  return {
    left: (key) => lefts().has(key),
    hold: (key, read) => {
      lefts().delete(key);
      const id = Symbol(key);
      held.set(id, { key, read });
      return () => { held.delete(id); };
    },
    write: () => {
      const open = new Set(lefts());
      for (const { key, read } of held.values()) if (read()) open.add(key);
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

/** useState(false) for one thing he opens in card `card`, kept over a reload: only one that never draws what he is done with (see the header). */
export function useKeptOpen(card: string, part: string): [open: boolean, set: Dispatch<SetStateAction<boolean>>] {
  const key = cardOpenKey(useContext(CardListName), card, part);
  const [open, setOpen] = useState(() => tab.left(key));
  const now = useRef(open);
  now.current = open;
  useEffect(() => tab.hold(key, () => now.current), [key]);
  return [open, setOpen];
}
