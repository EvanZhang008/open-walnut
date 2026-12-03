/**
 * The queue rows that hold a person's words (`sentBy: "person"`), noted as each is stored
 * (session-message-queue.ts sendMessageToSession), so the turn that takes one is known when the row
 * is reported delivered (ack-on-person.ts). In memory and bounded: a restart forgets them, and the
 * turn that takes an older row is then not braked (the prompt's rule still holds it).
 */

/** Rows kept, oldest dropped first. */
const MAX_ROWS = 2_000;
/** The first words of his message, for the note that asks the session to answer him. */
const PREVIEW_CHARS = 160;

const rows = new Map<string, string>();

/** Row `id` holds his words (`words`: what he wrote, for a preview). Never throws. */
export function notePersonRow(id: string, words = ''): void {
  if (!id) return;
  rows.delete(id);
  rows.set(id, words.replace(/\s+/g, ' ').trim().slice(0, PREVIEW_CHARS));
  if (rows.size > MAX_ROWS) for (const k of [...rows.keys()].slice(0, rows.size - MAX_ROWS)) rows.delete(k);
}

/** His words in row `id` (a preview), or undefined when the row is not known to be his. */
export function personRowWords(id: string): string | undefined {
  return rows.get(id);
}

/** Test seam. */
export function _clearPersonRowsForTest(): void { rows.clear(); }
