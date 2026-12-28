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
import { justCleared, releasedAt, releasedBoxAt } from './ack-stay-release';
import { mergesWithLine, type MergedIn } from './thread-merged-in-model';
import { sendOf } from './sent-in-place';

/** A card's messages as first drawn: the ones that started as a line, those behind Load earlier, and the Request each stands in (request-runs.ts). */
export interface FirstDrawn { lines: Set<string>; past: Set<string>; runs: Map<string, string>; /** The merges the card says on a line (thread-merged-in.tsx): one made later has its line the next time. */ merges?: readonly MergedIn[]; /** His answers to decisions of the card that nothing was awaited on (answeredInFront). */ answers?: ReadonlySet<string> }
/** `folds`: the line each Request he is done with stands behind, by its key; `foldsOf`: the drawing they were made for (null: made anew with the next). */
interface Drawn { /** Which messages of its open Requests stand in a line now, by message (keepsRead). */ read?: Map<string, boolean>; cards: number; open: boolean; first: FirstDrawn | null; folds: Map<string, string>; foldsOf: FirstDrawn | null; /** Requests in his view as those were asked to be made anew: each stays by itself. */ apart?: ReadonlySet<string> | undefined }

const drawn = new Map<string, Drawn>();
const of = (id: string): Drawn => drawn.get(id) ?? drawn.set(id, { cards: 0, open: false, first: null, folds: new Map(), foldsOf: null }).get(id)!;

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
  const d = of(id), { first, folds, foldsOf } = d;
  d.first = null;
  return () => { Object.assign(d, { first, folds, foldsOf }); };
}

/** How the cards his last Clear all let go were drawn, for its Undo. */
const atClear = new Map<string, Pick<Drawn, 'open' | 'first' | 'folds' | 'foldsOf'> & { read: Map<string, boolean> }>();
/** What the Undo put back of a card's lines of messages, by its drawing: another drawing of the card asks nothing of it. */
const readBack = new WeakMap<FirstDrawn, ReadonlyMap<string, boolean>>();
/** His Clear all takes cards `ids`, or greyed messages of them, off the list: how each is drawn is kept (`more`: beside what the same Clear all let go before). */
export function keepAtClear(ids: Iterable<string>, more: boolean): void {
  if (!more) atClear.clear();
  for (const id of ids) {
    const d = drawn.get(id);
    if (d) atClear.set(id, { open: d.open, first: d.first, folds: d.folds, foldsOf: d.foldsOf, read: new Map(d.read) });
  }
}
/** Its Undo, for the cards it brings back: each is drawn as it was, what was whole whole and what was a line a line (2026-12-26: a Request he had acknowledged came back as its line). */
export function drawnAtClear(ids: Iterable<string>): void {
  for (const id of ids) {
    const was = atClear.get(id);
    if (!was) continue;
    if (was.first) readBack.set(was.first, was.read);
    Object.assign(of(id), was);
  }
  atClear.clear();
}

/** A Request of card `id` says which of its messages stand in a line (`read`), for that Undo; returns its end. */
export function keepsRead(id: string, read: ReadonlyMap<string, boolean>): () => void {
  const d = drawn.get(id), all = d && (d.read ??= new Map());
  for (const [k, line] of read) all?.set(k, line);
  return () => { for (const k of read.keys()) all?.delete(k); };
}
/** Whether message `k` of card `id` stood in a line before his Clear all, where its Undo drew the card again; undefined: ask the rule. */
export const wasInLine = (id: string, k: string): boolean | undefined => { const first = drawn.get(id)?.first; return first ? readBack.get(first)?.get(k) : undefined; };

/** Boxes `keys` of card `id`, done with by no press of his while he looks (the agent, his phone), are lines from now. Only where he does not see them; the Requests he does see (`seen`) stay as they are drawn. Returns the way back. */
export function foldBoxes(id: string, keys: readonly string[], seen: ReadonlySet<string> = new Set()): () => void {
  const d = of(id), { first, folds, foldsOf } = d, added = keys.filter((k) => first && !first.lines.has(k));
  for (const k of added) first!.lines.add(k);
  d.foldsOf = null;
  d.apart = seen;
  return () => { for (const k of added) first!.lines.delete(k); Object.assign(d, { folds, foldsOf }); };
}

/** The one line of the lighter card's foot (thread-light-foot.tsx). */
export const HANDLED = 'handled';

/**
 * Which line each Request of card `id` stands behind, by its key; none: it stands by itself. `runs` in their order, `rests`
 * one he is done with, `isOpen` whether a line is open now, `reads` whether he opened that Request by itself. Two or more side by side are one line.
 * They are put together as the card is drawn anew and stay so while he looks (2026-12-25: worked out on every draw, a Reply
 * he typed in and a Request he read folded away under him): an open line keeps every one of them, whatever comes in it; a
 * shut one lets go of what is for him again, and what stands on each side of it is a line of its own.
 * `one`: they are all behind the one line at the card's foot (HANDLED, the lighter card), however few and wherever they stood; one he
 * opened there stays there.
 */
export function foldsOf(id: string, runs: readonly { key: string; rests: boolean }[], isOpen: (line: string) => boolean, reads: (key: string) => boolean, one = false): ReadonlyMap<string, string> {
  const d = of(id), anew = d.foldsOf !== d.first, was = d.folds, next = new Map<string, string>(), used = new Set<string>();
  const keep = (key: string): string | undefined => { const line = was.get(key); return line !== undefined && isOpen(line) ? line : undefined; };
  for (const { key } of runs) { const line = keep(key); if (line !== undefined) { next.set(key, line); used.add(line); } }
  const joins = ({ key, rests }: { key: string; rests: boolean }): boolean => rests && !next.has(key) && (anew ? (one || !reads(key)) && (!d.apart?.has(key) || was.has(key)) : was.has(key));
  if (one) for (const run of runs) { if (joins(run)) next.set(run.key, HANDLED); }
  for (let i = one ? runs.length : 0; i < runs.length;) {
    let end = i;
    while (end < runs.length && joins(runs[end]!) && (anew || was.get(runs[end]!.key) === was.get(runs[i]!.key))) end++;
    if (end - i > 1) {
      const those = runs.slice(i, end).map((x) => x.key);
      const line = those.map((k) => was.get(k)).find((x) => x !== undefined && !used.has(x)) ?? those.find((k) => !used.has(k)) ?? those[0]!;
      used.add(line);
      for (const k of those) next.set(k, line);
    }
    i = Math.max(end, i + 1);
  }
  d.folds = next;
  d.apart = undefined;
  d.foldsOf = d.first;
  return next;
}

/** His answer `m` to a decision of card `id` came since the card was drawn, or its reply did: that decision stays whole in front of him, wherever on the page the card is drawn now (a reply takes it to another group). */
export const answeredInFront = (id: string, m: string): boolean => { const was = drawn.get(id)?.first?.answers; return !!was && !was.has(m); };

/** The Request box `key` of card `id` stands in as it is drawn; none before the card was drawn. */
export const drawnRun = (id: string, key: string): string | undefined => drawn.get(id)?.first?.runs.get(key);

/**
 * What each box of card `id` was as first drawn: `isQuiet` one with nothing for him, `past` the keys behind Load earlier
 * by the rule now (read once the boxes have their Requests), `runOf` the Request a box belongs to. A box that joins later
 * goes into its Request at once: one Request is one card, before a reload and after it (2026-12-26: the answer to what he asked
 * in Request 3 stood in a second "Request 3" under Request 5, with one key too many). What he sent from a Request here is in
 * that one (sent-in-place.ts `run`): his own press put it there. One drawn already whose Request the agent says later stays
 * where it stands, and goes into it the next time the card is drawn anew.
 */
export function firstDrawn<B extends { key: string; ackId?: string; messages?: ReadonlyArray<{ id: string; text: string }> }>(id: string, { open, earlier }: { open: readonly B[]; earlier: readonly B[] }, isQuiet: (b: B, earlier: boolean) => boolean, past: () => readonly string[], runOf: (b: B) => string = (b) => b.key): FirstDrawn {
  const d = of(id);
  const boxes = [...open, ...earlier];
  const quiet = new Set([...open.filter((b) => isQuiet(b, false)), ...earlier.filter((b) => isQuiet(b, true))].map((b) => b.key));
  if (!d.first || justCleared(id) || releasedAt([id]) !== null || boxes.some((b) => !!b.ackId && releasedBoxAt(id, b.ackId) !== null)) {
    d.first = { lines: quiet, past: new Set(), runs: new Map(boxes.map((b) => [b.key, runOf(b)])) };
    d.first.past = new Set(past());
  } else {
    const { runs } = d.first;
    const sentIn = (b: B) => b.messages?.map((m) => sendOf(id, m)?.run).find((run) => run !== undefined);
    for (const b of boxes) if (!runs.has(b.key)) runs.set(b.key, sentIn(b) ?? runOf(b));
    // One with something for him again is drawn whole, and stays so.
    for (const k of d.first.lines) if (!quiet.has(k)) { d.first.lines.delete(k); d.first.past.delete(k); }
  }
  return d.first;
}

/** The merges a card that draws its whole time line (`on`) says on a line there, by id: as it was drawn, so one made while he looks at it is said, with its Undo, under its title till then. */
export const mergeIds = (t: Parameters<typeof mergesWithLine>[0] & { id: string }, on: boolean): ReadonlySet<string> | undefined =>
  (on ? new Set((drawn.get(t.id)?.first?.merges ?? mergesWithLine(t)).map((m) => m.id)) : undefined);
