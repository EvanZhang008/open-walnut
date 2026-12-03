/**
 * A person's words come first in the line a session reads; Walnut's notices about other things
 * follow them. Pure.
 *
 * 2026-12-03: the user spoke from his phone into a lead's chat, and twice the line the session got
 * was a status notice ("A task you follow changed its status ... nothing here asks you to act")
 * and, under it, his words. The session read the notice as the line and answered only the agent-ack
 * line, so he got no answer. Two places put Walnut's notes and his words in one line:
 *   - sendMessageToSession: the notes that ride the next message (a status push, a place note, held
 *     and quiet notices, an org digest ...) used to go in front of every message. On his they now go
 *     after his words (composeLine). The web and the phone already fold notes after the words
 *     (lib/history-walnut-riders.ts splitTrailingRiders), so nothing new is drawn.
 *   - markProcessing: rows that go out as one line (a held notice put back in line, a quiet tell, a
 *     peer's note sent before his) are ordered his rows first (personRowsFirst).
 * The App's state notes and the changed default instructions follow his words too (the notice ends
 * his line: markProcessing puts it on the line's last row, instruction-notice-flight.ts noticeSpan
 * finds it there). Two things still lead them, each for a reason of its own: an App's AI-only brief
 * (the flag counts only at a line's head, lib/ai-only-envelope.ts; anywhere else a typed envelope
 * could hide words from every view) and the conversation an engine switch carried (history before
 * the message, not a notice). And the CLI may join
 * lines written one by one while a turn runs. So the order is not the only guard: the turn that
 * carried his words may not end on the agent-ack line alone (ack-on-person.ts, the server's brake).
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
