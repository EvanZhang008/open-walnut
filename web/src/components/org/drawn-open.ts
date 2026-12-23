/**
 * What he has in front of him stays as it is drawn (threads_keys_below; 2026-12-23, the user: "this page must be
 * static ... why must it collapse?", "just gray out"). One rule for a card and for each message of it: it starts
 * as one line, or behind Load earlier, only when it had nothing for him as the page first drew the card. Whatever
 * is done or read later (his press, his Reply, a read in the chat, the agent), what was drawn whole stays
 * whole, and a message that joins is drawn whole. It folds by his own fold, his Clear all (ack-stay-release.ts
 * noteReleased), or the next time the page draws the card anew.
 *
 * Kept by thread, as long as one card of it is on the page: a card that moves to another group is drawn anew
 * there in the same commit, and keeps this.
 */
import { useEffect } from 'react';
import { releasedAt, releasedBoxAt } from './ack-stay-release';

/** A card's messages as first drawn: the ones that started as a line, and those behind Load earlier. */
export interface FirstDrawn { lines: Set<string>; past: Set<string> }
interface Drawn { cards: number; open: boolean; first: FirstDrawn | null }

const drawn = new Map<string, Drawn>();
const of = (id: string): Drawn => drawn.get(id) ?? drawn.set(id, { cards: 0, open: false, first: null }).get(id)!;

/** Holds what is kept of `id` while a card of it is on the page (none for ''). */
export function useDrawnOpen(id: string): void {
  useEffect(() => {
    if (!id) return;
    const d = of(id);
    d.cards++;
    return () => { d.cards--; setTimeout(() => { if (!d.cards && drawn.get(id) === d) drawn.delete(id); }, 0); };
  }, [id]);
}

/** Whether card `id` is drawn folded: `folds` as the rule says now, `own` when by his own fold. Drawn open once, its word no longer folds it (see the header). */
export function cardFolds(id: string, folds: boolean, own: boolean): boolean {
  const d = of(id);
  if (folds && !own && d.open && releasedAt([id]) === null) return false;
  d.open = !folds;
  return folds;
}

/** What each box of card `id` was as first drawn: `isQuiet` one with nothing for him, `past` the keys behind Load earlier by the rule now. */
export function firstDrawn<B extends { key: string; ackId?: string }>(id: string, { open, earlier }: { open: readonly B[]; earlier: readonly B[] }, isQuiet: (b: B, earlier: boolean) => boolean, past: readonly string[]): FirstDrawn {
  const d = of(id);
  const boxes = [...open, ...earlier];
  const quiet = new Set([...open.filter((b) => isQuiet(b, false)), ...earlier.filter((b) => isQuiet(b, true))].map((b) => b.key));
  if (!d.first || releasedAt([id]) !== null || boxes.some((b) => !!b.ackId && releasedBoxAt(id, b.ackId) !== null)) {
    d.first = { lines: quiet, past: new Set(past) };
  } else {
    // One with something for him again is drawn whole, and stays so.
    for (const k of d.first.lines) if (!quiet.has(k)) d.first.lines.delete(k);
  }
  return d.first;
}

/** `hidden` and `shown` of a card's time line with what was drawn in front of him kept there: only the ones in `past` hide. Pure. */
export function keepShown<B extends { key: string }, L extends { hidden: B[]; shown: Array<{ b: B; earlier: boolean }> }>(line: L, past: ReadonlySet<string>): L {
  const stay = line.hidden.filter((b) => !past.has(b.key));
  return stay.length ? { ...line, hidden: line.hidden.filter((b) => past.has(b.key)), shown: [...stay.map((b) => ({ b, earlier: true })), ...line.shown] } : line;
}
