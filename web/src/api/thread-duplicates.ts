import { apiGet } from './client';
import type { DupHow, DupReason, DupSource, DupVerdict } from '@open-walnut/thread-dup-words';

/**
 * The thread check's record of a node's judged pairs (GET /api/v1/tasks/:id/threads/duplicates,
 * src/core/org/thread-dup-record.ts DupRow: the shape the route returns), read by the line at the
 * end of a node's Threads (components/org/ThreadDupRecord.tsx).
 */

/** Where a card of the pair is now: open, closed, merged into another (`into`), moved to another task, or gone. */
export type DupCardNow = 'open' | 'closed' | 'merged' | 'moved' | 'gone';

export interface DupCard {
  id: string;
  title: string;
  state: string;
  /** The task whose Threads keep the card. */
  taskId: string;
  taskTitle?: string;
  now: DupCardNow;
  into?: { id: string; taskId: string; title?: string };
}

export interface DupRecordRow {
  key: string;
  cards: [DupCard, DupCard];
  nominatedBy?: DupSource;
  /** What flagged the pair, in the words table's words. */
  nominated?: string;
  verdict: DupVerdict;
  /** The judge's own reason. */
  reason?: string;
  judgedAt: string;
  second?: { verdict: 'merge' | 'keep'; reason?: string; at: string };
  /** What came of it; `why` is the reason's words (with the refusal's own sentence) when there is one. */
  outcome: { how: DupHow; at: string; by?: 'walnut' | 'node'; into?: string; code?: DupReason; why?: string };
}

/**
 * `total`: the pairs the window holds (more than `rows` when the limit cut them); `dropped`: the store's
 * cap dropped pairs judged inside the window. Both absent from an older server.
 */
export interface DupRecord { task_id: string; on: boolean; auto_merge: boolean; rows: DupRecordRow[]; total?: number; dropped?: boolean }

/** Every pair the check judged on the node in the last 7 days, newest first: also the ones it read as two matters, which answer "why were these not merged". */
export function fetchThreadDuplicates(taskId: string, limit: number): Promise<DupRecord> {
  return apiGet<DupRecord>(`/api/v1/tasks/${encodeURIComponent(taskId)}/threads/duplicates`, { all: '1', limit: String(limit) }, { quietStatuses: [404, 409, 501, 503], priority: 'low' });
}
