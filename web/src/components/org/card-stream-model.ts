/**
 * The pure half of the live card (card-stream.ts, experiment threads_card_stream): which thread's
 * words a turn's messages hold so far, when the stored card takes their place, and which threads
 * being written a list lifts into sight and when they go back. No React, no socket: tests/web reads it.
 */
import { cardStreamParts, type CardStreamLine } from '../../../../src/lib/card-stream';
import { TURN_CARDS_WRITTEN_MS } from '../../../../src/core/org/reply-card-wait';
import type { StreamState } from '@/cache/session-cache';
import type { OrgThread } from '@/api/org-threads';
import { bareHold, isInterim, waitsForAnswer } from '@open-walnut/thread-view';

/**
 * One thread's words of the session's reply: `writing` while its end line has not come, then `line`,
 * what that line says (its state and latest: lib/card-stream.ts); `at`, when this page first drew
 * them (LiveStore.put), the time the card reads them as written until the stored answer has its own;
 * `bare`, whether they are as short as bare holding words (bareHold), which the stored row's
 * Acknowledge reads, so the live row keeps the room the stored one will have.
 */
export interface LiveCard { thread: string; words: string; writing: boolean; bare: boolean; at?: string; line?: CardStreamLine }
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
  for (const p of cardStreamParts(texts, { lines: true })) if (p.words) out.set(p.thread, { thread: p.thread, words: p.words, writing: !p.closed && !ended, bare: bareHold(p.words), ...(p.line ? { line: p.line } : {}) });
  return out;
}

/**
 * What the stored card answers with now: each answer under his messages (by message, with its
 * time), and its description as the line's write leaves it (its digest, its time, the length of its
 * head). A new one (the turn's own write of the card) changes it; his new message with no answer yet
 * does not, nor the latest line it takes off as the thread goes to work (latestFollowsState): read
 * while the words were written, that took the words away before the write came, and the card shrank
 * and came back (2026-12-10, card-stream-onscreen.spec.ts). A turn that writes this thread only a line
 * says so through `cards_read`. Pure.
 */
export function answerSig(t: Pick<OrgThread, 'messages' | 'replyAt' | 'reply' | 'replyKey'>): string {
  const desc = [t.replyAt ?? '', t.replyKey ?? '', t.reply?.length ?? -1].join(',');
  return [desc, ...t.messages.flatMap((m) => (m.answer ? [`${m.id}@${m.answer.at}${isInterim(m) ? '~' : ''}`] : []))].join('|');
}

/**
 * Whether the stored card has taken the live words' place: their end line came (they are no longer
 * being written) and either the card's stored answers changed since the words began (`sigAtStart`:
 * the turn's own write, keyed by what the card answers, never by comparing the words), or the server
 * said a turn end of the session wrote its card lines since then (`readAtStart`, `readNow`: the
 * thread's `cards_read` for the session) and this card got nothing from it, so its stored card
 * stands. Either way the stored card is what the same render draws. Pure.
 */
export function storedTookOver(live: { writing: boolean }, sigAtStart: string, sigNow: string, readAtStart = 0, readNow = 0): boolean {
  return !live.writing && (sigNow !== sigAtStart || readNow !== readAtStart);
}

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

/**
 * His message the words of session `sid` answer: the newest of his on the thread with no answer, or
 * only holding words, that the session's queue does not still hold (`queued`, the server's word:
 * core/org/turn-queued.ts). A message still waiting behind the turn is never the one it answers; when
 * every unanswered one waits, none is, and the words go in a box of their own (liveSlotOf). A server
 * that does not say (no `queued`) leaves the older rule: the newest with no answer. Pure.
 */
export function answeredByLive(t: Pick<OrgThread, 'messages' | 'queued'>, sid?: string): { m: OrgThread['messages'][number]; n: number } | null {
  const waiting = new Set(sid ? t.queued?.[sid] ?? [] : []);
  for (let i = t.messages.length - 1; i >= 0; i--) {
    const m = t.messages[i];
    if (m.via === 'letter' || waiting.has(m.id)) continue;
    // The record's reading, never the told one: live words attach to the newest message the store holds no answer for.
    if (waitsForAnswer(t, m)) return { m, n: i + 1 };
    return null;
  }
  return null;
}
