/**
 * What a line the session just took is, for a client that reads its answers aloud: the person's words said in
 * voice mode, or the report of a task it handed work to. The phone's voice mode in Main's session reads the
 * answers to those two and only shows the rest (another task's question, a notice, a trigger).
 *
 *   the CLI takes a line ──▶ `session:user-line` ──▶ the phone's stream says `line-taken` (session-event-sse.ts;
 *                                                    on the companion, web/ws/bridge-line-taken.ts)
 *   the transcript's row of it ──▶ `taskReport: true` (session-projection.ts, transcript-from-jsonl.ts)
 *
 * Read from what Walnut itself wrote around the words, never from the words: the envelope's kind and outcome
 * (peers/walnut-message-tag.ts), which its body can not forge, and the voice-reply hint block (hints/hint-format.ts).
 */
import { hintKindsIn } from '../hints/hint-format.js';
import { parseWalnutMessages } from '../peers/walnut-message-tag.js';

/** The notices that say a task's work ended (sessions/wake-policy.ts NOTICE_WAKES): done, or failed. */
const ENDED: ReadonlySet<string> = new Set(['completed', 'error']);

/** Does this line bring the report of a task: its reply to what the session asked, or Walnut's word that it ended? */
export function isTaskReport(text: string): boolean {
  if (!text.includes('<walnut-message')) return false;
  return parseWalnutMessages(text).envelopes.some((e) => e.kind === 'reply'
    || (e.kind === 'notification' && ENDED.has(e.attrs.outcome ?? '') && !!(e.attrs['about-task'] || e.attrs.request)));
}

/** What the phone's stream says of a line. Every field but `messageIds` is absent when it does not hold. */
export interface LineTaken { messageIds: string[]; voice?: true; taskReport?: true }

/** The two marks alone, for the event that names the rows itself. */
export function lineSaysOf(line: LineTaken | undefined): Pick<LineTaken, 'voice' | 'taskReport'> {
  return { ...(line?.voice ? { voice: true as const } : {}), ...(line?.taskReport ? { taskReport: true as const } : {}) };
}

/** `lines`: the messages the line carries, as they went to the CLI. */
export function lineTaken(messageIds: readonly string[], lines: readonly string[]): LineTaken {
  return {
    messageIds: [...messageIds],
    ...(lines.some((l) => hintKindsIn(l).includes('voice-reply')) ? { voice: true as const } : {}),
    ...(lines.some(isTaskReport) ? { taskReport: true as const } : {}),
  };
}
