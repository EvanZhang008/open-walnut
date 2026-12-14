/**
 * Whether a member's topic turn (`pendingTurn`) can still bring its reply (review 2026-11-20: a
 * member waited up to PENDING_TURN_MAX_MS behind a turn that no longer ran).
 *
 * A turn is live only while it is the member's turn in the session its next wake would go to, and
 * that session runs a turn now, holds a message queued for one, or keeps work its turn left
 * running (turnHold, the reading an engine switch or a move waits on: the record's `running`, which
 * the UI shows as working, corrected by the runner). A turn claimed under TOPIC_TURN_SETTLE_MS ago
 * counts as live whatever the session says: its wake may still be between the queue and the CLI.
 */
import { PENDING_TURN_MAX_MS, type TopicPendingTurn } from './topics-model.js';
import { queuedEventRow, wakeKey } from '../sessions/event-rows.js';

/** How long a just-claimed turn counts as live before its session shows the turn. */
export const TOPIC_TURN_SETTLE_MS = 60_000;

type TurnLive = (sessionId: string) => Promise<boolean>;
let liveOverride: TurnLive | null = null;
/** Test seam: replace the session reading. */
export function _setTopicTurnLiveForTesting(fn: TurnLive | null): void { liveOverride = fn; }

/** The session runs a turn, has one queued, or keeps its turn's work running. Unreadable: live (the age cap still holds). */
export async function sessionTurnLive(sessionId: string): Promise<boolean> {
  if (liveOverride) return liveOverride(sessionId);
  try {
    const { getSessionByClaudeId } = await import('../session-tracker.js');
    const rec = await getSessionByClaudeId(sessionId);
    if (!rec) return false;
    const { turnHold } = await import('../sessions/turn-end-wait.js');
    return (await turnHold(rec, { queue: true })) !== 'free';
  } catch {
    return true;
  }
}

/** The key of a member's topic wakes (sessions/event-rows.ts): one per topic and member. */
export function topicWakeKey(topicId: string, memberId: string): string {
  return wakeKey('topic', topicId, memberId);
}

/**
 * A wake of this member's topic still waits, untaken, in the session's queue (its host asleep, the
 * session stopped): its turn has not begun, however old it is. Unreadable: no (the age cap holds).
 */
export async function topicWakeQueued(sessionId: string, topicId: string, memberId: string): Promise<boolean> {
  try {
    return !!(await queuedEventRow(sessionId, topicWakeKey(topicId, memberId)));
  } catch {
    return false;
  }
}

/**
 * Pure: whether `turn` still holds a new wake back, given the session the wake goes to, whether it
 * is live, and whether its own wake still waits in that session's queue (`wakeQueued`). A wake not
 * taken yet holds past PENDING_TURN_MAX_MS: dropping its turn queued one more wake beside it every
 * 2 hours while the host slept (2026-12-14, 6 copies of one wake on a sleeping host).
 */
export function turnHoldsWake(turn: TopicPendingTurn, sessionId: string, live: boolean, nowMs: number, wakeQueued = false): boolean {
  if (turn.sessionId !== sessionId) return false;
  if (wakeQueued) return true;
  const age = nowMs - Date.parse(turn.since);
  if (!(age <= PENDING_TURN_MAX_MS)) return false;
  return live || age <= TOPIC_TURN_SETTLE_MS;
}
