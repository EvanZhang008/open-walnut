/**
 * Compact (experiment `threads_compact`): several replies of the node he has not read, on one thread,
 * drawn as ONE combined reply. The agent said one thing at 03:05, corrected it at 03:20 and fixed it at
 * 07:40: three boxes to read to learn one thing. The combined reply says where it stands now first,
 * then what changed on the way; under it a fold shows each original reply whole with its time, and
 * one key acknowledges them all.
 *
 * The record is ONE optional field on the stored thread (`OrgThread.compact`), an added record and
 * nothing else. The rules, each one a function here (pure; the page imports this file by relative
 * path, so no node-only import):
 *
 *  1. Combining is not seeing. A compact marks nothing read: the combined reply is unread, and only
 *     his own Acknowledge reads its parts (the page's `ack_answers` of exactly those parts).
 *  2. Only replies he has not read go in (compactParts). One he read stays where it is.
 *  3. The originals are never deleted or rewritten. Undo takes the record off and the card is as before.
 *  4. Only the parts the record names (liveParts): a reply that comes later is a new unread reply of
 *     its own, outside the combined one. And only while the words still say what stands: the record
 *     is drawn while its NEWEST part is still an unread reply with the words it was written from, and
 *     two or more of its parts are (compactDrawnOf). He read the newest elsewhere, or the node wrote
 *     it anew: the card is drawn exactly as without a record. Reading an older part only shrinks it.
 *  5. A decision is never folded: the reply that asks his decision (the card's decision box) is never
 *     a part, and a card that holds its task's own ask is left as it is.
 *  6. Only when he or the node asks, from COMPACT_ASKED_MIN unread replies on one thread
 *     (compactRefusal): Walnut never combines by itself (it did until 2026-12-26; each message is
 *     his to read on its own). A record that holds counts as one reply he sees.
 *  7. The words are a model's, checked (thread-compact-facts.ts compactWords): no fact of the newest
 *     reply may be dropped and none may be added, else the newest reply's own words stand in. The
 *     fold shows every part either way.
 *  8. A compact he undid stays undone: the record is kept with `undone` and no words, never drawn.
 *     Only his own ask for that one thread combines those replies again. Every other run (the
 *     Organize key, a session, a run over the whole node) counts only the replies
 *     OUTSIDE the ones he undid, combines when those alone reach its threshold, and writes a record
 *     that names only them and keeps the undone ones beside it (`apart`), so they stay a box each
 *     (compactPlanOf). The memory goes once none of the replies he undid is unread
 *     (compactWithoutSpentUndo).
 *
 * What a part IS comes from the page's own rule, the open boxes of the card that carry an Acknowledge
 * (thread-card-boxes.ts, the file the page draws from), so the two never disagree: each part is named
 * by what that box's Acknowledge sends, `{ id, at }` (thread-answer-ack.ts AckSeen: his message's id,
 * or the node entry "opener" / "description", with the time of the words as drawn), and carries a
 * short mark of its words (`h`): an answer's words can be written anew at the same time (the same
 * turn end heard again with fuller words: thread-answer-write.ts replacesAnswer), and a record must
 * not go on standing for words it was not written from.
 * Guard: tests/web/thread-compact-parts-guard.test.ts.
 *
 * Every rule has an entry that takes the parts already worked out (partsOfBoxes, compactDrawnOf,
 * compactRefusalOf): the page hands in the boxes it drew, so a card's boxes are computed once per
 * draw. The entries that take a thread (compactDrawn, compactRefusal) work the boxes out themselves.
 */
import type { ThreadWriter } from './thread-message-types.js';
import { cardView, hasUnreadReply, type ViewThread } from './thread-view.js';
import { boxesOfCard, boxesWithDecision, type BoxKind, type CardBox, type CardBoxes } from './thread-card-boxes.js';
import { holdsHeld } from './held-marks.js';
import { isKnown } from './thread-known.js';
import { replyKeyOf } from './thread-reply-view.js';

export { COMPACT_TEXT_MAX, FACT_TOKEN_MAX, compactWords, compactWordsMiss, factsOf, type CompactMiss, type FactKind } from './thread-compact-facts.js';

/** The experiment's id (experimental.ts). */
export const COMPACT_ID = 'threads_compact';
/** The fewest unread replies on one thread that can be combined. */
export const COMPACT_ASKED_MIN = 2;
/** The record is drawn while this many of its parts are still unread replies. */
export const COMPACT_HOLD_MIN = 2;
/** The most parts one record names: what one Acknowledge can read (thread-answer-ack.ts ACK_ANSWERS_MAX). */
export const COMPACT_PARTS_MAX = 50;

/**
 * A part as the page's Acknowledge names it, with the mark of its words (`h`, partMark) on a part of
 * a stored record. A record written before the mark was kept has none: its part is told by `id` and
 * `at` alone.
 */
export interface CompactPartRef { id: string; at: string; h?: string }

/** The stored record (OrgThread.compact). */
export interface ThreadCompact {
  /** The combined words: where it stands now, then what changed on the way. Empty on an undone record. */
  text: string;
  /** The replies it combines, oldest first, each as its Acknowledge sends it. */
  parts: CompactPartRef[];
  /** When it was written; on an undone record, when he undid it. */
  at: string;
  by: ThreadWriter;
  /** Walnut combined them by itself: on records from before 2026-12-26 only, nothing writes it now. */
  auto?: true;
  /** The words are a model's that passed the check; false or absent: the newest reply's own words. */
  model?: boolean;
  /**
   * He undid it (rule 8): what is left is the memory of which replies he wants separate. No words, never
   * drawn, never counted as a record. A version that does not know the field drops a record with no
   * words on read (its normalizeCompact), so it never draws one either.
   */
  undone?: true;
  /**
   * On a record that stands: the replies he undid before it that were still unread when it was written
   * (rule 8). They are not among `parts`, each stays a box of its own, and the next run leaves them
   * out too. Never on an undone record (its `parts` are that memory).
   */
  apart?: CompactPartRef[];
}

/** One reply that may be combined: what its Acknowledge sends, and its words. */
export interface CompactPart extends CompactPartRef { text: string; kind: BoxKind }

/** What the rules read of a thread: the stored thread, or the page's copy of it. */
export type CompactThread = ViewThread & Parameters<typeof boxesOfCard>[0] & Parameters<typeof isKnown>[0] & {
  compact?: ThreadCompact;
  /** The card holds its task's own ask: as stored (`reportAsk`) and as a read projects it (`heldAsk`). */
  heldAsk?: unknown;
  reportAsk?: { at: string };
  /** Its decision is asked in a task; it is a task below's card (neither is the page's acknowledged card). */
  askedIn?: unknown;
  owner?: unknown;
};

/** Why a thread cannot be compacted now (compactRefusal). */
export const COMPACT_REFUSALS = ['closed', 'few', 'compacted'] as const;
export type CompactRefusal = typeof COMPACT_REFUSALS[number];
/** Why a run leaves a thread as it is: a refusal, or the replies it could combine are ones he undid (compactPlanOf). */
export type CompactPlanWhy = CompactRefusal | 'undone';

const keyOf = (p: CompactPartRef): string => `${p.id}\n${p.at}`;

/** The mark of a part's words: a short digest that tells words written anew from the same words. Pure. */
export const partMark = (text: string): string => replyKeyOf(text);
/** A part as a record names it: what its Acknowledge sends, and the mark of its words. */
export const partRef = (p: CompactPart): CompactPartRef => ({ id: p.id, at: p.at, h: partMark(p.text) });

/** A card of this thread may hold parts at all: open, and not holding its task's own ask. */
const mayHoldParts = (t: Pick<CompactThread, 'closed' | 'heldAsk' | 'reportAsk'>): boolean => !t.closed && !t.heldAsk && !t.reportAsk;

/**
 * The card's boxes as the Threads page draws them (OrgThreads.tsx): the thread's own view with the
 * reply as the card; an acknowledged card with no reply since draws no entry; a card that waits on his
 * decision has its decision box apart (never among the open ones), and gives that box the summary when
 * the decision has no words of its own, so the question is never read as a plain reply. Null: closed,
 * or a card that holds its task's own ask (its boxes are worked out from words only the page has).
 */
function pageBoxes(t: CompactThread, shared: ReadonlySet<string>, now: number): CardBoxes | null {
  if (!mayHoldParts(t)) return null;
  const card = cardView(t, shared, { reply: true });
  const known = !t.askedIn && !t.owner && isKnown(t) && !hasUnreadReply(t, {}, now);
  // A letter's or a Board choice's decision was asked after the boxes were drawn: a box of its own.
  const decision = t.state !== 'needs' ? false : holdsHeld(t, 'letter') || holdsHeld(t, 'choice') ? 'after' as const : true;
  const boxes = boxesOfCard(t, known ? { ...card, entries: [], waiting: [] } : card, shared, decision, now);
  return decision ? boxesWithDecision(boxes, {}, { ...(t.title ? { title: t.title } : {}), ...(t.ask ? { question: t.ask } : {}) }) : boxes;
}

/**
 * The parts among a card's open boxes: each box with an Acknowledge that is a reply written to its end
 * (never the decision's box, never the answer still being written, never the new words of a box held
 * above). The page hands in the open boxes it drew, the server the ones it worked out (compactParts):
 * one rule for both. None on a closed card or one that holds its task's own ask. Pure.
 */
export function partsOfBoxes(t: Pick<CompactThread, 'closed' | 'heldAsk' | 'reportAsk'>, open: ReadonlyArray<Pick<CardBox, 'ack' | 'live' | 'part' | 'kind' | 'text'>>): CompactPart[] {
  if (!mayHoldParts(t)) return [];
  return open.flatMap((b) => (b.ack && !b.live && !b.part && b.kind !== 'decision' ? [{ id: b.ack.id, at: b.ack.at, text: (b.text ?? '').trim(), kind: b.kind }] : []));
}

/** A row of a task below (its `owner`) as its task keeps it: the server's rule reads that record, which names no owner. Pure. */
export function storedOfRow(t: CompactThread): CompactThread {
  if (!t.owner) return t;
  const { owner: _owner, ...kept } = t;
  return kept as CompactThread;
}

/**
 * The unread replies of this thread that may be combined, oldest first: each with what its Acknowledge
 * sends and its words. Never the decision's reply, never one still being written, none on a closed
 * thread. Pure but for the switches the boxes read.
 */
export function compactParts(t: CompactThread, shared: ReadonlySet<string>, now: number): CompactPart[] {
  const boxes = pageBoxes(t, shared, now);
  return boxes ? partsOfBoxes(t, boxes.open) : [];
}

/**
 * The parts of a record that are still among `parts` (the unread replies now), in the record's order:
 * the same reply at the same time, with the words the record was written from where it kept their
 * mark. Pure.
 */
export function livePartsOf(parts: readonly CompactPart[], record: Pick<ThreadCompact, 'parts'> | undefined): CompactPartRef[] {
  if (!record?.parts.length) return [];
  const unread = new Map(parts.map((p) => [keyOf(p), p] as const));
  return record.parts.filter((r) => { const p = unread.get(keyOf(r)); return !!p && (r.h === undefined || r.h === partMark(p.text)); });
}

/** The parts of a stored record that are still unread replies of the thread now, in the record's order. */
export function liveParts(t: CompactThread, shared: ReadonlySet<string>, now: number): CompactPartRef[] {
  return t.compact?.parts.length ? livePartsOf(compactParts(t, shared, now), t.compact) : [];
}

/**
 * The record a card draws, with the parts still in it (each as its Acknowledge sends it), or null.
 * `parts`: the card's unread replies now (partsOfBoxes). None while the experiment is off (`on`: a
 * record written while it was on is ignored, the card as before), none for a compact he undid, and
 * none that no longer holds. It holds while its NEWEST part is still an unread reply with the same
 * time and the same words, and COMPACT_HOLD_MIN or more of its parts are: the combined words lead
 * with what the newest reply says, so once he read that reply elsewhere, or the node wrote it anew,
 * they would stand for words that are no longer there. Reading an older part only shrinks it.
 * Every reader that draws a combined reply asks this, never the field itself. Pure.
 */
export function compactDrawnOf(parts: readonly CompactPart[], record: ThreadCompact | undefined, on: boolean): { record: ThreadCompact; parts: CompactPartRef[] } | null {
  if (!on || !record || record.undone) return null;
  const live = livePartsOf(parts, record);
  if (live.length < COMPACT_HOLD_MIN || live[live.length - 1] !== record.parts[record.parts.length - 1]) return null;
  return { record, parts: live.map(({ id, at }) => ({ id, at })) };
}

/** compactDrawnOf for a thread whose boxes are not worked out yet. */
export function compactDrawn(t: CompactThread, shared: ReadonlySet<string>, now: number, on: boolean): { record: ThreadCompact; parts: CompactPartRef[] } | null {
  return on && t.compact && !t.compact.undone ? compactDrawnOf(compactParts(t, shared, now), t.compact, on) : null;
}

/** The record holds (compactDrawnOf with the experiment on). Otherwise the card is drawn as if there were none. */
export function compactHolds(t: CompactThread, shared: ReadonlySet<string>, now: number): boolean {
  return !!compactDrawn(t, shared, now, true);
}

/** The parts a new record would name: the unread replies now, the newest COMPACT_PARTS_MAX of them. */
export function partsToCompact(t: CompactThread, shared: ReadonlySet<string>, now: number): CompactPart[] {
  return compactParts(t, shared, now).slice(-COMPACT_PARTS_MAX);
}

/**
 * Why a thread cannot be compacted now, or null. `parts`: its unread replies now (partsOfBoxes).
 * Closed; a record that holds already covers every unread reply (`compacted`); fewer than `min`
 * replies he would see as separate, or a newest reply with no words to stand in for the combined ones
 * (`few`). A record that holds is one reply he sees, so a new reply beside it is two: he can ask for
 * them as one. A record that no longer holds, and a
 * compact he undid, count for nothing: the replies are counted plainly. Pure.
 */
export function compactRefusalOf(parts: readonly CompactPart[], t: Pick<CompactThread, 'closed' | 'compact'>, min: number): CompactRefusal | null {
  if (t.closed) return 'closed';
  const todo = parts.slice(-COMPACT_PARTS_MAX);
  const drawn = compactDrawnOf(parts, t.compact, true);
  const live = new Set(drawn?.parts.map(keyOf));
  const fresh = drawn ? todo.filter((p) => !live.has(keyOf(p))) : todo;
  if (drawn && !fresh.length) return 'compacted';
  if ((drawn ? 1 + fresh.length : todo.length) < min) return 'few';
  return todo[todo.length - 1]?.text ? null : 'few';
}

/** compactRefusalOf for a thread whose boxes are not worked out yet. */
export function compactRefusal(t: CompactThread, shared: ReadonlySet<string>, now: number, min: number): CompactRefusal | null {
  return t.closed ? 'closed' : compactRefusalOf(compactParts(t, shared, now), t, min);
}

/** The replies he undid on this thread (rule 8): an undone record's parts, or the ones a standing record keeps apart. Pure. */
export function undoneRefs(record: Pick<ThreadCompact, 'parts' | 'undone' | 'apart'> | undefined): readonly CompactPartRef[] {
  if (!record) return [];
  return record.undone ? record.parts : record.apart ?? [];
}

/**
 * The replies among `parts` (the unread replies now) that he undid: the same reply at the same time,
 * with the words it had then where the mark was kept. One written anew since is a new reply. Pure.
 */
export function undoneAmong(parts: readonly CompactPart[], record: ThreadCompact | undefined): CompactPartRef[] {
  const refs = undoneRefs(record);
  return refs.length ? livePartsOf(parts, { parts: refs as CompactPartRef[] }) : [];
}

/** What one run does with a thread: the replies its record would name and the ones it keeps apart, or why it leaves the thread. */
export interface CompactPlan { why: CompactPlanWhy | null; parts: CompactPart[]; apart: CompactPartRef[] }

/**
 * Rule 8, the one place a run decides: `parts` are the thread's unread replies now. `own`: his own
 * ask for this one thread, which goes over the compact he undid (every unread reply, nothing kept
 * apart). Any other run counts only the replies outside the ones he undid: those alone must reach
 * `min`, the record names only them, and the undone ones still unread are kept apart. Where only the
 * replies he undid keep it from combining, the reason is `undone`. Pure.
 */
export function compactPlanOf(parts: readonly CompactPart[], t: Pick<CompactThread, 'closed' | 'compact'>, min: number, own: boolean): CompactPlan {
  const apart = own ? [] : undoneAmong(parts, t.compact);
  const kept = new Set(apart.map(keyOf));
  const counted = kept.size ? parts.filter((p) => !kept.has(keyOf(p))) : parts;
  const why = compactRefusalOf(counted, t, min);
  if (!why) return { why, parts: counted.slice(-COMPACT_PARTS_MAX), apart: apart.slice(-COMPACT_PARTS_MAX) };
  // Too few only because of what he undid: with those replies counted the run would have combined.
  return { why: why === 'few' && kept.size && !compactRefusalOf(parts, t, min) ? 'undone' : why, parts: [], apart: [] };
}

/** compactPlanOf for a thread whose boxes are not worked out yet. */
export function compactPlan(t: CompactThread, shared: ReadonlySet<string>, now: number, min: number, own: boolean): CompactPlan {
  return t.closed ? { why: 'closed', parts: [], apart: [] } : compactPlanOf(compactParts(t, shared, now), t, min, own);
}

/**
 * The thread's record once the memory of his Undo is spent (rule 8): none of the replies he undid is
 * an unread reply any more (`parts`: its unread replies now). An undone record goes whole (undefined),
 * a standing one loses `apart`; the same record while the memory still names an unread reply, and on
 * a card whose replies cannot be told now (it holds its task's own ask). Pure.
 */
export function compactWithoutSpentUndo(t: Pick<CompactThread, 'closed' | 'heldAsk' | 'reportAsk' | 'compact'>, parts: readonly CompactPart[]): ThreadCompact | undefined {
  const record = t.compact;
  if (!record || !undoneRefs(record).length || (!t.closed && !mayHoldParts(t)) || undoneAmong(parts, record).length) return record;
  if (record.undone) return undefined;
  const { apart: _spent, ...rest } = record;
  return rest;
}

/** Two lists name the same parts in the same order, with the same words where both kept their mark. */
export function sameParts(a: readonly CompactPartRef[], b: readonly CompactPartRef[]): boolean {
  return a.length === b.length && a.every((p, i) => keyOf(p) === keyOf(b[i]!) && (p.h === undefined || b[i]!.h === undefined || p.h === b[i]!.h));
}

const isStr = (v: unknown): v is string => typeof v === 'string';
/** A mark of words as kept: a short string. */
const MARK_MAX = 32;
/** A list of parts as read from disk: the whole ones, each with its mark when it is one, at most COMPACT_PARTS_MAX. */
const refsOf = (raw: readonly unknown[]): CompactPartRef[] => (raw as Array<Partial<CompactPartRef> | null>)
  .filter((p): p is CompactPartRef => !!p && typeof p === 'object' && isStr(p.id) && !!p.id && isStr(p.at))
  .map((p) => ({ id: p.id, at: p.at, ...(isStr(p.h) && p.h && p.h.length <= MARK_MAX ? { h: p.h } : {}) })).slice(0, COMPACT_PARTS_MAX);

/**
 * A record read from disk (threads-model.ts normalizeThread): kept only whole, else dropped. A record
 * needs words; a compact he undid has none and needs one part (the memory of what he undid). Pure.
 */
export function normalizeCompact(raw: unknown): ThreadCompact | null {
  const x = raw as Partial<ThreadCompact> | null | undefined;
  if (!x || typeof x !== 'object' || !isStr(x.text) || !isStr(x.at) || !Number.isFinite(Date.parse(x.at)) || !isStr(x.by) || !x.by || !Array.isArray(x.parts)) return null;
  const undone = x.undone === true;
  if (!undone && !x.text.trim()) return null;
  const parts = refsOf(x.parts);
  if (parts.length < (undone ? 1 : COMPACT_HOLD_MIN)) return null;
  if (undone) return { text: '', parts, at: x.at, by: x.by as ThreadWriter, undone: true };
  const apart = Array.isArray(x.apart) ? refsOf(x.apart) : [];
  return { text: x.text, parts, at: x.at, by: x.by as ThreadWriter, ...(x.auto === true ? { auto: true as const } : {}), ...(typeof x.model === 'boolean' ? { model: x.model } : {}), ...(apart.length ? { apart } : {}) };
}

/** The record a reader may show or compare: none for a compact he undid (rule 8: that one is only a memory). Pure. */
export const compactRecordOf = (record: ThreadCompact | null | undefined): ThreadCompact | null => (record && !record.undone ? record : null);

/**
 * What Undo leaves of a record (rule 8): the parts he wants separate, when and by whom; no words. The
 * replies the record kept apart (an earlier Undo of his) stay in the memory, before its own parts. Pure.
 */
export function undoneRecord(record: ThreadCompact, at: string, by: ThreadWriter): ThreadCompact {
  const own = new Set(record.parts.map(keyOf));
  const parts = [...(record.apart ?? []).filter((p) => !own.has(keyOf(p))), ...record.parts].slice(-COMPACT_PARTS_MAX);
  return { text: '', parts, at, by, undone: true };
}

/**
 * The thread with no record: the record itself and the memory of an Undo (a record that names a
 * summary a merge rewrote; a test that compares a thread with what it was before). The same thread
 * when it has none. Pure.
 */
export function withoutCompact<T extends { compact?: ThreadCompact }>(t: T): T {
  if (t.compact === undefined) return t;
  const { compact: _c, ...rest } = t;
  return rest as T;
}
