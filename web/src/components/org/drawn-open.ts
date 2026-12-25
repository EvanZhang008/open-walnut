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
import { mergesWithLine, type MergedIn } from './thread-merged-in-model';

/** A card's messages as first drawn: the ones that started as a line, those behind Load earlier, and the Request each stands in (request-runs.ts). */
export interface FirstDrawn { lines: Set<string>; past: Set<string>; runs: Map<string, string>; /** The merges the card says on a line (thread-merged-in.tsx): one made later has its line the next time. */ merges?: readonly MergedIn[] }
interface Drawn { cards: number; open: boolean; first: FirstDrawn | null }

/** Marks the run of a box that stands apart from its Request while he looks. */
const APART = 'apart:';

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

/** Card `id` starts afresh, though one of it is on the page (the Time view, each time he comes to it). Not while another list draws it too: it would fold there under his eyes. */
export function startAnew(id: string): void {
  const d = drawn.get(id);
  if (d && d.cards < 2) { d.open = false; d.first = null; }
}

/** Whether card `id` is drawn folded: `folds` as the rule says now, `own` when by his own fold. Drawn open once, its word no longer folds it (see the header). */
export function cardFolds(id: string, folds: boolean, own: boolean): boolean {
  const d = of(id);
  if (folds && !own && d.open && releasedAt([id]) === null) return false;
  d.open = !folds;
  // Folded, it is drawn anew as he opens it again.
  if (folds) d.first = null;
  return folds;
}

/**
 * The card is drawn anew: what he is done with folds. Only where he cannot see it happen (request-folds.tsx: the card out
 * of his sight, or he was elsewhere in Walnut). Returns the way back, for a fold that would have moved the line he reads.
 */
export function drawAnew(id: string): () => void {
  const d = of(id), was = d.first;
  d.first = null;
  return () => { d.first = was; };
}

/** Boxes `keys` of card `id`, done with by no press of his while he looks (the agent, his phone), are lines from now. Only where he does not see them. Returns the way back. */
export function foldBoxes(id: string, keys: readonly string[]): () => void {
  const { first } = of(id), added = keys.filter((k) => first && !first.lines.has(k));
  for (const k of added) first!.lines.add(k);
  return () => { for (const k of added) first!.lines.delete(k); };
}

/** The Request box `key` of card `id` stands in as it is drawn; none before the card was drawn. */
export const drawnRun = (id: string, key: string): string | undefined => drawn.get(id)?.first?.runs.get(key);

/**
 * What each box of card `id` was as first drawn: `isQuiet` one with nothing for him, `past` the keys behind Load earlier
 * by the rule now (read once the boxes have their Requests), `runOf` the Request a box belongs to. A box that joins later,
 * or whose Request the agent says later, stays a card of its own where it stands: it goes into its Request the next time
 * the card is drawn anew.
 */
export function firstDrawn<B extends { key: string; ackId?: string }>(id: string, { open, earlier }: { open: readonly B[]; earlier: readonly B[] }, isQuiet: (b: B, earlier: boolean) => boolean, past: () => readonly string[], runOf: (b: B) => string = (b) => b.key): FirstDrawn {
  const d = of(id);
  const boxes = [...open, ...earlier];
  const quiet = new Set([...open.filter((b) => isQuiet(b, false)), ...earlier.filter((b) => isQuiet(b, true))].map((b) => b.key));
  if (!d.first || releasedAt([id]) !== null || boxes.some((b) => !!b.ackId && releasedBoxAt(id, b.ackId) !== null)) {
    d.first = { lines: quiet, past: new Set(), runs: new Map(boxes.map((b) => [b.key, runOf(b)])) };
    d.first.past = new Set(past());
  } else {
    const { runs } = d.first;
    for (const b of boxes) if (!runs.has(b.key)) runs.set(b.key, [...runs.values()].includes(runOf(b)) ? `${APART}${b.key}` : runOf(b));
    // One with something for him again is drawn whole, and stays so.
    for (const k of d.first.lines) if (!quiet.has(k)) { d.first.lines.delete(k); d.first.past.delete(k); }
  }
  return d.first;
}

/** The merges a card that draws its whole time line (`on`) says on a line there, by id: as it was drawn, so one made while he looks at it is said, with its Undo, under its title till then. */
export const mergeIds = (t: Parameters<typeof mergesWithLine>[0] & { id: string }, on: boolean): ReadonlySet<string> | undefined =>
  (on ? new Set((drawn.get(t.id)?.first?.merges ?? mergesWithLine(t)).map((m) => m.id)) : undefined);
