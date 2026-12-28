import type { ShownWhole } from '../../../src/core/org/long-answer';
import { apiGet, apiPost } from './client';
import { keepWrite } from './kept-writes';

/**
 * The server's side of the Threads sweep (experiment threads_sweep, src/web/routes/org-threads-sweep-v1.ts):
 * the moment the switch came on, and the one act that reads the cards left unread from before it.
 */
// Each address is written whole: the route guard reads them from here (tests/web/api-v1-callers-exist.test.ts).

/** The moment the switch came on, recorded by this call when none was; null with the switch off. */
export async function startThreadSweep(): Promise<string | null> {
  const res = await apiPost<{ since: string | null }>('/api/v1/org/threads-sweep/start', undefined, { quietRetry: true });
  return typeof res.since === 'string' ? res.since : null;
}

/** How many cards are older than the switch: in one node's Threads view, and in every node's. */
export interface SweepOlder { since: string | null; node: number; all: number; partial?: boolean }

/** `whole`: on lighter cards, which of the unread answers stand whole in front of him (long-answer.ts): a card with a longer one is left out. */
export function fetchSweepOlder(node: string, whole?: ShownWhole): Promise<SweepOlder> {
  if (whole) return apiPost<SweepOlder>('/api/v1/org/threads-sweep/older', { node, whole });
  return apiGet<SweepOlder>('/api/v1/org/threads-sweep/older', { node });
}

/** One batch of older cards marked seen: its id (for the Undo), how many cards it read, and which (`threads`: his own moves, own-thread-writes.ts). */
export interface SweepBatch { batch: string; cards: number; answers: number; partial?: boolean; threads?: string[] }

export function ackSweepOlder(scope: 'node' | 'all', node: string, whole?: ShownWhole): Promise<SweepBatch> {
  return keepWrite<SweepBatch>({ method: 'POST', path: '/api/v1/org/threads-sweep/ack-older', body: { scope, ...(scope === 'node' ? { node } : {}), ...(whole ? { whole } : {}) } });
}

/**
 * What an Undo did: the cards it brought back (`reopened`: how many of them Walnut had closed as
 * settled since and it opened again), and those it could not because he or a node closed them, or
 * they moved or merged away since (`gone`). A server that says neither: none.
 */
export interface SweepUndone { cards: number; answers: number; gone?: number; reopened?: number; /** The cards of the batch: his own moves (own-thread-writes.ts). */ threads?: string[] }

/** Takes that batch back; refused once the server no longer keeps it (15 minutes; it is kept across a restart). */
export function undoSweepOlder(batch: string): Promise<SweepUndone> {
  return keepWrite<SweepUndone>({ method: 'POST', path: '/api/v1/org/threads-sweep/undo', body: { batch } });
}
