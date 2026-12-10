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
 * under his messages the turn answers (turnMessages, `after` his newest message a result answers, the
 * nearest a page knows of what the last ended turn read; with none, the store's rule for a turn whose
 * start is unknown: his newest still waiting; never one the session's queue still holds, `queued`), else the node's own update, its description, as the store
 * files a part that is not bare holding words. Which of those it is the store decides only from the
 * end line (partWords: a working or waiting line over bare words moves only the state and latest
 * line); the live side never reads the end line, so such a reply is drawn as the description until
 * the stored card takes over, which then draws no words there: a switch at the hand-over, accepted
 * (2026-12-10 brief D2), counted in card-stream-onscreen.spec.ts. Its time is after all the thread
 * holds (afterAll), so its row is the newest, as the stored one will be. Pure but for the memo hook.
 */
import { useMemo } from 'react';
import { partWords, REPLY_PART_MAX, turnMessages } from '../../../../src/core/org/reply-part';
import { waitsForAnswer } from '@open-walnut/thread-view';
import type { OrgThread, OrgThreadMessage } from '@/api/org-threads';
import type { LiveFor } from './card-stream';

/** A row of the card's models that is the answer being written: its words are the stream's, read by StreamWords alone. */
export interface LiveMark { live?: true }

/** Whether a row is the answer being written: a mark of the row models, never a field of the thread. */
export const isLive = (r: LiveMark): boolean => !!r.live;

/** The live answer's words in the rows thread only: never in a row handed out (liveRows takes it out). */
const FILL = '\u2063';

/** The words the store would write from the streamed `words`: the part as the chat shows it, capped (reply-part.ts partWords). Pure. */
export const liveWordsOf = (words: string): string => partWords({ part: words, state: 'answered' }, true, REPLY_PART_MAX).progress ?? '';

/**
 * His messages the live answer is filed under: the store's turnMessages, with the turn's start not
 * known (a page never knows what the last ended turn read), and a message the session's queue still
 * holds never one the reply saw. Pure.
 */
export function liveAnswers(t: Pick<OrgThread, 'messages' | 'replyAt' | 'queued'>, sid: string | undefined): OrgThreadMessage[] {
  const waiting = new Set(sid ? t.queued?.[sid] ?? [] : []);
  // What the last ended turn read, as near as a page knows it: his newest message that no longer waits (the
  // store's one rule, waitsForAnswer: holding words are no end of his question). None: the store's own rule
  // for a turn with no start known.
  const answered = (m: OrgThreadMessage) => !waitsForAnswer(t as unknown as Parameters<typeof waitsForAnswer>[0], m as unknown as Parameters<typeof waitsForAnswer>[1]);
  const read = t.messages.filter((m) => m.via !== 'letter' && answered(m)).reduce((a, m) => (m.at > a ? m.at : a), '');
  // The store's own types: the web's thread is the same record, read through the API (its messages come back as they went in).
  return turnMessages(t as unknown as Parameters<typeof turnMessages>[0], { upTo: '\uffff', ...(read ? { after: read } : {}) }, (m) => !waiting.has(m.id)) as unknown as OrgThreadMessage[];
}

/** The thread the card's row models are built from while a reply is written. */
export interface LiveRowsThread { t: OrgThread }

/**
 * Thread `t` with the answer being written filed as the store files it (see the header): for the row
 * models only, never handed to a reader of the card. Pure.
 */
export function liveRowsThread(t: OrgThread, live: Pick<LiveFor, 'at'>, sid?: string): LiveRowsThread {
  const at = afterAll(t, live.at);
  const on = new Set(liveAnswers(t, sid).map((m) => m.id));
  const answer: NonNullable<OrgThreadMessage['answer']> = { text: FILL, at, part: true, ...(sid ? { sid } : {}) };
  if (on.size) return { t: { ...t, messages: t.messages.map((m) => (on.has(m.id) ? { ...m, answer } : m)) } };
  const next: OrgThread = { ...t, reply: FILL, replyIs: 'reply', replyAt: at };
  delete next.replyWhole; delete next.replyEarlier; delete next.replyKey;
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
  if (x === FILL) return true;
  if (!x || typeof x !== 'object' || depth > 8) return false;
  return Object.values(x as object).some((v) => holdsFill(v, depth + 1));
}

/** `x` with every FILL in it an empty text. */
function withoutFill<X>(x: X, depth = 0): X {
  if (x === FILL) return '' as X;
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
  return useMemo(() => (at !== undefined ? liveRowsThread(t, { at }, sid) : null), [t, at, sid]);
}
