/**
 * The live reply as one row of the card's own rows (threads_card_stream; 2026-12-10 review of the
 * whole change, B1 and M1 to M5). From the first streamed words until the stored card takes over:
 *  1. the words' top edge, and the card's top, never move;
 *  2. nothing above the words changes: the card draws the stored thread (its title, state, head and
 *     latest line, description, task chips, his messages, a decision's choices), as stored, before
 *     and after the end line. The live side guesses nothing of the outcome: no state, no latest line,
 *     no room kept for either. Only the words grow, and "Writing" goes at the end line;
 *  3. the words are on screen once, as streamed (card-live-words.tsx StreamWords alone draws them);
 *  4. at the hand-over the stored card replaces the live one in one render (card-stream.ts useLiveFor).
 *
 *   stored thread `t` --------------------------------------> every reader of the card (unchanged)
 *        |  + the live slice (when the words began)
 *        v
 *   liveRowsThread (module-private use only): `t` with an answer filed where the store files it,
 *        |  its words a FILL no stored text is
 *        v
 *   the card's own row models (cardView, cardDrawn, the boxes), then liveRows: each row that holds
 *   the FILL is a typed live row (`live: true`), the FILL taken out of every field of it.
 *
 * Where the answer goes is the store's own rule, called, not copied (src/core/org/reply-part.ts):
 * under his messages the turn's part is filed under (partMessageIds, the store's one rule: the turn's
 * messages after his newest one with any answer, the nearest a page knows of what the last ended turn
 * read, and an earlier held one its result may fill; never one the session's queue still holds,
 * `queued`), else the node's own update, its description, as the store files a part that is not bare
 * holding words. Which of those it is the store decides only from the
 * end line (partWords: a working or waiting line over bare words moves only the state and latest
 * line); the live side draws nothing of the end line, so such a reply is drawn as the description until
 * the stored card takes over, which then draws no words there: a switch at the hand-over, accepted
 * (2026-12-10 brief D2), counted in card-stream-onscreen.spec.ts. The one thing it reads of the line
 * is whether it makes the words a full answer (an answered or done line: LiveCard.ends), which also
 * files them under his earlier messages still owed one (liveAnswers `full`), from that line on. Its time is after all the thread
 * holds (afterAll), so its row is the newest, as the stored one will be. Pure but for the memo hook.
 */
import { useMemo } from 'react';
import { heldFills, partMessageIds, partWords, REPLY_PART_MAX, turnMessages } from '../../../../src/core/org/reply-part';
import { replyEarlierOf } from '../../../../src/core/org/reply-earlier-of';
import { replyKeyOf } from '../../../../src/core/org/thread-reply-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { LiveFor } from './card-stream';

/** A row of the card's models that is the answer being written: its words are the stream's, read by StreamWords alone. */
export interface LiveMark { live?: true }

/** Whether a row is the answer being written: a mark of the row models, never a field of the thread. */
export const isLive = (r: LiveMark): boolean => !!r.live;

/**
 * Whether one of the rows a card draws is the answer being written. None (a card that is asked, holds
 * its task's ask, or was acknowledged, whose body draws no entry and no description): the card draws
 * one live row of its own (card-live-words.tsx LiveOwnRow), so the words show exactly once (2026-12-10
 * review 2, F1). Pure.
 */
export const liveInRows = (drawn: ReadonlyArray<object | null | undefined>): boolean => drawn.some((r) => !!r && isLive(r as LiveMark));

/** The live answer's words in the rows thread only: never in a row handed out (liveRows takes it out). */
const FILL = '\u2063';

/** The words the store would write from the streamed `words`: the part as the chat shows it, capped (reply-part.ts partWords). Pure. */
export const liveWordsOf = (words: string): string => partWords({ part: words, state: 'answered' }, true, REPLY_PART_MAX).progress ?? '';

/**
 * His messages the live answer is filed under: the store's own rule, called (reply-part.ts
 * partMessageIds, which partAnswers calls at the turn's end), with the turn's start as near as a page
 * knows it, and a message the session's queue still holds never one the reply saw. `since`: when the
 * live words began (LiveFor.at). A message of his filed after that, with no answer, behind an earlier
 * one of his the turn may answer (none answered since), is not one the reply saw either, whether or
 * not the page has read its queue row yet (2026-12-11, thread-card-live-box.spec.ts: held one read
 * before its row, it took the words from the first question's box for a frame). The queue's list
 * names only the messages that wait, so the page cannot tell such a one the turn took from one whose
 * row it has not read: it draws the earlier state, and at the turn's end the stored card files what
 * the reply saw. His only open message is the turn's even when filed after the words began (a chat
 * send is filed as its turn runs: card-stream-onscreen.spec.ts). Pure.
 */
export function liveAnswers(t: Pick<OrgThread, 'messages' | 'replyAt' | 'reply' | 'reply_by' | 'queued' | 'state'>, sid: string | undefined, since?: string, full = false, held = true): OrgThreadMessage[] {
  const { turn, waiting } = liveTurnOf(t, sid, since);
  // The store's own types: the web's thread is the same record, read through the API (its messages come back as they went in).
  // `full`: the reply holds the thread's answered or done line and its words read on their own (card-stream-model.ts LiveCard.ends),
  // the turn's end rule: then also under each earlier message of his still owed one (reply-part.ts owedBefore), as the store files
  // them (live equals reload). Before that line, the set of every working turn: the words' top edge never moves on such a turn,
  // and moves once, when the answered line comes (review r1, M3; counted in card-stream-onscreen.spec.ts). `held` false: the
  // words fill no holding words here (liveHeldFills, the store's heldFills).
  const ids = new Set(partMessageIds(t as unknown as Parameters<typeof partMessageIds>[0], turn, (m) => !waiting.has(m.id), undefined, full, held));
  return t.messages.filter((m) => ids.has(m.id));
}

/** The turn's window on thread `t` as near as a page knows it, and his messages it never saw (liveAnswers). Pure. */
function liveTurnOf(t: Pick<OrgThread, 'messages' | 'queued'>, sid: string | undefined, since?: string): { turn: { after?: string; upTo: string }; waiting: Set<string> } {
  const waiting = new Set(sid ? t.queued?.[sid] ?? [] : []);
  // What the last ended turn saw, as near as a page knows it (the store reads the session's read mark):
  // his newest message with any answer, holding words included. None: the store's own rule for a turn
  // with no start known.
  const read = t.messages.filter((m) => m.via !== 'letter' && m.answer).reduce((a, m) => (m.at > a ? m.at : a), '');
  let open = false;
  for (const m of t.messages) {
    if (m.via === 'letter' || m.answer || m.at <= read || waiting.has(m.id)) continue;
    if (since && open && m.at > since) waiting.add(m.id);
    else open = true;
  }
  return { turn: { upTo: '\uffff', ...(read ? { after: read } : {}) }, waiting };
}

/**
 * Whether the live words on thread `t` may fill holding words there: the store's own rule (reply-part.ts heldFills, which
 * partAnswers calls at the turn's end), read over the threads the page holds (`all`) with each one's turn window as
 * liveAnswers reads it. `lined`: every thread the turn's lines name so far (lib/card-stream.ts lineThreads), `t` too.
 * So a turn that answered his question on another thread with no line there draws no words under `t`'s holding words,
 * as the stored card files none (QA r28, 2026-12-13: live equals stored). Pure.
 */
export function liveHeldFills(t: OrgThread, all: readonly OrgThread[], lined: ReadonlySet<string>, sid: string | undefined, since?: string): boolean {
  const his = (x: OrgThread) => { const w = liveTurnOf(x, sid, since); return turnMessages(x as unknown as Parameters<typeof turnMessages>[0], w.turn, (m) => !w.waiting.has(m.id)); };
  const threads = all.some((x) => x.id === t.id) ? all : [t, ...all];
  return heldFills(t, threads, lined, his);
}

/**
 * Thread `t` as the card's head reads it (its state word and dot, `data-state`, its latest line)
 * while a reply is written (`live`): worked on, with no latest line of its own, from the first live
 * frame until the stored card takes over, as the stored card reads once his follow-up is filed (the
 * node's move, threads-model.ts fileMessage). So the head is one whether the page holds the row with
 * his follow-up before the first words or after them (2026-12-11: the words drew first, then the
 * row moved the head from "answered" to "working"). `t` itself when nothing is written. Pure.
 */
export function liveHeadOf<T extends Pick<OrgThread, 'state' | 'latest' | 'latest_at'>>(t: T, live: object | null): T {
  if (!live) return t;
  const { latest: _l, latest_at: _a, ...rest } = t;
  return { ...rest, state: 'working' } as T;
}

/** The thread the card's row models are built from while a reply is written. */
export interface LiveRowsThread { t: OrgThread }

/**
 * Thread `t` with the answer being written filed as the store files it (see the header): for the row
 * models only, never handed to a reader of the card. Pure.
 */
export function liveRowsThread(t: OrgThread, live: Pick<LiveFor, 'at' | 'ends' | 'held'>, sid?: string): LiveRowsThread {
  const at = afterAll(t, live.at);
  const on = new Set(liveAnswers(t, sid, live.at || undefined, !!live.ends, live.held !== false).map((m) => m.id));
  const answer: NonNullable<OrgThreadMessage['answer']> = { text: FILL, at, part: true, ...(sid ? { sid } : {}) };
  if (on.size) return { t: { ...t, messages: t.messages.map((m) => (on.has(m.id) ? { ...m, answer } : m)) } };
  const next: OrgThread = { ...t, reply: FILL, replyIs: 'reply', replyAt: at };
  delete next.replyWhole; delete next.replyEarlier; delete next.replyKey;
  // A stored description he has not read stays readable beside the words, as the store keeps it at the
  // turn's end (reply-earlier-of.ts replyEarlierOf, the store's own rule, called), tied to this `reply`.
  const earlier = replyEarlierOf(t as unknown as Parameters<typeof replyEarlierOf>[0], '');
  if (earlier) { next.replyEarlier = earlier; next.replyKey = replyKeyOf(FILL); }
  return { t: next };
}

/** `at`, or a moment after the newest time thread `t` holds (his messages, their answers, its description, its latest line). Pure. */
function afterAll(t: OrgThread, at: string): string {
  const times = [t.replyAt, t.latest_at, ...t.messages.flatMap((m) => [m.at, m.answer?.at])].filter((x): x is string => !!x);
  const newest = times.reduce((a, b) => (b > a ? b : a), '');
  if (!newest || at > newest) return at;
  const ms = Date.parse(newest);
  return Number.isFinite(ms) ? new Date(ms + 1).toISOString() : at;
}

/** Whether `x` holds the FILL anywhere (a row and what it carries: its exchange, entry, answer). */
function holdsFill(x: unknown, depth = 0): boolean {
  if (typeof x === 'string') return x.includes(FILL);
  if (!x || typeof x !== 'object' || depth > 8) return false;
  return Object.values(x as object).some((v) => holdsFill(v, depth + 1));
}

/** `x` with every FILL in it taken out (a text that held it, composed or cut by a model, keeps the rest of its words). */
function withoutFill<X>(x: X, depth = 0): X {
  if (typeof x === 'string') return (x.includes(FILL) ? x.split(FILL).join('').trim() : x) as X;
  if (!x || typeof x !== 'object' || depth > 8) return x;
  if (Array.isArray(x)) return x.map((v) => withoutFill(v, depth + 1)) as X;
  return Object.fromEntries(Object.entries(x as object).map(([k, v]) => [k, withoutFill(v, depth + 1)])) as X;
}

/** One row of the models: a typed live row when it is the answer being written, its FILL out; else itself. Pure. */
export function liveRow<R extends object>(r: R): R & LiveMark {
  return holdsFill(r) ? { ...withoutFill(r), live: true } : r;
}

/** Rows of the models (liveRow each); the same array when none is live. Pure. */
export function liveRows<R extends object>(rows: readonly R[]): Array<R & LiveMark> {
  return rows.some((r) => holdsFill(r)) ? rows.map(liveRow) : (rows as Array<R & LiveMark>);
}

/** A card's boxes (thread-card-boxes-model.ts CardBoxes), each live box typed (liveRow); the same object when none is. Pure. */
export function liveBoxes<B extends object, X extends { decision: B | null; open: B[]; earlier: B[] }>(x: X): X {
  if (!holdsFill(x.decision) && !x.open.some((b) => holdsFill(b)) && !x.earlier.some((b) => holdsFill(b))) return x;
  return { ...x, decision: x.decision && liveRow(x.decision), open: liveRows(x.open), earlier: liveRows(x.earlier) };
}

/** The rows thread while a reply is written (liveRowsThread), null when nothing is. */
export function useLiveRowsThread(t: OrgThread, live: LiveFor | null, sid: string | undefined): LiveRowsThread | null {
  const at = live?.at;
  const ends = !!live?.ends;
  const held = live?.held;
  return useMemo(() => (at !== undefined ? liveRowsThread(t, { at, ends, ...(held === false ? { held } : {}) }, sid) : null), [t, at, ends, held, sid]);
}
