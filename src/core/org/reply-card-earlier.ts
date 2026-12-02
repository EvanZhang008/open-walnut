/**
 * A final message made of card lines only speaks for the reply before it in the same turn
 * (experiment threads_reply_is_card, fix pass 1 of the build, 2026-12-02). Any hold of the Stop
 * check (a thread his message opened that needs placing, an unreadable line, a decision line that
 * lacks something) ends the turn on a message that holds only lines, and the lines the check passed
 * are held with no part. Without this the reply he read wrote no description, and a result reported
 * in a turn he did not start (a trigger, a notice) had no answer under a message of his to fall back on.
 *
 * At the turn's end (reply-card.ts applyReplyCards), when the final reply has no words beyond
 * Walnut's own lines (the answers' own test: thread-answer-rows.ts isReplyRow), the turn's last
 * message that has words is read from the transcript (thread-answers.ts rowsSince, from the previous
 * turn's end, or LOOK_BACK_MS back when none is known), within READ_MS; a slow or failed read, or no
 * such message, leaves the cards as they are. Each card with no part of its own then takes one from
 * that message (earlierParts): the part of that message's line for the same thread, else the
 * message's whole text with its lines out. reply-part.ts partWords then decides what is written, as
 * for any part. Never on the Stop hook's path.
 */
import { readCardTags, type CardTag } from '../../lib/card-tag.js';
import { withoutWalnutControl } from '../../lib/walnut-control-text.js';
import { isReplyRow, type AnswerRow } from './thread-answer-rows.js';
import { replyPartText } from './reply-part.js';
import { cardsNow } from './reply-card-decision.js';
import type { ThreadsFile } from './threads-model.js';

/** The longest the read of the transcript may take at a turn's end. */
export const READ_MS = 2000;
/** How far back the read looks when the previous turn's end is not known. */
export const LOOK_BACK_MS = 30 * 60_000;

/** The reply holds card lines and no words beyond Walnut's own lines. Pure. */
export function linesOnly(reply: string | undefined): boolean {
  return !!reply && !isReplyRow({ role: 'assistant', text: reply, timestamp: '' }) && readCardTags(reply).tagged;
}

/**
 * The cards with their parts taken from `earlier`, the turn's last message with words: a card with
 * a part of its own stays; one for a thread `earlier` has a line for gets that line's part; any
 * other gets `earlier`'s whole text, its lines out. `file`: the threads now, so a line of `earlier`
 * that names an id a merge put under another thread speaks for that thread (cardsNow), as the
 * cards do. A card with a summary of its own takes none: its summary stays its description, as
 * before the switch (else an older line's card would read the turn's last words, and its summary
 * would be cut to the latest line). Pure.
 */
export function earlierParts(cards: readonly CardTag[], earlier: string, file?: ThreadsFile): CardTag[] {
  const read = readCardTags(earlier, { reply: true });
  const own = new Map((file ? cardsNow(file, read.cards) : read.cards).map((c) => [c.thread, c.part ?? '']));
  // Its lines out: each leaves a blank line, folded as the chat shows paragraphs.
  const whole = replyPartText(withoutWalnutControl(earlier).replace(/[ \t]+$/gm, '').replace(/\n{3,}/g, '\n\n'));
  return cards.map((c) => {
    // A line that gives its own summary (a session that still holds the older rule) keeps it as its words.
    if (replyPartText(c.part) || c.summary?.trim()) return c;
    const part = own.has(c.thread) ? own.get(c.thread)! : whole;
    return part.trim() ? { ...c, part } : c;
  });
}

/** The newest row of the node's own words at or before `upTo`, or undefined. Pure. */
export function lastWords(rows: readonly AnswerRow[], upTo: string): AnswerRow | undefined {
  for (let i = rows.length - 1; i >= 0; i--) if (rows[i].timestamp <= upTo && isReplyRow(rows[i])) return rows[i];
  return undefined;
}

/** Tests only: the transcript reader, injected. */
let readRows: (sid: string, since: string) => Promise<AnswerRow[]> = async (sid, since) => (await import('./thread-answers.js')).rowsSince(sid, since);
export function setEarlierRowsForTest(read: ((sid: string, since: string) => Promise<AnswerRow[]>) | null): void {
  readRows = read ?? (async (sid, since) => (await import('./thread-answers.js')).rowsSince(sid, since));
}

/**
 * The text of the turn's last message with words, read within READ_MS (undefined: none, too slow,
 * or the read failed). `since`: the previous turn's end, if known. Never throws.
 */
export async function earlierWords(sid: string, endedAt: string, since?: string): Promise<string | undefined> {
  const from = since ?? new Date(Date.parse(endedAt) - LOOK_BACK_MS).toISOString();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const rows = await Promise.race([
      readRows(sid, from),
      new Promise<null>((r) => { timer = setTimeout(() => r(null), READ_MS); timer.unref?.(); }),
    ]);
    return rows ? lastWords(rows.filter((r) => r.timestamp > from), endedAt)?.text : undefined;
  } catch {
    return undefined;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** The cards of a lines-only final reply with the parts of the turn's last message with words (see the header). Never throws. */
export async function withEarlierParts(cards: CardTag[], x: { sessionId: string; reply: string | undefined; endedAt: string; since?: string; file?: ThreadsFile }): Promise<CardTag[]> {
  if (!cards.length || !linesOnly(x.reply)) return cards;
  const earlier = await earlierWords(x.sessionId, x.endedAt, x.since);
  return earlier ? earlierParts(cards, earlier, x.file) : cards;
}
