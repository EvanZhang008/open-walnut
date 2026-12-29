/**
 * What he has in front of him stays as it is drawn (threads_keys_below; 2026-12-23, the user: "this page must be
 * static ... why must it collapse?", "just gray out"). One rule for a card and for each message of it: it starts
 * as one line, or behind Load earlier, only when it had nothing for him as the page first drew the card. Whatever
 * is done or read later (his press, his Reply, a read in the chat, the agent), what was drawn whole stays
 * whole, and a message that joins is drawn whole. It folds by his own fold, his Clear all, or the next time the page draws the card anew.
 *
 * One rule says whether a thing he is done with stands open, and all it asks is kept here, on the drawing (`FirstDrawn`): it is a
 * line, unless he was done with it while this drawing stood in front of him, or opened it in it (`turns`: by itself, or by Expand all).
 * The drawing ends (drawAnew) as the card leaves his sight, as he comes back from elsewhere, and at his Clear all, and all of that
 * ends with it, so nothing is left to stand open (2026-12-28, the user: "grey already, why does it not hide? I press Clear all, it does
 * not clear"; each reason was kept in a place of its own, and each of these ends knew some of them). Words he did not send keep their own box open.
 *
 * Kept by thread in its list (`drawingOf`), as long as one card of it is there: a card that moves to another group is drawn anew
 * there in the same commit, and keeps this. The same thread in another list (its card in a chat, a pane he opens) is another drawing: until
 * 2026-12-29 the list he entered went on with what stood open in the chat, grey and whole.
 */
import { useEffect } from 'react';
import { clearedAt, releasedAt, releasedBoxAt } from './ack-stay-release';
import { sendOf } from './sent-in-place';
import { useAckStaysList, NO_LIST, type AckStaysStore } from './ack-stay-store';

/** What he turned in one drawing: each line he opened or folded (ALL_LINES: Expand all), and which handled messages stand in a line. */
export interface Held { turns: Map<string, boolean>; read: Map<string, boolean>; /** It stands again after another one (an Undo, a fold taken back): each message as it was. */ again?: boolean; /** Something he is done with stands open in it; none, and the next drawing goes on with it, so no row is drawn again for nothing. */ open?: boolean }
export const heldNow = (): Held => ({ turns: new Map(), read: new Map() });

/** A card's messages as first drawn: the ones that started as a line, those behind Load earlier, and the Request each stands in (request-runs.ts). */
export interface FirstDrawn { held: Held; lines: Set<string>; past: Set<string>; runs: Map<string, string>; /** The Request each message of his stood in. */ said: ReadonlyMap<string, string>; /** What came since is not yet drawn as the next drawing would: one done with since, or filed in another Request. */ behind?: boolean; /** His answers to decisions of the card, and whether each waited for a reply (answeredInFront, waitedAsDrawn). */ answers?: ReadonlyMap<string, boolean>; /** The Requests he was done with as it started, by their keys, and the boxes each had: each is a line. */ done?: ReadonlyMap<string, ReadonlySet<string>>; /** The rows of his presses on decisions whose pictures an older drawing had (thread-decided.ts): the thread says them now. */ over?: ReadonlySet<object> }
/** `folds`: the line each Request he is done with stands behind, by its key; `foldsOf`: the drawing they were made for (null: made anew with the next). */
interface Drawn { /** Its rule folds it now, and it stands open since it was drawn so. */ outlived?: boolean | undefined; /** He opened the card itself from its line. */ shown?: boolean | undefined; /** The release (his Clear all, a clock's) this drawing was made for. */ released?: number | undefined; /** What the next drawing goes on with. */ next?: Held | undefined; cards: number; /** Of those, the cards themselves: an open one counts its boxes too. */ whole: number; open: boolean; first: FirstDrawn | null; folds: Map<string, string>; foldsOf: FirstDrawn | null; /** Requests in his view as those were asked to be made anew: each stays by itself. */ apart?: ReadonlySet<string> | undefined }

const lists = new WeakMap<AckStaysStore, number>();
let count = 0;
/** What the drawing of thread `id` in `list` is kept by, everywhere below; outside a list, the thread's own id. */
export function drawingOf(list: AckStaysStore, id: string): string {
  if (!id || list === NO_LIST) return id;
  const n = lists.get(list) ?? ++count;
  lists.set(list, n);
  return `${n}\n${id}`;
}
export const useDrawingOf = (id: string): string => drawingOf(useAckStaysList(), id);
/** The thread of a drawing: what a press, a Clear all and a send are kept by. */
const threadOf = (drawing: string): string => drawing.slice(drawing.indexOf('\n') + 1);

const drawn = new Map<string, Drawn>();
const of = (id: string): Drawn => drawn.get(id) ?? drawn.set(id, { cards: 0, whole: 0, open: false, first: null, folds: new Map(), foldsOf: null }).get(id)!;

/** Holds what is kept of `id` while a card of it is on the page (none for ''). `whole`: this is the card, not the boxes in it. */
export function useDrawnOpen(id: string, whole = false): void {
  useEffect(() => {
    if (!id) return;
    const d = of(id);
    d.cards++;
    if (whole) d.whole++;
    return () => { d.cards--; if (whole) d.whole--; setTimeout(() => { if (!d.cards && drawn.get(id) === d) drawn.delete(id); }, 0); };
  }, [id, whole]);
}

/** Card `id` starts afresh, though one of it is on the page (the Time view, each time he comes to it). Not while another list draws it too: it would fold there under his eyes. One there may be the view he just left, still to be taken off the page. */
export function startAnew(id: string): void {
  const d = drawn.get(id);
  if (d && d.whole < 2) { d.open = false; d.shown = false; d.first = null; }
}

/** Whether card `id` is drawn folded: `folds` as the rule says now, `own` when by his own fold. Drawn open once, its word no longer folds it (see the header). */
export function cardFolds(id: string, folds: boolean, own: boolean): boolean {
  const d = of(id);
  d.outlived = folds && !own && d.open && releasedAt([threadOf(id)]) === null;
  if (d.outlived) return false;
  d.open = !folds;
  // Folded, it is drawn anew as he opens it again.
  if (folds) d.first = null;
  return folds;
}

/** What draws card `id` by its drawing hears here that it ended: a state of its own, so all of it is one commit. */
const hears = new Map<string, Set<() => void>>();
export function useDrawnAnew(id: string, hear: () => void): void {
  useEffect(() => {
    if (!id) return undefined;
    const all = hears.get(id) ?? hears.set(id, new Set()).get(id)!;
    all.add(hear);
    return () => { all.delete(hear); if (!all.size) hears.delete(id); };
  }, [id, hear]);
}
const tell = (id: string): void => { for (const hear of [...(hears.get(id) ?? [])]) hear(); };

/** He opened card `id` from its line: it stands open for this drawing of it. */
export const noteShown = (id: string): void => { of(id).shown = true; };
export const isShown = (id: string): boolean => !!drawn.get(id)?.shown;

/**
 * The card is drawn anew: what he is done with folds, however it came to stand open. Only where he cannot see it happen
 * (request-folds.tsx: the card out of his sight, or he was elsewhere in Walnut), or at his Clear all. Returns the way back, for a
 * fold that would have moved the line he reads.
 */
export function drawAnew(id: string): () => void {
  const d = of(id), { first, folds, foldsOf, open, shown } = d;
  Object.assign(d, { first: null, open: false, shown: false, next: first && !first.held.open ? first.held : undefined });
  tell(id);
  return () => { if (first) first.held.again = true; Object.assign(d, { first, folds, foldsOf, open, shown }); tell(id); };
}
/** A new drawing of card `id` would be another one: something he is done with stands open in it, or what came since is not in its place. Asked before anything on the page is read: most cards he scrolls past have nothing to fold. */
export function drawsOther(id: string): boolean {
  const d = drawn.get(id);
  return !!d && (!!d.shown || !!d.outlived || !!d.first && (!!d.first.held.open || !!d.first.behind));
}
/** The next draw of card `id` starts a drawing: the pictures of what he did in the last one are over. */
export const endsDrawing = (id: string): boolean => !drawn.get(id)?.first;
/** Whether the picture of his press `row` is over in the drawing that stands. */
export const pictureOver = (id: string, row: object): boolean => !!drawn.get(id)?.first?.over?.has(row);

/** How the cards his last Clear all let go were drawn, for its Undo. */
const atClear = new Map<string, Pick<Drawn, 'open' | 'first' | 'folds' | 'foldsOf' | 'shown'>>();
/** His Clear all takes threads `ids`, or greyed messages of them, off the list, and folds them in every list of the page: how each is drawn is kept (`more`: beside what the same Clear all let go before). */
export function keepAtClear(ids: Iterable<string>, more: boolean): void {
  if (!more) atClear.clear();
  const these = new Set(ids);
  for (const [id, d] of drawn) if (these.has(threadOf(id)) && !(more && atClear.has(id))) atClear.set(id, { open: d.open, first: d.first, folds: d.folds, foldsOf: d.foldsOf, shown: d.shown });
}
/** Its Undo, for the cards it brings back: each is drawn as it was, what was whole whole and what was a line a line (2026-12-26: a Request he had acknowledged came back as its line). */
export function drawnAtClear(ids: Iterable<string>): void {
  const these = new Set(ids), back = [...atClear].filter(([id]) => these.has(threadOf(id)));
  for (const [id, was] of back) { if (was.first) was.first.held.again = true; Object.assign(of(id), was); }
  atClear.clear();
  for (const [id] of back) tell(id);
}

/** Boxes `keys` of card `id`, done with by no press of his while he looks (the agent, his phone), are lines from now. Only where he does not see them; the Requests he does see (`seen`) stay as they are drawn. Returns the way back. */
export function foldBoxes(id: string, keys: readonly string[], seen: ReadonlySet<string> = new Set()): () => void {
  const d = of(id), { first, folds, foldsOf } = d, added = keys.filter((k) => first && !first.lines.has(k));
  const were = first?.done;
  for (const k of added) first!.lines.add(k);
  if (first && added.length) { const done = new Map(were); for (const k of added) { const run = first.runs.get(k); if (run !== undefined) done.set(run, new Set([...(done.get(run) ?? []), k])); } first.done = done; }
  d.foldsOf = null;
  d.apart = seen;
  return () => { for (const k of added) first!.lines.delete(k); if (first && added.length) { if (were) first.done = were; else delete first.done; } Object.assign(d, { folds, foldsOf }); };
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

/** His answer `m` to a decision of card `id` came since the card was drawn: that decision stays whole in front of him, wherever on the page the card is drawn now (a reply takes it to another group). */
export const answeredInFront = (id: string, m: string): boolean => { const was = drawn.get(id)?.first?.answers; return !!was && !was.has(m); };
/** It waited for a reply as the card was drawn, whatever came since. */
export const waitedAsDrawn = (id: string, m: string): boolean => !!drawn.get(id)?.first?.answers?.get(m);

/** The Request box `key` of card `id` stands in as it is drawn; none before the card was drawn. */
export const drawnRun = (id: string, b: Placed): string | undefined => drawn.get(id)?.first?.runs.get(runBox(b));
/** A box as its Request is kept by it. Every question of a card has the box key `decision`: each is its own by when it was asked, or the next one stood in the Request of the last. */
interface Placed { key: string; kind?: string; at?: string | null }
const runBox = (b: Placed): string => (b.kind === 'decision' ? `${b.key}\n${b.at ?? ''}` : b.key);

/**
 * What each box of card `id` was as first drawn: `isQuiet` one with nothing for him, `past` the keys behind Load earlier
 * by the rule now (read once the boxes have their Requests), `runOf` the Request a box belongs to. A box that joins later
 * goes into its Request at once: one Request is one card, before a reload and after it (2026-12-26: the answer to what he asked
 * in Request 3 stood in a second "Request 3" under Request 5, with one key too many). What he sent from a Request here is in
 * that one (sent-in-place.ts `run`): his own press put it there. One drawn already whose Request the agent says later stays
 * where it stands, and goes into it the next time the card is drawn anew.
 */
export function firstDrawn<B extends Placed & { ackId?: string; messages?: ReadonlyArray<{ id: string; text: string; asksNothing?: unknown }> }>(id: string, { open, earlier }: { open: readonly B[]; earlier: readonly B[] }, isQuiet: (b: B, earlier: boolean) => boolean, past: () => readonly string[], runOf: (b: B) => string = (b) => b.key): FirstDrawn {
  const d = of(id);
  const boxes = [...open, ...earlier];
  const quiet = new Set([...open.filter((b) => isQuiet(b, false)), ...earlier.filter((b) => isQuiet(b, true))].map((b) => b.key));
  // Once for each release: he may open a line of it right after his press.
  const at = [clearedAt(threadOf(id)), releasedAt([threadOf(id)]), ...boxes.map((b) => (b.ackId ? releasedBoxAt(threadOf(id), b.ackId) : null))].reduce<number>((x, y) => Math.max(x, y ?? 0), 0);
  if (!d.first || at > (d.released ?? 0)) {
    d.released = at || d.released;
    d.first = { held: (!d.first && d.next) || heldNow(), lines: quiet, past: new Set(), runs: new Map(boxes.map((b) => [runBox(b), runOf(b)])), said: new Map(boxes.flatMap((b) => (b.messages ?? []).map((m) => [m.id, runOf(b)] as const))) };
    d.next = undefined;
    d.first.past = new Set(past());
  } else {
    const { runs, said } = d.first;
    const sentIn = (b: B) => b.messages?.map((m) => sendOf(threadOf(id), m)?.run).find((run) => run !== undefined);
    // Cut from words before it that an agent said ask nothing: all that is left of the Request it stood in, so it stands there till the next drawing.
    const stood = (b: B) => { const was = b.messages?.map((m) => said.get(m.id)).find((run) => run !== undefined); return was !== undefined && boxes.every((x) => runs.get(runBox(x)) !== was || (!!x.messages?.length && x.messages.every((m) => m.asksNothing))) ? was : undefined; };
    for (const b of boxes) if (!runs.has(runBox(b))) runs.set(runBox(b), sentIn(b) ?? stood(b) ?? runOf(b));
    // One with something for him again is drawn whole, and stays so.
    for (const k of d.first.lines) if (!quiet.has(k)) { d.first.lines.delete(k); d.first.past.delete(k); }
    d.first.behind = [...quiet].some((k) => !d.first!.lines.has(k)) || boxes.some((b) => runs.get(runBox(b)) !== runOf(b));
  }
  return d.first;
}
