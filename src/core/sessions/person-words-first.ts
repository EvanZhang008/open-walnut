/**
 * A person's words come first in the line a session reads; Walnut's notices about other things
 * follow them. Pure.
 *
 * When a line opens with a status notice (one that says nothing in it asks for an action) and a
 * person's words stand under it, a session can read the notice as the whole line and answer only the
 * agent-ack line, which leaves the person without an answer. Two places put Walnut's notes and a
 * person's words in one line:
 *   - sendMessageToSession: the notes that ride the next message (a status push, a place note, held
 *     and quiet notices, an org digest ...) go in front of other messages. On a person's message they
 *     go after the words (composeLine). The web and the phone already fold notes after the words
 *     (lib/history-walnut-riders.ts splitTrailingRiders), so nothing new is drawn.
 *   - markProcessing: rows that go out as one line (a held notice put back in line, a quiet tell, a
 *     peer's note sent earlier) are ordered with the person's rows first (personRowsFirst).
 * The App's state notes and the changed default instructions follow the person's words too (the notice
 * ends the line: markProcessing puts it on the line's last row, instruction-notice-flight.ts noticeSpan
 * finds it there). Two things still lead them, each for a reason of its own: an App's AI-only brief
 * (the flag counts only at a line's head, lib/ai-only-envelope.ts; anywhere else a typed envelope
 * could hide words from every view) and the conversation an engine switch carried (history before
 * the message, not a notice). And the CLI may join
 * lines written one by one while a turn runs. So the order is not the only guard: the turn that
 * carried a person's words may not end on the agent-ack line alone (ack-on-person.ts, the server's brake).
 * Ratchet: tests/core/sessions/person-words-first-ratchet.test.ts.
 */

export interface LineParts {
  /** An App's AI-only briefs: lead every line. */
  appState?: string;
  /** Walnut's notices that ride this message, in the order they are told. */
  notes: readonly string[];
  /** The context an engine switch carried: right before the message. */
  switchContext?: string;
  /** The message itself (framed, with its hints). */
  body: string;
  /** The message holds a person's words: the notices go after them. */
  personFirst: boolean;
}

/** The line one queue row holds. */
export function composeLine(p: LineParts): string {
  const parts = p.personFirst
    ? [p.appState, p.switchContext, p.body, ...p.notes]
    : [p.appState, ...p.notes, p.switchContext, p.body];
  return parts.filter((s): s is string => !!s).join('\n\n');
}

/**
 * A line that went out once, in the order it went out: its rows carry `lineAt` when that order was
 * not the queue's (personRowsFirst reordered it); a line without (in queue order, or an older
 * version's) stays as the queue holds it. The queue itself re-sorts by enqueue time in several
 * places, so the order lives on the rows, never in the array.
 */
export function inLineOrder<T extends { lineAt?: number }>(rows: readonly T[]): T[] {
  if (!rows.every((r) => typeof r.lineAt === 'number')) return [...rows];
  return [...rows].sort((a, b) => a.lineAt! - b.lineAt!);
}

/** Rows of one line, a person's first, each side in its own order. */
export function personRowsFirst<T extends { sentBy?: string }>(rows: readonly T[]): T[] {
  const his = rows.filter((r) => r.sentBy === 'person');
  if (his.length === 0 || his.length === rows.length) return [...rows];
  return [...his, ...rows.filter((r) => r.sentBy !== 'person')];
}
