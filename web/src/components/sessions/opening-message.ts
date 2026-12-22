/**
 * The message a session was started by, when no person typed it: another task's hand-over, a
 * lead's note, a trigger. Every received message is a step and folds away (fold-rows.ts); this one
 * is what the session is about, so it stands at the chat's top in its own words, as a person's
 * first message does.
 * 2026-12-22, the user, of a subtask whose chat opened on "Worked for 36s · Received 1 message"
 * and then the reply: "why the initial messgae is not here?" Messages received later still fold
 * (his words of 2026-10-28 and 2026-11-10, fold-steps.ts and MessageCard.tsx).
 * Pure: tests/web/opening-message.test.ts.
 */
import { isHistorySentRow, isHistoryUserTurn, type HistoryTurnRow } from '@open-walnut/history-turn-window';
import type { EnvelopeSegment, SessionEnvelopeKind } from '@open-walnut/history-session-envelope';

/**
 * The row of `rows` that started the session, when it is a received message; -1 when a person
 * started it (that row always shows), when nothing was sent yet, or when the rows do not reach
 * back to the start: a later message is never shown as the first one. A compaction or a reply before
 * it means the transcript lost its start.
 */
export function openingRowIndex(
  rows: readonly (HistoryTurnRow & { systemVariant?: string })[],
  opts: { fromStart: boolean },
): number {
  if (!opts.fromStart) return -1;
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    if (row.role === 'assistant' || (row.role === 'system' && row.systemVariant === 'compact')) return -1;
    if (isHistorySentRow(row)) return isHistoryUserTurn(row) ? -1 : i;
  }
  return -1;
}

/**
 * The segment whose words an opening row shows: one delivery may carry Walnut's notices beside the
 * message, and those stay one line each. The first that is a message, else the first notice; -1 for
 * a row with no envelope.
 */
export function openingSegment(segments: readonly EnvelopeSegment[]): number {
  const first = (kinds: readonly SessionEnvelopeKind[]) => segments.findIndex((s) => s.kind === 'envelope' && kinds.includes(s.envelope.kind));
  const message = first(['peer-note', 'reply', 'trigger']);
  return message >= 0 ? message : first(['notification']);
}
