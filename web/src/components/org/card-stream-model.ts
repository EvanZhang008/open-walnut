/**
 * The pure half of the live card (card-stream.ts, experiment threads_card_stream): which thread's
 * words a turn's messages hold so far, when the stored card takes their place, and which threads
 * being written a list lifts into sight and when they go back. No React, no socket: tests/web reads it.
 */
import { cardStreamParts, endLines } from '../../../../src/lib/card-stream';
import { fullAnswer } from '../../../../src/core/org/thread-answer-earlier';
import { TURN_CARDS_WRITTEN_MS } from '../../../../src/core/org/reply-card-wait';
import type { StreamState } from '@/cache/session-cache';
import type { OrgThread } from '@/api/org-threads';
import { liveAnswers } from './card-live-thread';

/**
 * One thread's words of the session's reply: `writing` while its end line has not come; `at`, when
 * this page first drew them (LiveStore.put, on the server's clock), the time the live row reads as
 * its own until the stored answer has one. What the end line says (a state, a latest line) is never
 * drawn here: the card draws the stored thread above the words until the store wrote it (rule 2 of
 * card-live-thread.ts). It is read once only, for `ends`: the line makes the words a full answer.
 */
/**
 * A thread's live words; `at`: when first put in turn `turn`, on the server clock estimate (an answer's time); `seen`: the same
 * moment on the page clock (page-clock.ts); `ends`: the reply holds the thread's answered or done line and its words read on their
 * own, the turn's end rule for a full answer (reply-part-answers.ts partAnswers), so the live card files them as the store will
 * (card-live-thread.ts liveAnswers; review r1, M3).
 */
export interface LiveCard { thread: string; words: string; writing: boolean; ends?: true; at?: string; seen?: number; turn?: number }
export type LiveCards = ReadonlyMap<string, LiveCard>;

export const NONE: LiveCards = new Map();
/** How soon a delta is read (the chat's own text flush is 150 ms). */
export const STREAM_READ_MS = 150;
/**
 * After the turn ended, the words wait for the server's write of the cards at most this long: the
 * server's own bound (core/org/reply-card-wait.ts TURN_CARDS_WRITTEN_MS: the Stop check's moment, a
 * decision line's write it waits for, and the lines' writes). They go sooner, in the same commit as
 * the stored card, once it answers anew or the server says the turn's lines are written
 * (`cards_read`, storedTookOver); this only ends words the server never spoke for (it restarted, the
 * page lost its socket). Review round 2, L2: a fixed 3 s took them away before a 16 s write.
 */
export const END_WAIT_MS = TURN_CARDS_WRITTEN_MS;
/** How long a lifted card stays where he watched it being written once its words are done, him away from the list. */
export const LIFT_READ_MS = 10_000;

/**
 * Main-lane text blocks from `from` on, each one message of the turn, oldest first, without the
 * blocks he never reads (`unshown`: stream/render-filter.ts neverReadBlocks, the chat's own rule). Pure.
 */
export function turnTexts(state: Pick<StreamState, 'blocks'>, from: number, unshown: ReadonlySet<number> = NO_BLOCKS): string[] {
  const out: string[] = [];
  for (let i = Math.max(0, from); i < state.blocks.length; i++) {
    const b = state.blocks[i];
    if (b.type === 'text' && !b.parentToolUseId && !unshown.has(i)) out.push(b.content);
  }
  return out;
}

const NO_BLOCKS: ReadonlySet<number> = new Set();

/** What the live store follows of a session's turn (card-stream.ts useCardStream). */
export interface TurnWatch {
  /** The live turn's first block (the cache's boundary when it began). */
  from: number;
  endedAt: number | null;
  /** This page saw the turn stream: an old turn's words never show on a mount. */
  seen: boolean;
  /** The session's status said running since the last end. */
  ran: boolean;
  /** Its status left running while the stream never ended (a stop, a lost process): no words until it runs again. */
  halted: boolean;
}
export const NEW_WATCH: TurnWatch = { from: 0, endedAt: null, seen: false, ran: false, halted: false };

/**
 * One read of the stream (`s`) and the session's status: the next watch, the cards to put (null:
 * unchanged), whether a new turn began, and whether it just ended (then the words wait END_WAIT_MS
 * for the stored card at most). A turn ends at its result or error (the cache stops streaming), and
 * also when the status leaves running with the stream still open, so no "Writing" is ever left on
 * a card. `unshown`: the blocks he never reads (render-filter.ts neverReadBlocks). Pure.
 */
export function watchStep(w: TurnWatch, s: (Pick<StreamState, 'blocks' | 'completedLen'> & { isStreaming: boolean }) | undefined, status: string | undefined, now: number, unshown: ReadonlySet<number> = NO_BLOCKS): { w: TurnWatch; cards: LiveCards | null; newTurn: boolean; ended: boolean } {
  let { ran, halted } = w;
  if (status === 'running') { ran = true; halted = false; }
  if (ran && status !== undefined && status !== 'running') { ran = false; if (s?.isStreaming) halted = true; }
  if (s?.isStreaming && !halted) {
    const newTurn = w.endedAt !== null || !w.seen || s.completedLen > w.from;
    const from = newTurn ? s.completedLen : w.from;
    return { w: { from, endedAt: null, seen: true, ran, halted }, cards: liveCardsOf(turnTexts(s, from, unshown), false), newTurn, ended: false };
  }
  if (w.endedAt !== null) return { w: { ...w, ran, halted }, cards: null, newTurn: false, ended: false };
  // Its words read once more, nothing still being written; none for a turn this page never saw stream.
  return { w: { ...w, endedAt: now, ran, halted }, cards: s && w.seen ? liveCardsOf(turnTexts(s, w.from, unshown), true) : NONE, newTurn: false, ended: true };
}

/**
 * Each thread's words in the turn's messages, read as the server reads the turn (one pair may span
 * its messages: lib/card-stream.ts). `ended`: nothing is still being written. A thread opened with
 * no words yet shows none. Pure.
 */
export function liveCardsOf(texts: readonly string[], ended: boolean): LiveCards {
  const out = new Map<string, LiveCard>();
  const parts = cardStreamParts(texts);
  const ends = parts.some((p) => p.closed) ? endLines(texts) : NO_ENDS;
  for (const p of parts) if (p.words) out.set(p.thread, { thread: p.thread, words: p.words, writing: !p.closed && !ended, ...(p.closed && ends.has(p.thread) && fullAnswer({ text: p.words }) ? { ends: true as const } : {}) });
  return out;
}

const NO_ENDS: ReadonlySet<string> = new Set();

/**
 * Whether thread `t` as stored holds a write made at or after `since` (an ISO time on the server's
 * clock: the turn's start, LiveStore.turnAt): an answer under a message of his, its description, or
 * its latest line. His own new message is no write of the turn, and the latest line it takes off as
 * the thread goes to work (latestFollowsState) leaves no time. What the thread was opened with is none
 * either: a session opens it in the turn, before the words it then writes there. Pure.
 */
export function wroteSince(t: Pick<OrgThread, 'messages' | 'replyAt' | 'latest_at'> & { createdAt?: string }, since: string): boolean {
  if (!since) return false;
  const wrote = (at: string | undefined) => (at ?? '') >= since && (at ?? '') > (t.createdAt ?? '');
  return wrote(t.replyAt) || wrote(t.latest_at) || answeredSince(t, since);
}

/** Whether a message of his on `t` got an answer at or after `since`. Pure. */
const answeredSince = (t: Pick<OrgThread, 'messages'>, since: string): boolean => t.messages.some((m) => (m.answer?.at ?? '') >= since);

/**
 * Whether the stored card has taken the live words' place: their end line came (they are no longer
 * being written) and the stored thread holds this turn's write (wroteSince the turn's start
 * `turnAt`), or the server said a turn end of the session wrote its card lines since the turn began
 * (`readAtStart`, `readNow`: the thread's `cards_read` for the session) and this card got nothing
 * from it, so its stored card stands. It reads only the stored thread as it is now, never what the
 * card looked like when it was first drawn: a card first drawn after the write (a new thread that
 * came with its answer, a page that read the stream late) never draws the words at all. Either way
 * the stored card is what the same render draws.
 *
 * While a message of his the words answer (card-live-thread.ts liveAnswers, the store's own rule) has no
 * answer stored, a new description or latest line is not their write yet: the session's own call in the
 * turn wrote it (thread_create gives the thread it opens for his chat a TLDR; 2026-12-23,
 * card-stream-org.spec.ts: the words were on no card for 0.7 s, from their end line to the store's
 * write), and the words stay until their answer is there or `readNow` moves. Pure.
 */
export function storedTookOver(live: { writing: boolean; at?: string; ends?: boolean }, t: StoredForSwap, turnAt: string, readAtStart = 0, readNow = 0, sid?: string): boolean {
  if (live.writing) return false;
  if (readNow !== readAtStart || (!!turnAt && answeredSince(t, turnAt))) return true;
  return wroteSince(t, turnAt) && !liveAnswers(t, sid, live.at || undefined, !!live.ends).length;
}

/** What the swap reads of a stored thread. */
type StoredForSwap = Parameters<typeof liveAnswers>[0] & Pick<OrgThread, 'latest_at'> & { createdAt?: string };

/** A thread's count of written turn ends for session `sid` (cards_read), 0 when none is known. Pure. */
export function cardsReadOf(t: Pick<OrgThread, 'cards_read'>, sid: string | undefined): number {
  return (sid && t.cards_read?.[sid]) || 0;
}

/** Whether the experiment is in force as the server reads it (the one rule: thread-reply-view.ts cardStreamIn). */
export { cardStreamIn } from '../../../../src/core/org/thread-reply-view';

/** Which threads a list draws lifted at its top, and since when each one's words are no longer live. */
export interface LiftState { ids: readonly string[]; doneAt: Readonly<Record<string, number>> }
export const NO_LIFT: LiftState = { ids: [], doneAt: {} };

/**
 * The list's lift, one step (OrgThreads.tsx through useThreadsHold's own hold: 2026-12-05 review,
 * S1). `live`: the threads whose words are live now and that the list keeps out of sight (in
 * progress, a fold not opened); `reading`: he is at the list (its hold is taken: the pointer over it
 * or the focus in it); `inSight`: the list draws it where it is now (he opened its fold).
 *  - While he reads, nothing comes to the top (the list never moves) and nothing lifted goes.
 *  - Away from the list, a thread being written comes to the top; one whose words are done stays
 *    LIFT_READ_MS more, then goes back where the list keeps it.
 *  - One the list now draws in its place leaves the top at once: never drawn twice. Pure.
 */
export function nextLift(prev: LiftState, live: readonly string[], reading: boolean, inSight: (id: string) => boolean, now: number): LiftState {
  const want = new Set(live);
  const doneAt: Record<string, number> = {};
  const ids: string[] = [];
  for (const id of prev.ids) {
    if (inSight(id)) continue;
    const done = want.has(id) ? undefined : prev.doneAt[id] ?? now;
    if (done !== undefined && !reading && now - done >= LIFT_READ_MS) continue;
    ids.push(id);
    if (done !== undefined) doneAt[id] = done;
  }
  if (!reading) for (const id of live) if (!ids.includes(id) && !inSight(id)) ids.push(id);
  const same = ids.length === prev.ids.length && ids.every((id, i) => id === prev.ids[i]) && Object.keys(doneAt).length === Object.keys(prev.doneAt).length && Object.entries(doneAt).every(([k, v]) => prev.doneAt[k] === v);
  return same ? prev : { ids, doneAt };
}

/** When the next step of the lift changes something with nothing else happening: the first lifted card whose reading time runs out. */
export function nextLiftAt(s: LiftState): number | null {
  const ats = Object.values(s.doneAt);
  return ats.length ? Math.min(...ats) + LIFT_READ_MS : null;
}
