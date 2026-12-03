/**
 * The reply is the card (experiment threads_reply_is_card, reply-is-card-switch.ts): what a line
 * writes on its thread when the session's chat reply is that thread's description.
 *
 * A card line's part (lib/card-tag.ts CardTag `part`: the reply's text between the line before it and
 * it) is the description, whole, with its internal lines out (as the chat shows it:
 * stripTurnMarker), up to REPLY_PART_MAX, when:
 *  - the turn answered a message of his in that thread (hisInTurn), or
 *  - the line says the matter's result is in (answered, done), or
 *  - a working or waiting line's part says more than that someone is on it (thread-answer-facts.ts
 *    bareHold, the same measured rule that decides whether held words are for him; 2026-12-03, three
 *    replies of 321 to 543 characters above such lines went on no card, which kept an older and much
 *    shorter text than the chat);
 * a decision line's part is its description when it gives no summary (reply-card.ts withPartSummary).
 * A working or waiting line whose part is bare holding words, in a turn with no message of his
 * there, moves only the state and the latest line. Such a part answers no message of his, so it
 * brings the card into his sight by nothing of its own (thread-view.ts hasUnreadReply).
 *
 * A line's `summary` (a session that still holds the older rule) becomes the latest line when the
 * line gives none, with a part; with no part (a reply made of lines only) the summary is the
 * description, as before.
 *
 * The status answer after a turn (sessions/status-threads.ts) writes its words to the latest line,
 * never over the description; only an answered or done line for a thread whose card holds no
 * description and no answer since his last message writes them as the description, as before
 * (statusLineWords), so a card never shows nothing.
 * Pure but for the switch.
 */
import type { CardTag } from '../../lib/card-tag.js';
import { stripTurnMarker } from '../../lib/turn-end-marker.js';
import { cutEnd } from '../text-cut.js';
import { THREAD_ANSWER_MAX, type OrgThread, type ThreadMessage } from './threads-model.js';
import { bareHold, isInterim } from './thread-answer-facts.js';
import type { StatusThreadLine } from '../sessions/status-thread-line.js';

/** The most of a reply one description holds: the cap an answer under his message has. */
export const REPLY_PART_MAX = THREAD_ANSWER_MAX;

/** A part as the chat shows it: Walnut's own lines out (status report, tasks line, turn marker), trimmed. Pure. */
export function replyPartText(part: string | undefined): string {
  return part ? stripTurnMarker(part).trim() : '';
}

/** What one line writes with the switch on: its description (`progress`, marked `part` when it is the reply), its latest line, and the length of a part over the cap (`cut`). */
export interface PartWords { progress?: string; part?: true; latest?: string; cut?: number }

/** The line's result is in (answered, done): its part is the description whatever the turn answered. */
const endsMatter = (state: string | undefined): boolean => state === 'answered' || state === 'done';

/**
 * What a state line writes with the switch on. `hisTurn`: the turn answered a message of his in this
 * thread (hisInTurn); with none, a working or waiting line's part is the description only when it is
 * not bare holding words (bareHold). `max`: the cap of a summary as the description (a lines-only reply). Pure.
 */
export function partWords(c: Pick<CardTag, 'state' | 'summary' | 'latest' | 'part'>, hisTurn: boolean, max: number): PartWords {
  const part = replyPartText(c.part);
  const summary = c.summary?.trim() || undefined;
  if (!part) {
    // A reply made of lines only: the summary is the description, as before.
    const progress = summary ? summary.slice(0, cutEnd(summary, max)) : undefined;
    return { ...(progress ? { progress } : {}), ...(c.latest ? { latest: c.latest } : {}), ...(summary && progress && progress.length < summary.length ? { cut: summary.length } : {}) };
  }
  const latest = c.latest ?? summary;
  if (!hisTurn && !endsMatter(c.state) && bareHold(part)) return latest ? { latest } : {};
  const progress = part.slice(0, cutEnd(part, REPLY_PART_MAX));
  return { progress, part: true, ...(latest ? { latest } : {}), ...(progress.length < part.length ? { cut: part.length } : {}) };
}

/**
 * The turn answered a message of his in this thread: one the reply saw (`saw`), within the turn
 * (after what the last ended turn read, up to its end); with no start of the turn known at all, only
 * his newest message there, and only while it has no answer (or holding words) and came after the
 * thread's last answer or description (review round 2, M2: a loss is acceptable, a wrong filing is
 * not; "every message with no answer" took an old one the description had answered). Pure.
 */
export function hisInTurn(t: Pick<OrgThread, 'messages' | 'replyAt'>, turn: { after?: string; upTo: string } | undefined, saw: (m: ThreadMessage) => boolean): boolean {
  return turnMessages(t, turn, saw).length > 0;
}

/** Those messages of his (hisInTurn), oldest first: the ones a part is filed under (reply-part-answers.ts). Pure. */
export function turnMessages(t: Pick<OrgThread, 'messages' | 'replyAt'>, turn: { after?: string; upTo: string } | undefined, saw: (m: ThreadMessage) => boolean): ThreadMessage[] {
  if (!turn) return [];
  const his = t.messages.filter((m) => saw(m) && m.via !== 'letter' && m.at <= turn.upTo);
  if (turn.after) return his.filter((m) => m.at > turn.after!);
  const newest = his[his.length - 1];
  if (!newest || (newest.answer && !isInterim(newest))) return [];
  let wrote = t.replyAt ?? '';
  for (const m of t.messages) if (m !== newest && m.answer && m.answer.at > wrote) wrote = m.answer.at;
  return newest.at > wrote ? [newest] : [];
}

/** The lines as the Done check reads them (done-read.ts tellDoneLate): a line under words of the reply reads those words, its card. Pure. */
export function doneLines<C extends Pick<CardTag, 'part' | 'summary'>>(cards: readonly C[]): C[] {
  return cards.map((c) => { const part = replyPartText(c.part); return part ? { ...c, summary: part } : c; });
}

/**
 * A line of the status answer with the switch on (review round 1, S1). A working or waiting line's
 * words are the latest line, never the description. An answered or done line on a thread whose
 * description this very turn's part wrote (partThisTurn) keeps that part, its words the latest line;
 * on any other thread its words are the description, as with the switch off (the same caps and news
 * mark: the line goes on as a status line does), and their cut the latest line. `op`: the turn the
 * answer is about (reply-card-op.ts answerBound; `since`, the end of the turn before). Pure.
 */
export function statusLineWords(t: PartThread, line: StatusThreadLine, op?: { since?: string }): StatusThreadLine {
  if (!line.progress || line.part) return line;
  if (endsMatter(line.state) && !partThisTurn(t, op)) return { ...line, latest: line.progress };
  const { progress, ...rest } = line;
  return { ...rest, latest: progress };
}

type PartThread = Pick<OrgThread, 'replyIs' | 'replyAt' | 'lineReplyAt'>;
/**
 * The thread's description is a part of the reply a card line wrote in the turn after `op.since`
 * (none known: any part a line wrote counts as this turn's, the conservative side: the part stays). Pure.
 */
export function partThisTurn(t: PartThread, op?: { since?: string }): boolean {
  if (t.replyIs !== 'reply' || !t.replyAt || t.lineReplyAt !== t.replyAt) return false;
  return !op?.since || t.replyAt > op.since;
}
