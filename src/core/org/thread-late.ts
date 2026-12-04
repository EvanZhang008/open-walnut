/**
 * A message of his filed late: filed after the fact by a caller that says so (`FileMessageInput.filedLate`),
 * and the thread, or the node's session, already holds something newer than the message's own time.
 * Only the leader's filing of a send that reached the session without passing it states it (the
 * companion's direct path, a host replica while no server led: org/delivered-send-filing.ts, at the
 * drain); the node may have answered it, and the leader taken that answer, before the drain. A live
 * filing never states it and is filed as on main, whatever the times say (review round 2, N1: a host
 * whose clock ran ahead made his live answer to a decision read as late).
 *
 * A late message is a record of what he said then, never a new turn: it is placed among the
 * thread's messages by its time, the state the newer write set stands (an answered card stays
 * answered, a decision waiting on him keeps its ask and options), and `updatedAt` never moves back.
 * Its answer is the node's reply that came after it (thread-answers.ts reads it from the session);
 * with none found it stays unanswered under the standing state. A message with nothing newer than
 * it is filed as a live one is.
 *
 * Clocks: every time compared here is this leader's. The thread's `replyAt`, `needsAt`, `lineState`,
 * `closed.at` and `updatedAt` are stamped by this leader when it writes them; the session's turn end
 * (`nodeTurnEnd`, SessionRecord.turnEnds.last) is stamped when this leader heard the turn end; the
 * message's own `at` is the send's time turned to this leader's clock by the drain (the journal's
 * measured offset: offline-merge/host-clock.ts). An answer's `at` is the session's transcript row, a
 * remote host's clock, and is never compared. What the offset gets wrong (its error, seconds at most)
 * can only place the message a slot off among his own messages, or judge it not late when the node
 * wrote within that error after it: a turn takes longer, so a card is never hidden or reopened by it.
 */
import type { OrgThread, ThreadMessage } from './threads-model.js';
import { liveHeld, type HeldKind } from './held-thread-model.js';

const after = (stamp: string | undefined, atMs: number): boolean => {
  if (!stamp) return false;
  const t = Date.parse(stamp);
  return Number.isFinite(t) && t > atMs;
};

/**
 * Whether a message of his at `at`, filed after the fact, is late for thread `t`: the node (or Walnut)
 * wrote the thread after it (its summary, a state move by a status line, a needs, any write not his),
 * it was closed after it, or `nodeTurnEnd` (the node session's last turn end) is newer. Only times of
 * this leader's clock (above).
 */
export function isLateFor(t: OrgThread, at: string, nodeTurnEnd?: string): boolean {
  const atMs = Date.parse(at);
  if (!Number.isFinite(atMs)) return false;
  return after(nodeTurnEnd, atMs)
    || after(t.replyAt, atMs) || after(t.needsAt, atMs) || after(t.lineState, atMs) || after(t.closed?.at, atMs)
    || (t.by !== undefined && t.by !== 'human' && after(t.updatedAt, atMs));
}

/** `messages` with `m` in its place by time: after every message at or before it. */
export function placedByTime(messages: readonly ThreadMessage[], m: ThreadMessage): ThreadMessage[] {
  const atMs = Date.parse(m.at);
  let i = messages.length;
  while (i > 0 && Date.parse(messages[i - 1].at) > atMs) i--;
  return [...messages.slice(0, i), m, ...messages.slice(i)];
}

/** `t` with the late message `m` filed: in its place, the state and its options as they are, `updatedAt` never back. */
export function withLateMessage(t: OrgThread, m: ThreadMessage): OrgThread {
  const newer = Date.parse(m.at) > Date.parse(t.updatedAt);
  return { ...t, messages: placedByTime(t.messages, m), ...(newer ? { updatedAt: m.at, by: 'human' as const } : {}) };
}

/**
 * Whether his words of `at`, filed after the fact, still answer the decision thread `t` holds (a
 * letter, a Board choice: org/follow-up-answer.ts), on what would make them stale as an ANSWER, never
 * on any newer write: the decision is still live on an open thread, and it was there before his words
 * (the thread not opened after them); the node asked nothing again after them (it put the thread in
 * needs after them, `needsAt`, or wrote its card again while it still waits on him, `replyAt` with the
 * state `needs`: its ask stands, in its newer words); and he wrote nothing later on the thread (his
 * newer words stand; `key` is this send's own, on a redrain). The node's other writes after his words
 * (its reply to those very words moving the card on, a status line, its turn ending) are it acting on
 * them and do not make them late (2026-12-04 review, S1: while the leader was away the node answered
 * "K" with a working line, and the drain then left the letter open). An answer already recorded is the store's
 * to refuse under its lock (the letter's `whileWaiting`, the Board's `whileOpen`). Only times of this
 * leader's clock (above).
 */
export function answersAfterTheFact(t: OrgThread, kind: HeldKind, at: string, key?: string): boolean {
  const atMs = Date.parse(at);
  if (!Number.isFinite(atMs)) return false;
  const asksAgain = after(t.needsAt, atMs) || (t.state === 'needs' && after(t.replyAt, atMs));
  return liveHeld(t, kind) && !t.closed && !after(t.createdAt, atMs) && !asksAgain
    && !t.messages.some((m) => (key === undefined || m.key !== key) && after(m.at, atMs));
}
