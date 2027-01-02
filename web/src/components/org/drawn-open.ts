/**
 * What a card keeps while it is on the page (threads_keys_below): which lines he opened or shut, and what stands open in it and since when.
 * A list has to be readable while he works in it, so what is read or done in front of him stays where it stands, and what joins is drawn
 * whole. Which things stand is one rule (request-stands.ts), and its minute puts away what he is done with; this file only keeps its record.
 *
 * A drawing (`FirstDrawn`) ends (drawAnew) as he leaves the list and at his Hide all, and all it kept ends with it: a reason kept in a
 * place of its own outlived the others, and a grey card stood open for no reason he could see. Words he did not send keep their box open.
 *
 * Kept by thread in its list (`drawingOf`), as long as one card of it is there: a card that moves to another group is drawn anew
 * there in the same commit, and keeps this. The same thread in another list (its card in a chat, a pane he opens) is another drawing.
 */
import { useEffect } from 'react';
import { clearedAt, releasedAt, releasedBoxAt } from './ack-stay-release';
import { sameAsked } from './same-ask';
import { sendOf } from './sent-in-place';
import { useAckStaysList, NO_LIST, type AckStaysStore } from './ack-stay-store';

/** What stands open in one drawing and why (request-stands.ts). `since`: when it asked nothing of him any more; null, it still does. `due`: its minute is over. `freed`: it is in the line. */
export interface Stood { since: number | null; due?: boolean; freed?: boolean; /** An answer: the messages of his that stood over it. */ over?: readonly string[]; /** Words he was writing in the Request's own field, right under it, kept it open: his caret may be there still. */ field?: boolean }
/** What he turned in one drawing: each line he opened or folded (ALL_LINES: Expand all), and what stands open in it by its names. */
export interface Held { turns: Map<string, boolean>; stood: Map<string, Stood>; /** Words of his drawn in a line as it began, by their names (request-stands.ts waitsInLine); `linedShut`: it has begun; `waits`: since when one of them waits for an answer, and whether its minute is over. */ lined: Set<string>; /** What stands open for words he has not sent, by its names (unsent-in.ts). */ wrote: Set<string>; linedShut?: boolean; /** Words of his it has drawn, or that were taken back before it began (request-stands.ts takenBackHere). */ met?: Set<string>; waits?: { since: number; due?: boolean } | undefined; /** When this drawing took the place of another (his Hide all, or as he left); none: the card came to the page. */ again?: number; /** He opened the item of By conversation from its line: he reads all of it. */ opened?: boolean; /** Something he is done with stands open in it; none, and the next drawing goes on with it, so no row is drawn again for nothing. */ open?: boolean; /** Of an item of By conversation: the drawing that took this one's place. Kept with the item, for his Hide all may turn a decision's item into another one's, drawn by a component of its own. */ anew?: Held | undefined }
export const heldNow = (): Held => ({ turns: new Map(), stood: new Map(), lined: new Set(), wrote: new Set() });
/** What takes its place at his Hide all. */
export const heldAgain = (): Held => ({ ...heldNow(), again: Date.now() });

/** A card's messages as first drawn: the ones that started as a line, those behind Load earlier, and the Request each stands in (request-runs.ts). */
export interface FirstDrawn { held: Held; lines: Set<string>; past: Set<string>; runs: Map<string, string>; /** The question it asks him, and the name of its box. */ asked?: { box: string; asking: Asks } | undefined; /** The Request each message of his stood in. */ said: Map<string, string>; /** The boxes of words no agent had titled: they stand in the Request going on, till one is their own. */ guests: Set<string>; /** What came since is not yet drawn as the next drawing would: one done with since, or filed in another Request. */ behind?: boolean; /** The rows of his presses on decisions whose pictures an older drawing had (thread-decided.ts): the thread says them now. */ over?: ReadonlySet<object> }
/** `folds`: the line each Request he is done with stands behind, by its key; `foldsOf`: the drawing they were made for (null: made anew with the next). */
interface Drawn { /** The next drawing takes the place of one (drawAnew). */ anew?: boolean; /** Its rule folds it now, and it stands open since it was drawn so. */ outlived?: boolean | undefined; /** He opened the card itself from its line. */ shown?: boolean | undefined; /** The release (his Clear all, a clock's) this drawing was made for. */ released?: number | undefined; /** What the next drawing goes on with. */ next?: Held | undefined; cards: number; /** Of those, the cards themselves: an open one counts its boxes too. */ whole: number; open: boolean; first: FirstDrawn | null; folds: Map<string, string>; foldsOf: FirstDrawn | null }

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
  Object.assign(d, { first: null, open: false, shown: false, anew: true, next: first && !first.held.open ? first.held : undefined });
  tell(id);
  return () => { Object.assign(d, { first, folds, foldsOf, open, shown }); tell(id); };
}
/** A new drawing of card `id` would be another one: something he is done with stands open in it, or what came since is not in its place. Asked before anything on the page is read: most cards he scrolls past have nothing to fold. */
export function drawsOther(id: string): boolean {
  const d = drawn.get(id);
  return !!d && (!!d.shown || !!d.outlived || !!d.first && (!!d.first.held.open || !!d.first.behind));
}
/** The threads whose card a new drawing makes another one: how tall one stands now says nothing of it. */
export const drawnOtherwise = (): Set<string> => new Set([...drawn.keys()].filter(drawsOther).map(threadOf));
/** The next draw of card `id` starts a drawing: the pictures of what he did in the last one are over. */
export const endsDrawing = (id: string): boolean => !drawn.get(id)?.first;
/** Whether the picture of his press `row` is over in the drawing that stands. */
export const pictureOver = (id: string, row: object): boolean => !!drawn.get(id)?.first?.over?.has(row);
/** The minutes of the pictures `rows` are over: the thread says them from the next draw on. */
export function endPictures(id: string, rows: readonly object[]): void { const first = drawn.get(id)?.first; if (first && rows.length) first.over = new Set([...(first.over ?? []), ...rows]); }

/** How the cards his last Clear all let go were drawn, for its Undo. */
const atClear = new Map<string, { was: Pick<Drawn, 'open' | 'first' | 'folds' | 'foldsOf' | 'shown'>; /** What stood open, as it was: the Clear all ends each of them. */ stood: Map<string, Stood> }>();
/** His Clear all takes threads `ids`, or greyed messages of them, off the list, and folds them in every list of the page: how each is drawn is kept (`more`: beside what the same Clear all let go before). */
export function keepAtClear(ids: Iterable<string>, more: boolean): void {
  if (!more) atClear.clear();
  const these = new Set(ids);
  for (const [id, d] of drawn) if (these.has(threadOf(id)) && !(more && atClear.has(id))) atClear.set(id, { was: { open: d.open, first: d.first, folds: d.folds, foldsOf: d.foldsOf, shown: d.shown }, stood: new Map([...(d.first?.held.stood ?? [])].map(([name, x]) => [name, { ...x }])) });
}
/** Its Undo, for the cards it brings back: each is drawn as it was, what was whole whole and what was a line a line (an acknowledged Request that stood whole does not come back as its line). */
export function drawnAtClear(ids: Iterable<string>): void {
  const these = new Set(ids), back = [...atClear].filter(([id]) => these.has(threadOf(id)));
  for (const [id, { was, stood }] of back) { if (was.first) was.first.held.stood = stood; Object.assign(of(id), was); }
  atClear.clear();
  for (const [id] of back) tell(id);
}

/** The one line of the lighter card's foot (thread-light-foot.tsx). */
export const HANDLED = 'handled';

/**
 * Which line each Request of card `id` stands behind, by its key; none: it stands by itself. `runs` in their order, `rests`
 * one he is done with, `isOpen` whether a line is open now, `reads` whether he opened that Request by itself. Two or more side by side are one line.
 * They are put together as the card is drawn anew and stay so while he looks (worked out on every draw, a Reply
 * being typed in or a Request being read would fold away under him): an open line keeps every one of them, whatever comes in it; a
 * shut one lets go of what is for him again, and what stands on each side of it is a line of its own.
 * One whose result is still to come (`comes`) is put in none, and stays in the one it is in till the next drawing: it asks nothing of him.
 * `one`: they are all behind the one line at the card's foot (HANDLED, the lighter card), however few and wherever they stood; one he
 * opened there stays there.
 */
export function foldsOf(id: string, runs: readonly { key: string; rests: boolean; comes?: boolean }[], isOpen: (line: string) => boolean, reads: (key: string) => boolean, one = false): ReadonlyMap<string, string> {
  const d = of(id), anew = d.foldsOf !== d.first, was = d.folds, next = new Map<string, string>(), used = new Set<string>();
  const keep = (key: string): string | undefined => { const line = was.get(key); return line !== undefined && isOpen(line) ? line : undefined; };
  for (const { key } of runs) { const line = keep(key); if (line !== undefined) { next.set(key, line); used.add(line); } }
  const joins = ({ key, rests, comes }: { key: string; rests: boolean; comes?: boolean }): boolean => rests && !next.has(key) && (anew ? !comes && (one || !reads(key)) : was.has(key));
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
  if (d.first && runs.some((x) => x.comes && next.has(x.key))) d.first.held.open = true;
  d.folds = next;
  d.foldsOf = d.first;
  return next;
}

/** The Request box `key` of card `id` stands in as it is drawn; none before the card was drawn. */
export const drawnRun = (id: string, b: Placed): string | undefined => drawn.get(id)?.first?.runs.get(runBox(b));
/**
 * A box as its Request is kept by it. Every question of a card has the box key `decision`: each is its own by its name (`askOf`), or the next one
 * stood in the Request of the last. By when it was asked only where nothing names it: on a card two became, the box of one has the time of the other.
 */
interface Placed { key: string; kind?: string; at?: string | null; askOf?: string; asking?: Asks }
type Asks = { askId?: string; ask?: string };
const runBox = (b: Placed): string => (b.kind === 'decision' ? `${b.key}\n${b.askOf ?? b.at ?? ''}` : b.key);

/**
 * What each box of card `id` was as first drawn: `isQuiet` one with nothing for him, `past` the keys behind Load earlier
 * by the rule now (read once the boxes have their Requests), `runOf` the Request a box belongs to. A box that joins later
 * goes into its Request at once: one Request is one card, before a reload and after it. What he sent from a Request here is in
 * that one (sent-in-place.ts `run`): his own press put it there. One drawn already that an agent files in another Request stays
 * where it stands, and goes into it the next time the card is drawn anew. Words with no title of their own only stand in the Request going on
 * (`guest`): once an agent titles them they are a Request, at once, or two questions stood in one with one key for both.
 */
export function firstDrawn<B extends Placed & { ackId?: string; messages?: ReadonlyArray<{ id: string; text: string; asksNothing?: unknown }> }>(id: string, { open, earlier }: { open: readonly B[]; earlier: readonly B[] }, isQuiet: (b: B, earlier: boolean) => boolean, past: () => readonly string[], runOf: (b: B) => string = (b) => b.key, /** Its messages stand in Requests, where each thing's own minute folds it (request-stands.ts); elsewhere every release ends the drawing. */ inPlace = false, guest: (b: B) => boolean = () => false): FirstDrawn {
  const d = of(id);
  const boxes = [...open, ...earlier];
  const quiet = new Set([...open.filter((b) => isQuiet(b, false)), ...earlier.filter((b) => isQuiet(b, true))].map((b) => b.key));
  // Once for each release: he may open a line of it right after.
  const at = [clearedAt(threadOf(id)), ...(inPlace ? [] : [releasedAt([threadOf(id)]), ...boxes.map((b) => (b.ackId ? releasedBoxAt(threadOf(id), b.ackId) : null))])].reduce<number>((x, y) => Math.max(x, y ?? 0), 0);
  if (!d.first || at > (d.released ?? 0)) {
    const again = !!d.first || !!d.anew;
    d.anew = false;
    d.released = at || d.released;
    d.first = { held: (!d.first && d.next) || heldNow(), lines: quiet, past: new Set(), runs: new Map(boxes.map((b) => [runBox(b), runOf(b)])), said: new Map(boxes.flatMap((b) => (b.messages ?? []).map((m) => [m.id, runOf(b)] as const))), guests: new Set(boxes.filter(guest).map(runBox)) };
    d.next = undefined;
    d.first.held.lined.clear();
    d.first.held.linedShut = false;
    d.first.held.waits = undefined;
    if (again) d.first.held.again = Date.now();
    d.first.past = new Set(past());
  } else {
    const { runs, said, guests } = d.first;
    for (const b of boxes) if (guests.has(runBox(b)) && !guest(b)) { guests.delete(runBox(b)); runs.set(runBox(b), runOf(b)); for (const m of b.messages ?? []) said.set(m.id, runOf(b)); }
    const sentIn = (b: B) => b.messages?.map((m) => sendOf(threadOf(id), m)?.run).find((run) => run !== undefined);
    // Cut from words before it that an agent said ask nothing: all that is left of the Request it stood in, so it stands there till the next drawing.
    const stood = (b: B) => { const was = b.messages?.map((m) => said.get(m.id)).find((run) => run !== undefined); return was !== undefined && boxes.every((x) => runs.get(runBox(x)) !== was || (!!x.messages?.length && x.messages.every((m) => m.asksNothing))) ? was : undefined; };
    // The question before him put again under another message stays where he reads it, its options with his scroll and his caret, till the next drawing.
    const was = d.first.asked, putAgain = (b: B) => (was && b.kind === 'decision' && b.asking && sameAsked(was.asking, b.asking) && !boxes.some((x) => runBox(x) === was.box) ? runs.get(was.box) : undefined);
    for (const b of boxes) if (!runs.has(runBox(b))) { runs.set(runBox(b), sentIn(b) ?? putAgain(b) ?? stood(b) ?? runOf(b)); if (guest(b)) guests.add(runBox(b)); }
    // One with something for him again is drawn whole, and stays so.
    for (const k of d.first.lines) if (!quiet.has(k)) { d.first.lines.delete(k); d.first.past.delete(k); }
    d.first.behind = [...quiet].some((k) => !d.first!.lines.has(k)) || boxes.some((b) => runs.get(runBox(b)) !== runOf(b));
  }
  const asks = open.find((b) => b.kind === 'decision' && b.asking);
  d.first.asked = asks ? { box: runBox(asks), asking: asks.asking! } : undefined;
  return d.first;
}
