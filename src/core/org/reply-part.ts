/**
 * The reply is the card: what a line writes on its thread, whose description the session's chat
 * reply is.
 *
 * A card line's part (lib/card-tag.ts CardTag `part`: the reply's text between the line before it and
 * it) is the description, whole, with its internal lines out (as the chat shows it:
 * stripTurnMarker), up to REPLY_PART_MAX, when:
 *  - the turn answered a message of his in that thread (hisInTurn), or
 *  - the line says the matter's result is in (answered, done), or
 *  - a working or waiting line's part says more than that someone is on it (thread-answer-facts.ts
 *    bareHold, a measured cut of what goes on the card, never of what is his to read: reply-said.ts; 2026-12-03, three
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
import { mergeWrote } from './merge-wrote.js';
import type { CardTag } from '../../lib/card-tag.js';
import { stripTurnMarker } from '../../lib/turn-end-marker.js';
import { cutEnd } from '../text-cut.js';
import type { OrgThread } from './thread-types.js';
import type { ThreadMessage } from './thread-message-types.js';
import { THREAD_ANSWER_MAX } from './thread-answer-max.js';
import { answeredUpTo, asksAnswer, bareHold, isInterim, mayFillHeld, waitsForAnswer } from './thread-answer-facts.js';
import { asksOwnAnswer, lastFullAt, owedPlain } from './thread-answer-earlier.js';
import type { StatusThreadLine } from '../sessions/status-thread-types.js';
import { answerStands } from './request-groups.js';
import { asItWaits, leftBefore, unnamedAnswer } from './unnamed-answer.js';
import { pressesOn } from './thread-status5.js';
import { isTold, type RequestThread, type ThreadReply } from './thread-requests.js';

/** The turn as these rules read it (thread-mark-types.ts ReplyTurn). */
type TurnSpan = { after?: string; upTo: string; read?: readonly string[] };

/** The most of a reply one description holds: the cap an answer under his message has. */
export const REPLY_PART_MAX = THREAD_ANSWER_MAX;

/** A part as the chat shows it: Walnut's own lines out (status report, tasks line, turn marker), trimmed. Pure. */
export function replyPartText(part: string | undefined): string {
  return part ? stripTurnMarker(part).trim() : '';
}

/** What one line writes with the switch on: its description (`progress`, marked `part` when it is the reply), its latest line, and the length of a part over the cap (`cut`). */
export interface PartWords { progress?: string; part?: true; latest?: string; cut?: number }

/** The line's result is in (answered, done): its part is the description whatever the turn answered. */
export const endsMatter = (state: string | undefined): boolean => state === 'answered' || state === 'done';

/**
 * What a state line writes with the switch on. `hisTurn`: the turn answered a message of his in this
 * thread (hisInTurn); with none, a working or waiting line's part is the description only when it is
 * not bare holding words (bareHold), and a line that said update (CardTag `update`)
 * is news, never bare. `max`: the cap of a summary as the description (a lines-only reply). Pure.
 */
export function partWords(c: Pick<CardTag, 'state' | 'update' | 'summary' | 'latest' | 'part'>, hisTurn: boolean, max: number): PartWords {
  const part = replyPartText(c.part);
  const summary = c.summary?.trim() || undefined;
  if (!part) {
    // A reply made of lines only: the summary is the description, as before.
    const progress = summary ? summary.slice(0, cutEnd(summary, max)) : undefined;
    return { ...(progress ? { progress } : {}), ...(c.latest ? { latest: c.latest } : {}), ...(summary && progress && progress.length < summary.length ? { cut: summary.length } : {}) };
  }
  const latest = c.latest ?? summary;
  if (!hisTurn && !endsMatter(c.state) && !c.update && bareHold(part)) return latest ? { latest } : {};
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
export function hisInTurn(t: Pick<OrgThread, 'messages' | 'replyAt'>, turn: TurnSpan | undefined, saw: (m: ThreadMessage) => boolean): boolean {
  return turnMessages(t, turn, saw).length > 0;
}

/** `his`, messages of `t`, are all choices he pressed. Pure. */
export function allPresses(t: Pick<OrgThread, 'messages'>, his: ReadonlyArray<Pick<ThreadMessage, 'id'>>): boolean {
  if (!his.length) return false;
  const presses = pressesOn(t as never);
  return his.every((m) => presses.has(m.id));
}

/** All the turn read of his in this thread is choices he pressed (thread-status5.ts pressesOn): its words are about those, unless its line names a question. Pure. */
export function pressesInTurn(t: Pick<OrgThread, 'messages' | 'replyAt'>, turn: TurnSpan | undefined, saw: (m: ThreadMessage) => boolean): boolean {
  return allPresses(t, turnMessages(t, turn, saw));
}

/** What a turn read of his on a card: nothing, only choices he pressed, or a message that asks. With one of the first two, words that name none go by what waits (unnamed-answer.ts). */
export type ReadOfHis = 'none' | 'press' | 'asks';
export const readOfHis = (t: Pick<OrgThread, 'messages'>, his: ReadonlyArray<Pick<ThreadMessage, 'id'>>): ReadOfHis => (!his.length ? 'none' : allPresses(t, his) ? 'press' : 'asks');

/** His message is one the turn read: one it names (turn-read-his.ts), else one in its span. Pure. */
export const readInTurn = (m: Pick<ThreadMessage, 'id' | 'at'>, turn: Pick<TurnSpan, 'after' | 'read'>): boolean => (turn.read ? turn.read.includes(m.id) : !turn.after || m.at > turn.after);

/** Those messages of his (hisInTurn), oldest first: the ones a part is filed under (reply-part-answers.ts). Pure. */
export function turnMessages(t: Pick<OrgThread, 'messages' | 'replyAt'>, turn: TurnSpan | undefined, saw: (m: ThreadMessage) => boolean): ThreadMessage[] {
  if (!turn) return [];
  const his = t.messages.filter((m) => saw(m) && m.via !== 'letter' && m.at <= turn.upTo);
  // The messages it read, named where its span holds more than this turn (turn-read-his.ts).
  if (turn.read || turn.after) return his.filter((m) => readInTurn(m, turn));
  const newest = his[his.length - 1];
  if (!newest || !waitsForAnswer(t, newest)) return [];
  // What was written once this turn was over is a later turn's (a late end is read after it), and says nothing of what this one answered.
  const before = (at: string | undefined): string => (at && at <= turn.upTo ? at : '');
  let wrote = before(t.replyAt);
  for (const m of t.messages) if (m !== newest && before(m.answer?.at) > wrote) wrote = m.answer!.at;
  return newest.at > wrote ? [newest] : [];
}

/**
 * Whether a part on thread `t` may fill holding words there (partMessageIds `held`): not when the
 * turn answered none of his messages on `t` while it answered one of his on another open thread no
 * line of the turn names (`lined`: every thread a line names, a merge line's two included), whose
 * answer these words are, spoken on this card (QA r28, 2026-12-13: q1's holding words took the
 * answer to his question on another thread). There only a message still owed an answer counts
 * (waitsForAnswer and asksOwnAnswer, the filters mayFillHeld and owedPlain use): one marked as asking nothing, a
 * choice, a dropped delivery or a question already answered (a thread_update of this turn) is no
 * answer these words could be (review r1, M1). `his`: the turn's messages of his on a thread
 * (turnMessages, with the caller's window and saw). Read only at the turn's end (partAnswers): which
 * threads the turn's lines name is known only then, so the live card keeps the fill while it streams
 * and in this one shape the words move once, at the swap to the stored card (review r1, M2 and M3). Pure.
 */
export function heldFills(t: OrgThread, threads: readonly OrgThread[], lined: ReadonlySet<string>, his: (x: OrgThread) => readonly ThreadMessage[]): boolean {
  if (his(t).some(asksOwnAnswer)) return true; // a marked thanks on this card answers nothing here either (review r2, M1b)
  return !threads.some((x) => x.id !== t.id && !x.closed && !x.movedTo && !lined.has(x.id) && his(x).some((m) => asksOwnAnswer(m) && waitsForAnswer(x, m)));
}

/**
 * The ids of his messages a turn's part is filed under, oldest first: the turn's messages
 * (turnMessages) that are not holding words, and every earlier one held by holding words that the
 * result may fill (thread-answer-facts.ts mayFillHeld: never while a newer message of his there still
 * waits), as one exchange; one held by news he was given (an update) is left once a newer message of his
 * has its answer (gaveNews). `also`: a message the caller counts as the turn's too (reply-part-answers.ts:
 * another read of a turn already filed). `full`: the words are a full answer (thread-answer-earlier.ts
 * fullAnswer), so every message owedBefore names goes with them, unless the turn holds a question of his of its
 * own: the words answer that one, and an older one with no answer stays unanswered (2026-12-23, production: one
 * answer stood under two of his questions, right under one). One a merge brought in still takes them (arrivedAt,
 * thread-answer-earlier.ts: else its reminder never ended). `held` false: the words are the
 * answer to a message of his on another thread, spoken on this card (heldFills, the store's only:
 * the live card passes none), so they fill no holding words here. The one rule of both the store
 * (partAnswers) and the live card (web card-live-thread.ts liveAnswers). Pure.
 */
export function partMessageIds(t: Pick<OrgThread, 'messages' | 'replyAt' | 'reply' | 'reply_by' | 'replyIs' | 'state'>, turn: TurnSpan | undefined, saw: (m: ThreadMessage) => boolean, also?: (m: ThreadMessage) => boolean, full = false, held = true): string[] {
  const his = turnMessages(t, turn, saw);
  const now = new Set(his.filter((m) => !isInterim(m)).map((m) => m.id));
  const owed = new Set(full ? owedBefore(t, turn, saw).filter((m) => !!m.arrivedAt || !his.some(asksOwnAnswer)).map((m) => m.id) : []);
  const answered = answeredUpTo(t);
  const fills = (m: ThreadMessage): boolean => held && m.via !== 'letter' && isInterim(m) && mayFillHeld(t, m) && !(gaveNews(m) && m.at < answered);
  return t.messages.filter((m) => now.has(m.id) || !!also?.(m) || fills(m) || owed.has(m.id)).map((m) => m.id);
}

/**
 * His message's newest reply is news (state="update", or words that say nothing of themselves: thread-requests.ts answerSays): the work on it goes on, and he has words to
 * read under it. With a newer message of his answered since, words that name no message are that newer one's, never
 * filed here too (2026-12-23, production: one reply stood under two of his questions). Pure.
 */
function gaveNews(m: ThreadMessage & { replies?: ReadonlyArray<Pick<ThreadReply, 'kind' | 'told' | 'mergeOf' | 'acted' | 'at'>> }): boolean {
  const last = m.replies?.filter((r) => !mergeWrote(r)).pop();
  return last?.kind === 'update' && !isTold(last);
}

/**
 * A full answer (partAnswers: an answered or done line whose words read on their own) also goes under
 * every message of his there the session has read that is still owed one (thread-answer-earlier.ts
 * owedPlain: no answer at all, and newer than the thread's last full reply before this write): read by
 * an earlier turn (at or before `turn.after`, what the last ended turn read; none when it is not known)
 * or by this one (up to its
 * newest message of his the reply saw; the queue hands lines over oldest first). A message holding
 * holding words keeps the old rule (mayFillHeld above). 2026-12-12: a message moved in by a merge
 * after its own turn, or one outside every later turn's window, kept no answer, and the overdue
 * recheck kept sending the node back to a thread it had answered. Pure.
 */
export function owedBefore(t: Pick<OrgThread, 'messages' | 'replyAt' | 'reply' | 'reply_by' | 'replyIs'>, turn: TurnSpan | undefined, saw: (m: ThreadMessage) => boolean): ThreadMessage[] {
  // No start of the turn known (a new session's first turn): what it read is not known either, and a loss is
  // acceptable where a wrong filing is not (review round 2, M2).
  if (!turn?.after) return [];
  let readTo = turn.after;
  for (const m of turnMessages(t, turn, saw)) if (m.at > readTo) readTo = m.at;
  const full = lastFullAt(t);
  // His newest message that asks an answer, the one the status answer's reminder names (sessions/status-thread-line.ts
  // answerInReply), is owed while it has no answer at all, whatever full reply came after it: it waits for the reminder,
  // so a reply that was not filed under it (a node's summary before a fix of 2026-12-20, one written while it sat in the
  // queue) left the reminder told after every turn while no answer could ever go under it. No newer question of his is
  // there for these words to be meant for. An older one keeps repro C (owedPlain).
  const newest = [...t.messages].reverse().find(asksAnswer);
  const last = newest && !newest.answer && asksOwnAnswer(newest) ? newest : undefined;
  // One in the span another turn read is that turn's to answer.
  const others = (m: ThreadMessage): boolean => !!turn.read && m.at > turn.after! && !turn.read.includes(m.id);
  return t.messages.filter((m) => m.at <= readTo && m.at <= turn.upTo && saw(m) && !others(m) && (m === last || owedPlain(t, m, full)));
}

/**
 * Of `ids` (messages of `t` one answer would go under, in the thread's order), those it is the answer of. Where the card
 * draws his questions as Requests (threads_request_response), an answer stands for one Request: what the line's continues
 * named (`named`: the agent's own word), else the one of the turn's newest question of his (`own`), else, naming none, the one Request that
 * waits, or none of several (unnamed-answer.ts). A question in another Request keeps its "No reply yet" until an answer is filed under it or names it (2026-12-26:
 * he asked in two Requests, the agent answered the second, and its words were filed under the first too). What asks for
 * nothing (a thanks, a choice) stays as it was, and what an earlier read of the turn filed (`also`) keeps it. Asked by every door that files one answer under several of his messages
 * (threads-model.ts updateThread, reply-part-answers.ts partAnswers, web card-live-thread.ts liveAnswers). Pure.
 */
export function itsRequestOnly(t: Pick<OrgThread, 'messages'>, ids: readonly string[], opts: { own?: (id: string) => boolean; named?: (id: string) => boolean; also?: (id: string) => boolean; /** The turn read only choices he pressed (pressesInTurn). */ onPress?: boolean; /** What the last ended turn had read: what it left waiting is another question (unnamed-answer.ts leftBefore). */ readTo?: string | undefined } = {}): string[] {
  const asks = new Set(t.messages.filter(asksOwnAnswer).map((m) => m.id));
  const questions = ids.filter((id) => asks.has(id));
  if (!questions.length) return [...ids];
  const as = leftBefore(t, opts.readTo, opts.readTo ?? '') as unknown as RequestThread;
  const named = opts.named ?? (() => false), own = opts.own ?? (() => false), also = opts.also ?? (() => false), newest = [...questions].reverse();
  const its = newest.find((id) => named(id)) ?? newest.find((id) => own(id)) ?? newest.find((id) => also(id)), none = its ? null : unnamedAnswer(as, opts.onPress);
  // Several wait and it names none: it is the answer of no question that needs one of its own ('' is in no Request).
  const at = its ?? (none?.which.length ? '' : none?.to.at(-1)) ?? newest[0]!;
  const stands = answerStands(asItWaits(as));
  return ids.filter((id) => !asks.has(id) || named(id) || also(id) || stands(at, id));
}

/**
 * A line of the status answer with the switch on: its words are the latest line, never the
 * description, whatever its state and whoever wrote the description (a reply's part, an op, an
 * older line), so it never fills or replaces an answer under his message either (threads-model.ts
 * files a new description there). The card's words are the reply's part or the session's own op; the
 * status answer says where the thread stands (2026-12-03: half the descriptions not written by an op
 * in the half hour after the switch went on were a status answer's 7 to 41 characters, an answer of
 * up to 819 characters under his message beside them; review round 1, S1, had kept an answered
 * line's words as the description where no part of the turn wrote one). An answered or done line
 * that would leave his newest message there with nothing to read is not written at all
 * (status-thread-line.ts answerInReply). Pure.
 */
export function statusLineWords(line: StatusThreadLine): StatusThreadLine {
  if (!line.progress || line.part) return line;
  const { progress, ...rest } = line;
  return { ...rest, latest: progress };
}

