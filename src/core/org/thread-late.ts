/**
 * A message of his filed late: after the thread, or the node's session, already holds something
 * newer than the message's own time. The usual case is a send that reached the session without
 * passing the leader (the companion's direct path, a host replica while no server led) and is filed
 * only when the leader drains its record (org/delivered-send-filing.ts); the node may have answered
 * it, and the leader taken that answer, before the drain.
 *
 * A late message is a record of what he said then, never a new turn: it is placed among the
 * thread's messages by its time, the state the newer write set stands (an answered card stays
 * answered, a decision waiting on him keeps its ask and options), and `updatedAt` never moves back.
 * Its answer is the node's reply that came after it (thread-answers.ts reads it from the session);
 * with none found it stays unanswered under the standing state. A message with nothing newer than
 * it is filed as a live one is. Used by threads-model.ts fileMessage, so every filer gets the rule.
 */
import type { OrgThread, ThreadMessage } from './threads-model.js';

const after = (stamp: string | undefined, atMs: number): boolean => {
  if (!stamp) return false;
  const t = Date.parse(stamp);
  return Number.isFinite(t) && t > atMs;
};

/**
 * Whether a message of his at `at` is late for thread `t`: the node (or Walnut) wrote the thread
 * after it (its summary, a state move by a status line, a needs, any write not his), an answer on it
 * is newer, it was closed after it, or `nodeAfter` (the node session's last turn end) is newer.
 */
export function isLateFor(t: OrgThread, at: string, nodeAfter?: string): boolean {
  const atMs = Date.parse(at);
  if (!Number.isFinite(atMs)) return false;
  return after(nodeAfter, atMs)
    || after(t.replyAt, atMs) || after(t.needsAt, atMs) || after(t.lineState, atMs) || after(t.closed?.at, atMs)
    || (t.by !== undefined && t.by !== 'human' && after(t.updatedAt, atMs))
    || t.messages.some((m) => after(m.answer?.at, atMs));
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
