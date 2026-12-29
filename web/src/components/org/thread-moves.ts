/**
 * A card that leaves a group on screen leaves a line in its place (2026-11-21, a review on his
 * data: his reply, a choice or Reopen moved a card to another group out of view with no word):
 * "Moved to Working “<title>” Show" for a few seconds, Show opening that group's fold and bringing
 * the card into view. On screen: Needs you always, a folded group only while he opened it
 * (OrgThreadsByState). One mechanism for
 * every move (his reply, a click, Reopen, Snooze, the node's own change, a snooze's end): the
 * groups are compared from one read to the next (OrgThreadsByState), never told by each action.
 * Pure but for the hook at the bottom.
 *
 * His own Acknowledge leaves no line (since 2026-11-25; until then "Moved to Acknowledged ... Show"
 * stood under a card he had just acknowledged, which was only noise): he made that move
 * himself, so it needs no notice. Read from the card (its `ackedAt` newer, or closed acked by him),
 * so his Acknowledge on another screen counts too. Every other own action that takes a card out of his
 * sight leaves none either while the page draws it as left by him (experiment threads_leave_at_once,
 * thread-left.ts: the card's `left`). So does a card his own press held greyed in its place when that
 * stay lets it go, by its clock or his Clear all (2026-12-11, measured on the deployed build: Clear all
 * on two cards left two lines, and when they went 6 s later every card below moved up 76 px, a second
 * move of the list): the greyed card said what he did while it stood. Read from the place (`stay`: the
 * list's stays, ack-stay-draw.ts stayHold), so every kind of stay of his is covered. News or his Undo
 * ending its grey keeps the card held (only its place), so a move then still leaves its line.
 *
 * Many closes at once fold to one line (2026-12-10, threads_node_closes_finished: a node may close a
 * batch of its finished cards in one go, and twenty lines in the group of what he had to read then went together
 * a few seconds later): more than MOVES_FOLD_OVER cards its node closed as finished that left one
 * group for one other are drawn as one "N moved to Done" line with its Show, in the same read
 * (foldMoves) or in lines standing together however they came (foldStanding). Three or fewer keep a
 * line each, as before.
 */
import { useLayoutEffect, useRef, useState } from 'react';
import { useLeanCallback } from '@/hooks/useLeanCallback';
import { FOLDED_GROUPS, FOR_HIM_GROUPS, type ThreadGroup } from '@open-walnut/thread-groups';
import './done-kind-switch';

/** Where a card stood: its group and its place in that group's list, and his last Acknowledge of it. `stay`: the list held it there, by his press (`his`) or else (StayHold). */
export interface ThreadPlace { group: ThreadGroup; index: number; title: string; acked?: string; left?: string; finished?: true; stay?: StayHold }

/** How the list holds a card in its place in one read (ack-stay-draw.ts stayHold): `his`, his press greys it there; `held`, any other stay. */
export type StayHold = 'his' | 'held';

/** His stay of the card let it go between two reads (held by his press, then by nothing): the move is his. Pure. */
export const releasedBetween = (was: ThreadPlace, now: ThreadPlace): boolean => was.stay === 'his' && !now.stay;

/** A card as the groups hold it: what a place reads of it. */
export interface PlacedCard { id: string; title: string; ackedAt?: string; closed?: { how?: string; by?: string; at?: string; why?: string }; choice?: unknown; letter?: unknown; left?: { at: string } }

/**
 * His last Acknowledge of a card: when it went to Acknowledged, or when his Acknowledge closed it.
 * A choice's or a letter's card has no Acknowledge (OrgThreads ThreadCard): his answer there closes
 * it the same way, and that move keeps its line ("Moved to Closed", thread-groups-folds.spec.ts). Pure.
 */
export function ackMark(t: PlacedCard): string | undefined {
  if (t.closed?.how === 'acked' && t.closed.by === 'human' && t.closed.at && !t.choice && !t.letter) return t.closed.at;
  return t.ackedAt;
}

/** He acknowledged the card, or took it away himself, between two reads: a move it made then is his own. Pure. */
export function ackedBetween(was: ThreadPlace | undefined, now: ThreadPlace | undefined): boolean {
  return (!!now?.acked && now.acked !== was?.acked) || (!!now?.left && now.left !== was?.left);
}
export type ThreadPlaces = ReadonlyMap<string, ThreadPlace>;

/** A card that left a group he was looking at, and where to. `ids`: a folded line's cards (foldMoves); its `id` is the line's own. */
/** `batch`: the cards of the finished closes standing with it, from one group to one other (foldStanding): its clock starts again as it grows. */
export interface ThreadMove { id: string; title: string; from: ThreadGroup; to: ThreadGroup; index: number; ids?: readonly string[]; batch?: number }

/** The cards a line stands for: its own, or a folded line's. Pure. */
export const cardsOf = (m: ThreadMove): readonly string[] => m.ids ?? [m.id];

/** More finished closes than this from one group to one other in one read draw one line (foldMoves). */
export const MOVES_FOLD_OVER = 3;

/**
 * The moves of one read with the finished closes folded: more than MOVES_FOLD_OVER cards its node
 * closed as finished (`places`' `finished`) that left one group for the same other one become one
 * line, standing where the first of them stood; any other move, and three or fewer, keep their own.
 * Pure.
 */
export function foldMoves(found: readonly ThreadMove[], places: ThreadPlaces): ThreadMove[] {
  const batches = new Map<string, ThreadMove[]>();
  for (const m of found) {
    if (!places.get(m.id)?.finished) continue;
    const k = `${m.from}>${m.to}`;
    batches.set(k, [...(batches.get(k) ?? []), m]);
  }
  const folded = [...batches.values()].filter((b) => b.length > MOVES_FOLD_OVER);
  if (!folded.length) return [...found];
  const inFold = new Set(folded.flat().map((m) => m.id));
  const lines = folded.map((b): ThreadMove => {
    const first = b.reduce((a, m) => (m.index < a.index ? m : a));
    return { id: `fold-${first.from}-${first.to}-${first.id}`, title: '', from: first.from, to: first.to, index: first.index, ids: b.map((m) => m.id) };
  });
  return [...found.filter((m) => !inFold.has(m.id)), ...lines];
}

/** How long the line stays (it fades over its last second, org-threads.css). */
export const MOVE_NOTE_MS = 6_000;

/** The groups whose cards are on screen: Needs you always, a folded one while open. Pure. */
export function shownGroups(opened: ReadonlySet<ThreadGroup>): ReadonlySet<ThreadGroup> {
  return new Set([...FOR_HIM_GROUPS, ...FOLDED_GROUPS.filter((g) => opened.has(g))]);
}

/** Every card's place, read from the groups as drawn; `stayOf`: how the list holds each card in this read (StayHold). Pure. */
export function placesOf(groups: Readonly<Record<ThreadGroup, ReadonlyArray<PlacedCard>>>, stayOf?: (id: string) => StayHold | undefined): Map<string, ThreadPlace> {
  const out = new Map<string, ThreadPlace>();
  for (const g of Object.keys(groups) as ThreadGroup[]) {
    groups[g].forEach((t, index) => {
      const acked = ackMark(t);
      const stay = stayOf?.(t.id);
      // Its node closed it as finished, saying why (src/core/org/thread-node-close.ts): such moves fold (foldMoves).
      const finished = !!t.closed?.why && t.closed.by !== 'human';
      out.set(t.id, { group: g, index, title: t.title, ...(acked ? { acked } : {}), ...(t.left ? { left: t.left.at } : {}), ...(finished ? { finished: true as const } : {}), ...(stay ? { stay } : {}) });
    });
  }
  return out;
}

/**
 * The cards that left a group on screen (`shown`), between two reads of the groups. A card new to
 * the list, one gone from it (deleted), one moved between two groups he was not looking at, one
 * his own Acknowledge moved, and one his stay let go (releasedBetween) leave no line. Pure.
 */
export function movesBetween(prev: ThreadPlaces, next: ThreadPlaces, shown: ReadonlySet<ThreadGroup>): ThreadMove[] {
  const out: ThreadMove[] = [];
  for (const [id, was] of prev) {
    const now = next.get(id);
    if (!now || now.group === was.group || !shown.has(was.group) || releasedBetween(was, now) || ackedBetween(was, now)) continue;
    out.push({ id, title: now.title, from: was.group, to: now.group, index: was.index });
  }
  return out;
}

/** What a pane compares the next read of its groups with. */
export interface MoveBase { places: ThreadPlaces; shown: ReadonlySet<ThreadGroup>; epoch: number }

/**
 * The lines on show after the groups are read again (useThreadMoves): the new moves from a group on
 * screen in both reads added (none across a read that caught the pane up, `epoch` moved), each
 * replacing an older line of its card. Every line kept names where its card is now: a card that
 * moved on again out of sight (Closed, then the server keeps it open in Acknowledged; a review on
 * his data: the line said Closed while the card sat in Acknowledged) gets its new group, and a card
 * back where it left, or gone from the list, takes its line away, and so does folding the group
 * the line stands in (opening another group keeps it). Returns `lines` itself when nothing changed.
 * Pure.
 */
export function stepMoves(was: MoveBase | null, now: MoveBase, lines: ThreadMove[]): ThreadMove[] {
  if (!was) return lines;
  const both = new Set([...now.shown].filter((g) => was.shown.has(g)));
  const found = was.epoch === now.epoch ? foldMoves(movesBetween(was.places, now.places, both), now.places) : [];
  const moved = new Set(found.flatMap(cardsOf));
  const kept = lines.flatMap((m) => {
    // A folded line stays while one of its cards is still away from the group it left and moved no more.
    if (m.ids) return !now.shown.has(m.from) || m.ids.some((id) => moved.has(id)) || !m.ids.some((id) => { const at = now.places.get(id); return !!at && at.group !== m.from; }) ? [] : [m];
    const at = now.places.get(m.id);
    if (!at || at.group === m.from || !now.shown.has(m.from) || moved.has(m.id) || ackedBetween(was.places.get(m.id), at)) return [];
    return [at.group === m.to && at.title === m.title ? m : { ...m, to: at.group, title: at.title }];
  });
  const same = kept.length === lines.length && kept.every((m, i) => m === lines[i]);
  return same && !found.length ? lines : foldStanding([...kept, ...found], now.places);
}

/**
 * The lines standing, with the finished closes folded by what stands now, never by the read that
 * brought them (2026-12-10, QA: closes 2 s apart, or back to back, each left its own line, and a
 * sweep of fifty stood as fifty): more than MOVES_FOLD_OVER cards its node closed as finished, from
 * one group to one other, in lines standing together draw as one line. A fold standing keeps its id
 * and takes the new cards in; it stands at the highest place of its cards. Lines of such closes that
 * do not fold yet carry their batch's count (`batch`), so a new close starts every line's clock again
 * and closes 2 s apart stand together until they fold (each line alone goes after MOVE_NOTE_MS, before
 * a fourth came). A copy of `lines` with nothing to change. Pure.
 */
export function foldStanding(lines: readonly ThreadMove[], places: ThreadPlaces): ThreadMove[] {
  const batches = new Map<string, ThreadMove[]>();
  for (const m of lines) {
    if (!cardsOf(m).every((id) => places.get(id)?.finished)) continue;
    const k = `${m.from}>${m.to}`;
    batches.set(k, [...(batches.get(k) ?? []), m]);
  }
  const merge = [...batches.values()].filter((b) => b.length > 1 && b.reduce((n, m) => n + cardsOf(m).length, 0) > MOVES_FOLD_OVER);
  if (!merge.length) return withBatch(lines, batches);
  const gone = new Set(merge.flat());
  const folds = merge.map((b): ThreadMove => {
    const kept = b.find((m) => m.ids) ?? null;
    const first = b.reduce((a, m) => (m.index < a.index ? m : a));
    const ids = b.flatMap(cardsOf);
    return { id: kept?.id ?? `fold-${first.from}-${first.to}-${first.id}`, title: '', from: first.from, to: first.to, index: first.index, ids };
  });
  return withBatch([...lines.filter((m) => !gone.has(m)), ...folds], batches);
}

/**
 * The lines on show: each new move replaces an older line of the same card, a card back in the
 * group it left takes its line away, and each line goes after MOVE_NOTE_MS (OrgThreadsByState
 * MoveNote). A fold opened or closed is not a move: only a group on screen in both reads gives lines.
 * Nor while `epoch` (useThreadsCatchUp) moves: a read that caught the pane up after it was away
 * (its first read on opening, a reconnect) brings changes he never saw happen, so it only sets
 * where each card stands (a review: reopening Threads showed a burst of lines for old moves).
 * `stayOf` (placesOf) is read as the groups are: a stay's end is read only with the groups it changes.
 */
export function useThreadMoves(groups: Readonly<Record<ThreadGroup, ReadonlyArray<PlacedCard>>>, shown: ReadonlySet<ThreadGroup>, epoch = 0, stayOf?: (id: string) => StayHold | undefined): {
  moves: ThreadMove[]; dismiss: (id: string) => void;
} {
  const prev = useRef<MoveBase | null>(null);
  const [moves, setMoves] = useState<ThreadMove[]>([]);
  const stayNow = useRef(stayOf);
  useLayoutEffect(() => { stayNow.current = stayOf; });
  // A layout effect: the line is drawn in the frame its card leaves. A passive one drew it a commit
  // later, so a frame could show neither, and the focus the card held was handed on before its line
  // was there to take it (OrgThreadsByState keepFocusHome; 2026-11-25, a group's head got it).
  useLayoutEffect(() => {
    const was = prev.current;
    const now: MoveBase = { places: placesOf(groups, stayNow.current), shown, epoch };
    prev.current = now;
    setMoves((xs) => stepMoves(was, now, xs));
  }, [groups, shown, epoch]);
  const dismiss = useLeanCallback((id: string) => setMoves((xs) => xs.filter((m) => m.id !== id)), []);
  return { moves, dismiss };
}

/** Each line of a batch of finished closes that does not fold, with its batch's count (`m` itself when it says it already). Pure. */
function withBatch(lines: readonly ThreadMove[], batches: ReadonlyMap<string, ThreadMove[]>): ThreadMove[] {
  const count = new Map<ThreadMove, number>();
  for (const b of batches.values()) if (b.length > 1) { const n = b.reduce((k, m) => k + cardsOf(m).length, 0); for (const m of b) count.set(m, n); }
  return lines.map((m) => { const n = count.get(m); return n === undefined || m.batch === n ? m : { ...m, batch: n }; });
}
