import { apiGet, apiPost } from './client';

/**
 * The server's side of the Threads sweep (experiment threads_sweep, src/web/routes/org-threads-sweep-v1.ts):
 * the moment the switch came on, and the one act that reads the cards left unread from before it.
 */
const BASE = '/api/v1/org/threads-sweep';

/** The moment the switch came on, recorded by this call when none was; null with the switch off. */
export async function startThreadSweep(): Promise<string | null> {
  const res = await apiPost<{ since: string | null }>(`${BASE}/start`, undefined, { quietRetry: true });
  return typeof res.since === 'string' ? res.since : null;
}

/** How many cards are older than the switch: in one node's Threads view, and in every node's. */
export interface SweepOlder { since: string | null; node: number; all: number; partial?: boolean }

export function fetchSweepOlder(node: string): Promise<SweepOlder> {
  return apiGet<SweepOlder>(`${BASE}/older`, { node });
}

/** One batch of older cards marked seen: its id (for the Undo) and how many cards it read. */
export interface SweepBatch { batch: string; cards: number; answers: number; partial?: boolean }

export function ackSweepOlder(scope: 'node' | 'all', node: string): Promise<SweepBatch> {
  return apiPost<SweepBatch>(`${BASE}/ack-older`, scope === 'node' ? { scope, node } : { scope });
}

/**
 * What an Undo did: the cards it brought back (`reopened`: how many of them Walnut had closed as
 * settled since and it opened again), and those it could not because he or a node closed them, or
 * they moved or merged away since (`gone`). A server that says neither: none.
 */
export interface SweepUndone { cards: number; answers: number; gone?: number; reopened?: number }

/** Takes that batch back; refused once the server no longer keeps it (15 minutes, or a restart). */
export function undoSweepOlder(batch: string): Promise<SweepUndone> {
  return apiPost<SweepUndone>(`${BASE}/undo`, { batch });
}
