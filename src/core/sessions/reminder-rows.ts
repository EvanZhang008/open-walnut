/**
 * The queue rows Walnut's thread reminder sent (org/thread-recheck.ts, send source
 * THREAD_RECHECK_SOURCE), noted as each is stored (session-message-queue.ts sendMessageToSession),
 * so the Stop check knows a turn the reminder alone started (reminder-quiet.ts), as
 * ack-on-person-rows.ts knows a person's rows. In memory and bounded: a restart forgets them, and a
 * turn that takes an older row is then not held (it fails toward showing).
 */

/** The send source of the threads reminder's note (org-enabled.ts ORG_OFF_BLOCKED_SOURCES, task-wait-resume.ts). */
export const THREAD_RECHECK_SOURCE = 'thread-recheck';

/** Rows kept, oldest dropped first. */
const MAX_ROWS = 2_000;
const rows = new Set<string>();

/** A row was stored with send source `source`: remembered when it is the reminder's. Never throws. */
export function noteSendRow(id: string, source: string | undefined): void {
  if (!id || source !== THREAD_RECHECK_SOURCE) return;
  rows.delete(id);
  rows.add(id);
  if (rows.size > MAX_ROWS) rows.delete(rows.values().next().value!);
}

/** Row `id` holds the threads reminder's note. */
export function isReminderRow(id: string): boolean {
  return rows.has(id);
}

/** Test seam. */
export function _clearReminderRowsForTest(): void { rows.clear(); }
