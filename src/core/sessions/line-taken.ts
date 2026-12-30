/**
 * What a line the session just took is, for a client that reads its answers aloud: which messages it carries, and
 * whether one is the report of a task the session handed work to. The phone's voice mode in Main's session reads
 * the answers to its own messages and to those reports, and only shows the rest (another task's question, a
 * notice, a trigger).
 *
 *   the CLI takes a line ──▶ `session:user-line` ──▶ the phone's stream says `line-taken` (session-event-sse.ts;
 *                                                    on the companion, web/ws/bridge-line-taken.ts)
 *   the transcript's row of it ──▶ `taskReport: true` (session-projection.ts, transcript-from-jsonl.ts)
 *
 * Read from what Walnut itself wrote around the words, never from the words: the envelope's kind and outcome
 * (peers/walnut-message-tag.ts), which its body can not forge.
 */
import { parseWalnutMessages } from '../peers/walnut-message-tag.js';
import { transcriptSentBy } from './transcript-sent-by.js';

/** The notices that say a task's work ended (sessions/wake-policy.ts NOTICE_WAKES): done, or failed. */
const ENDED: ReadonlySet<string> = new Set(['completed', 'error']);

/** Does this line bring the report of a task: its reply to what the session asked, or Walnut's word that it ended?
 *  Not the word of a task the person closed by hand: they know. */
export function isTaskReport(text: string): boolean {
  if (!text.includes('<walnut-message')) return false;
  return parseWalnutMessages(text).envelopes.some((e) => e.kind === 'reply'
    || (e.kind === 'notification' && ENDED.has(e.attrs.outcome ?? '') && e.attrs['closed-by'] !== 'user' && !!(e.attrs['about-task'] || e.attrs.request)));
}

/**
 * The same of a message by who sent it: a report a person pasted is their own words. `sentBy` is the queue row's
 * own word; without one the text says it, by the rule of the transcript's rows (transcript-sent-by.ts).
 */
export function bringsReport(row: { message: string; sentBy?: 'person' | 'agent' }): boolean {
  if (row.sentBy === 'person' || !isTaskReport(row.message)) return false;
  return !!row.sentBy || transcriptSentBy({ role: 'user', text: row.message }) !== 'person';
}

/** What the phone's stream says of a line: the messages it carries, and whether one of them is a report. */
export interface LineTaken { messageIds: string[]; taskReport?: true }

export function lineTaken(rows: ReadonlyArray<{ id: string; report: boolean }>): LineTaken {
  return { messageIds: rows.map((r) => r.id), ...(rows.some((r) => r.report) ? { taskReport: true as const } : {}) };
}
