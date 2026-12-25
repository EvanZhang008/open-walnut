/**
 * What of a turn's card lines was not written is told to the session that wrote them, once
 * (2026-11-30, production: the lines refused at a turn's end were only logged; the node believed them
 * written, and the user saw duplicate cards and results that never reached a card). Only that: a line
 * written as given is told nothing about its words (2026-12-23, the user: no pile of checks over an
 * agent's words); what a fast model reads unsaid on a written card is card-full.ts's one note.
 *
 * reply-card.ts applyReplyCards hands every refusal here (tests/core/org/reply-card-told-guard.test.ts),
 * built by `refusal`. Each is logged, and told:
 *  - on its thread's row of the status question asked right after the turn (the first choice:
 *    sessions/status-thread-asked.ts noteRefusedRow, status-threads.ts threadQuestionBlock);
 *  - on the session's next message (sessions/status-riding.ts rideLine).
 * Both hold one item: it rides the next message from the turn's end on, and the question that lists
 * its thread takes it off (toldOnRows), so whichever comes first tells it and the other says nothing.
 * A thread the question does not list (closed, moved, waiting on him, left out), a session that is
 * not asked, or a question that is off: the next message tells it.
 *
 * A decision for him that was not written (`decision`) is told at once instead, as ONE note into the
 * session, in place of both: he does not see that decision, the session believes it asked him, and it may
 * wait idle on his answer, so no next message would come (2026-12-01 and 2026-12-23: his question was
 * lost until he happened to write again). Only to the task's delivery session, never to a finished task
 * or a session he stopped himself, and NOTES_IN_A_ROW per thread while the same decision keeps failing;
 * otherwise, or when the send fails, it is told as above.
 *
 * Said once per turn end: one refusal is told once for the turn end that refused it, and the same
 * mistake in a later turn's lines is told again. A line the Stop check sent back as unread and that is
 * still unread at the turn's end is told here too, in the same words (reply-card-stop.ts CARD_STOP_LINES:
 * its hook may have timed out at the CLI, review 2026-11-30). A state line whose
 * new words wrote nothing (`unwritten`, threads_line_words_current) is told once while its reason
 * stands: the node gives that line every turn, so it is told again only after a line wrote the
 * thread (unwrittenText). A line for a thread he closed himself (`standing`) is told once per thread
 * and session (SAID_MS): the thread never opens for a session, so a second tell says nothing new
 * (2026-12-11, thread-closed-by.ts). Kept in memory.
 */
import { log } from '../../logging/index.js';
import { buildWalnutMessage } from '../peers/walnut-message-tag.js';
import { WORDS_ON_NO_CARD, type CardRead, type CardTag } from '../../lib/card-tag.js';
import { LATER_WORDS_ON_NO_CARD } from '../../lib/card-merge-line.js';
import { closeKey, needsKey } from './reply-card-decision.js';
import { THREAD_REPLY_MAX } from './threads-model.js';
import { clause } from '../../utils/format.js';
import { joinWords } from './thread-agent-files-switch.js';
import { underNow } from './thread-under.js';
import { replyIsCardNow } from './reply-is-card-switch.js';
import type { SaidRefusal } from './thread-requests-said.js';
import type { GoesOnRefusal } from './thread-goes-on.js';
import { LINE_TOLD, LINE_TOLD_ALWAYS, lineWordsCurrentNow, toldReason, type LineOutcome, type LineUnwrittenReason } from '../sessions/status-thread-line.js';

export type RefusalKind = 'asksOn' | 'stands' | 'beside' | 'seen' | 'until' | 'unread' | 'opening' | 'unnamed' | 'gone' | 'merge' | 'under' | 'close' | 'needs' | 'yielded' | 'nothing' | 'unwritten' | 'thin' | 'asks' | 'cut' | 'newer' | 'turnunread' | 'said' | 'notapplied';

/** A card line that was not written, or (`notice`) one that was and whose session is told something of it. */
export interface LineRefusal {
  kind: RefusalKind;
  /** The thread the line named, when it named one. */
  thread?: string;
  /** One key per thing, so it is told once. */
  key: string;
  /** The store's or the reader's own reason (the log, and applyReplyCards' answer). */
  reason: string;
  /** A line for a closed thread that carried a result: that result is on no card now. */
  lostResult?: boolean;
  /** A Done check verdict took the line's words and state off the card again after they were written (done-turn-end.ts). */
  undone?: true;
  /** A state line with new words that wrote nothing (sessions/status-thread-line.ts LINE_TOLD): why, and (store_refused) the store's words. */
  why?: LineUnwrittenReason;
  store?: { code: string; text: string };
  /** kept_result: how many characters the new words may take above the whole result. */
  room?: number;
  /** yielded with no earlier turn end known (reply-card-op.ts): the op may be older than this turn. */
  unbounded?: true;
  /** yielded, but the op gave the card no question, so it asks this line's now (reply-card-decision.ts giveLineQuestion). */
  question?: string;
  /** One of several refusals of one kind on one thread that each ride on their own (said: continues and replaces). */
  rideApart?: string;
  /** The line was taken as given: this only tells what came of it. It is answered in `notes`, never as refused, and never marks the thread's row "not written". */
  notice?: true;
  /** Its line put a decision to him, which he does not see now: told at once, as a note of its own. */
  decision?: true;
  /** Its reason stands whatever the turn (a thread he closed himself): told once by its key, not once per turn end (saidKey). */
  standing?: true;
}

/** A line that was not written, and why (one line, for the session or the log). */
export interface CardRefusal { thread: string; reason: string }

/** What applyReplyCards answers: the lines that were not written, and beside them what it tells of the ones that were. Pure. */
export const lineAnswers = (rs: readonly LineRefusal[]): { refused: CardRefusal[]; notes: CardRefusal[] } => {
  const of = (notice: boolean) => rs.filter((r) => !!r.notice === notice).map((r) => ({ thread: r.thread ?? '', reason: r.reason }));
  return { refused: of(false), notes: of(true) };
};

const oneLine = (s: string) => s.replace(/\s+/g, ' ').trim();
const errorText = (err: unknown) => oneLine(err instanceof Error ? err.message : String(err));

/** The key prefix of a state line's unwritten words (refusal.unwritten). */
const UNWRITTEN = 'unwritten:';

/** Why a line's seen="yes" marked nothing (thread-goes-on.ts), in the session's words. */
const GOES_ON_WHY: Record<GoesOnRefusal, string> = {
  not_his: 'no message he typed this turn is on that thread',
  too_soon: 'your last answer there came too shortly before his message for him to have read it',
  decides: 'it asks him to choose, and only his choice settles that',
  his_to_read: 'your last answer there is one he must read himself',
};

/** Every refusal is built here. Pure. */
export const refusal = {
  unread: (error: string, thread?: string): LineRefusal => ({ kind: 'unread', key: `unread:${error}`, reason: error, ...(thread ? { thread } : {}) }),
  /** An opening line or its pair went wrong (lib/card-pairs.ts): its words are on no card. Told as its reason, after the turn only. */
  opening: (error: string, thread?: string): LineRefusal => ({ kind: 'opening', key: `opening:${error}`, reason: error, ...(thread ? { thread } : {}) }),
  unnamed: (value: string): LineRefusal => ({ kind: 'unnamed', key: `unnamed:${value}`, reason: value }),
  /** `standing`: the thread is closed by him (thread-closed-by.ts closedByHim), so the line is told once, not every turn it comes again. */
  gone: (c: CardTag, why: string, closed: boolean, standing = false): LineRefusal => ({
    kind: 'gone', thread: c.thread, key: `gone:${c.thread}`, reason: why,
    ...(closed && (!!c.summary || c.state === 'answered' || c.state === 'done') ? { lostResult: true } : {}),
    ...(standing ? { standing: true as const } : {}), ...(c.state === 'needs' ? { decision: true as const } : {}),
  }),
  /** `words`: where the words above the refused merge line went (reply-card-merged.ts mergeWordsLand): on no card, or on `on`'s own line. */
  merge: (c: CardTag, err: unknown, words?: 'nowhere' | { on: string }): LineRefusal => ({ kind: 'merge', thread: c.thread, key: `merge:${c.thread}:${c.merge}`, reason: `${errorText(err)}${words === 'nowhere' ? `; the words above its merge line were filed on no card: give them on a line of ${c.thread} or ${c.merge}` : words ? `; the words above its merge line were filed as ${words.on}'s answer, not ${c.thread}'s` : ''}` }),
  /** `standing`: the thread it names is closed by him (thread-under.ts underHisClose): told once, not every turn the line comes again. */
  under: (c: CardTag, err: unknown, standing = false): LineRefusal => ({ kind: 'under', thread: c.thread, key: `under:${c.thread}:${c.under}`, reason: errorText(err), ...(standing ? { standing: true as const } : {}) }),
  /** A snoozed line whose until the store refused: its state is written, and it waits until `runs`. */
  until: (c: CardTag, err: unknown, runs?: string): LineRefusal => ({ kind: 'until', thread: c.thread, key: `until:${c.thread}:${c.until ?? ''}`, reason: `${c.thread}: the time you gave (until="${c.until ?? ''}") is not set: ${errorText(err)} ${runs ? `You are woken at ${runs} instead` : 'Nothing wakes you for it'}; give its snoozed line again with until="4h" or a time still to come to change that.` }),
  /** The question of a status answer, put on the reply its turn wrote (ask-on-reply.ts): where it stands now. */
  asksOn: (thread: string, askId: string, ask: string): LineRefusal => ({ kind: 'asksOn', thread, key: `asksOn:${askId}`, reason: `${thread}: your question "${oneLine(ask)}" (${askId}) stands on your reply there now, with its choices, until he answers. To take it back: thread_update {"id":"${thread}","state":"wip"}.`, standing: true, notice: true }),
  /** A state line under the decision the turn's own thread_update asked (reply-card-op.ts opAskedThisTurn): it stays up. */
  stands: (thread: string): LineRefusal => ({ kind: 'stands', thread, key: `stands:${thread}`, reason: `${thread}: your decision there still waits for him, as your thread_update of this turn asked it; your line changed only its latest line. To take it back: thread_update {"id":"${thread}","state":"wip"}.`, standing: true, notice: true }),
  /** The words above a decision line answer more of his messages than the decision its thread_update asked (reply-part-answers.ts saidByAsk): unread beside it. */
  beside: (thread: string, at: string): LineRefusal => ({ kind: 'beside', thread, key: `beside:${thread}`, reason: `${thread}: your reply of ${at} is his to read beside the decision your thread_update asked, for more than one message of his waited there for an answer. If the decision says all of it, he reads the same twice: send thread_update {"id":"${thread}","covers":"${at}"} alone, no words. If not, leave it.`, standing: true, notice: true }),
  /** A line's seen="yes" that marks nothing (thread-goes-on.ts): said once per thread, the rest of the line is written. */
  seen: (thread: string, why: GoesOnRefusal): LineRefusal => ({ kind: 'seen', thread, key: `seen:${thread}`, reason: `${thread}: seen="yes" marked nothing: ${GOES_ON_WHY[why]}. That answer stays unread until he acts on it.`, standing: true, notice: true }),
  /** A snoozed line whose time is shorter than a session's snooze may be: the store made it longer (snoozeRaisedNote). */
  shortUntil: (c: CardTag, words: string): LineRefusal => ({ kind: 'until', thread: c.thread, key: 'until:short', reason: `${c.thread}: ${words}`, standing: true, notice: true }),
  /** A snoozed line with a time on a thread he put aside himself (hisSnoozeNote): his time stands. */
  hisSnooze: (c: CardTag, words: string): LineRefusal => ({ kind: 'until', thread: c.thread, key: `until:his:${c.thread}`, reason: `${c.thread}: ${words}`, standing: true }),
  /** A snoozed line with no time: said once per session (`standing`), its thread is only the first it happened on. */
  noUntil: (c: CardTag, hours: string): LineRefusal => ({ kind: 'until', thread: c.thread, key: 'until:none', reason: `${c.thread} is snoozed with no time given: you are woken in ${hours} to look at it again (a parked task: when its own wait ends), so nothing waits forgotten; each time nothing new came the next wait is longer. Say until="2d" on the line to choose.`, standing: true, notice: true }),
  /** `standing`: as gone's (a thread he closed himself): told once, not every turn the line comes again. */
  close: (c: CardTag, err: unknown, standing = false): LineRefusal => ({ kind: 'close', thread: c.thread, key: `close:${closeKey(c)}`, reason: errorText(err), ...(standing ? { standing: true as const } : {}) }),
  /** `standing`: as gone's (a thread he closed himself): told once, not every turn the line comes again. */
  needs: (c: CardTag, err: unknown, standing = false): LineRefusal => ({
    kind: 'needs', thread: c.thread, key: `needs:${needsKey(c)}`, reason: errorText(err), ...(standing ? { standing: true as const } : {}), decision: true, }),
  /** The turn's own thread_update wrote the thread, and the line says another state or summary (reply-card.ts cardLines). */
  yielded: (c: Pick<CardTag, 'thread'>, unbounded = false, question?: string): LineRefusal => ({ kind: 'yielded', thread: c.thread, key: `yielded:${c.thread}`, reason: `${c.thread}: the thread_update ${unbounded ? 'it holds' : 'of this turn'} stands, ${question ? 'only the question of its line was' : 'its line was not'} written`, ...(unbounded ? { unbounded: true as const } : {}), ...(question ? { question } : {}) }),
  /**
   * A line of a turn end read after a newer one (turn-end-late.ts): what was written on its thread
   * since that turn ended stands. `ask`: it was a decision line (state needs), which then was NOT put
   * to him: the session hears so, and that a decision that still stands goes in its next reply again
   * (review round 1 of Part A, S5). `what`: the kind of line (a merge, under or close line).
   */
  newer: (thread: string, opts: { ask?: string; what?: 'merge' | 'under' | 'close' } = {}): LineRefusal => ({ kind: 'newer', thread, key: `newer:${opts.ask !== undefined ? 'needs:' : opts.what ? `${opts.what}:` : ''}${thread}`, ...(opts.ask !== undefined ? { decision: true as const } : {}), reason: opts.ask !== undefined
    ? `${thread}: a newer turn already wrote this thread, so this decision was NOT put to him. If it still stands, write its needs line again in your next reply, on ${thread}, asking: "${opts.ask}"`
    : `${thread}: a newer turn already wrote this thread, so this ${opts.what ? `${opts.what} ` : ''}line was not applied (its words are filed). Nothing to redo.` }),
  /** A turn end heard late whose messages could not all be read for sure (turn-lines-durable.ts): their lines, if any, may be unwritten. Told once, after the turn. */
  turnUnread: (endedAt: string): LineRefusal => ({ kind: 'turnunread', key: `turnunread:${endedAt}`, reason: `Walnut could not read all of your turn that ended at ${endedAt}: write any card line of it again in your next reply.` }),
  /** The turn end's write of the lines failed part way, or before it began (reply-card.ts applyReplyCards, card-lines-lost.ts): some or all were not written. Told once per turn end. */
  notApplied: (endedAt: string): LineRefusal => ({ kind: 'notapplied', key: `notapplied:${endedAt}`, reason: `Walnut failed while writing the card lines of your turn that ended at ${endedAt}, so some or all of them were not written: read each thread they named (thread_get) and write again, in your next reply, every line whose state or words are not there.` }),
  /** The Done check read the line's words as only handing the work on (done-turn-end.ts): they are not on the card. `undone`: they were, and were taken off again. */
  nothing: (thread: string, summary: string, why = '', undone = false): LineRefusal => ({ kind: 'nothing', thread, key: `nothing:${thread}:${summary}`, reason: `${thread}: the Done check read its card as handed on${why ? ` (${why})` : ''}; ${undone ? 'its words and state were taken off the card again' : 'its words were not written'}`, ...(undone ? { undone: true as const } : {}) }),
  /** A state line whose new words wrote nothing (threads_line_words_current; reply-card.ts writeCards). Told once while it stands. */
  unwritten: (thread: string, why: LineUnwrittenReason, store?: { code: string; text: string }, room?: number): LineRefusal => ({ kind: 'unwritten', thread, key: `${UNWRITTEN}${thread}:${why}`, reason: `${thread}: its line's words were not written (${why}${store ? `: ${store.code}` : ''})`, why, ...(store ? { store } : {}), ...(room !== undefined ? { room } : {}) }),
  /** Written, but read alone the card leaves something unsaid (card-full.ts, after the turn's end): `note` is what it is told. */
  thin: (thread: string, note: string): LineRefusal => ({ kind: 'thin', thread, key: `thin:${thread}:${note}`, reason: note }),
  /** Written as a result, yet its own words ask him something its work waits on (card-ask.ts, threads_ask_is_needs): its own ride, never the gap's. */
  asks: (thread: string, note: string): LineRefusal => ({ kind: 'asks', thread, key: `asks:${thread}:${note}`, reason: note }),
  /** A place a line named for its reply (continues, replaces) the server refused (thread-requests-said.ts): the line was written, its reply filed by the rule. Or its same (request-words-write.ts): nothing grouped. */
  said: (r: SaidRefusal): LineRefusal => ({ kind: 'said', thread: r.thread, key: `said:${r.thread}:${r.what}:${r.code}`, reason: r.text, rideApart: r.what }),
  /** Written, but a line's summary was over what a card holds and lost its end (card-full.ts lineSummaryMax). `name`: its thread, or a new thread's title. */
  /** `inReply` (threads_reply_is_card): the words were a card line's, whose card is the reply; a part's words or a summary's say where they go then. */
  cut: (name: string, length: number, max: number, thread?: string, inReply?: 'part' | 'summary' | 'turn'): LineRefusal => ({
    kind: 'cut', key: `cut:${thread ?? name}:${length}`, ...(thread ? { thread } : {}),
    reason: inReply === 'turn'
      ? `${name}: its words in this turn's messages are ${length.toLocaleString('en-US')} characters together and his card keeps ${max.toLocaleString('en-US')}: the newest are whole, the oldest lost their end. Say less in the reply, or point to a file by its path.`
      : `${name}: its ${inReply === 'part' ? 'part of the reply' : 'summary'} is ${length.toLocaleString('en-US')} characters and his card keeps the first ${max.toLocaleString('en-US')}; the rest was dropped. `
      + (inReply === 'part' ? 'Say less in the reply, or point to a file by its path.'
        : inReply === 'summary' ? 'Put its words in the reply above its line instead, or point to a file by its path.'
          : 'Write it within that with thread_update {"id":"...","reply":"..."}, longer detail in a file by its path.'),
  }),
};


/** What a state line whose new words wrote nothing is told, by why: what stands, and what to do instead. */
export function unwrittenText(thread: string, why: LineUnwrittenReason | undefined, store?: { code: string; text: string }, room?: number): string {
  if (why === 'picture_lost') return lostPictureText(thread);
  const head = `${thread}: the words of this card line were not written`;
  switch (why) {
    // The numbers make it followable: a whole over the card's size is clipped, cutting the result's tail.
    case 'kept_result': return room !== undefined && room < 1
      ? `${head}: the result he has not read fills its card by itself, with no room for words above it (0 characters). Write the whole card yourself with thread_update {"id":"${thread}","state":"done","reply":"<your new words and what of the result still holds, within ${THREAD_REPLY_MAX.toLocaleString('en-US')} characters>"}.`
      : `${head}: its card holds a result he has not read, and your words with that whole result do not fit on it. Give its line again with words of at most ${room ?? 'a few hundred'} characters: Walnut keeps the result under them itself, whole and unshortened.`;
    case 'acked': return `${head}: he acknowledged its result. A line with state="done" needs="nothing" closes it; real news for him goes on with thread_update {"id":"${thread}","state":"done","reply":"..."}.`;
    case 'nothing_to_read': return `${head}: it gave no words of its own (none, or words the Done check read as only handing the work on), and its card holds nothing for him to read (no summary, no answer under a message of his), so it keeps its state. Give the line again with what he should read, readable on its own.`;
    case 'answer_in_reply': return `${thread}: this status line did not mark it answered: his newest message there still waits, and no part of your reply answered it. The answer goes in your chat reply, above this thread's card line.`;
    // A reopen or a needs a line never makes: giving the line again would be dropped the same way.
    case 'store_refused': return store?.code === 'hands_to_user'
      ? `${head}: a card line neither opens a closed thread again nor hands one to him, so its card stands as it was. A closed thread opens again by his own words on it, or by thread_update {"id":"${thread}","reopen":true} where Walnut allows it; a decision for him is a needs line.`
      : `${head}: Walnut refused the write${store ? ` (${oneLine(store.text).replace(/[.\s]+$/, '')})` : ''}. Its card says what it said before; give its line again with that fixed, or say it with thread_update {"id":"${thread}",...}.`;
    default: return `${head}${why ? ` (${why})` : ''}.`;
  }
}

/** A line moved its card's state with words that do not fit above the node's own picture (sessions/status-thread-line.ts picture_lost). */
export const lostPictureText = (thread: string): string =>
  `${thread}: its line's state and words were written, but they did not fit above the fuller summary your thread_update had written there, so that summary is no longer on the card. To keep what of it still holds, write the whole card again with thread_update {"id":"${thread}","reply":"<your new words and what of that summary still holds, within ${THREAD_REPLY_MAX.toLocaleString('en-US')} characters>"}.`;

/** A line whose words the Done check read as only handing the work on: they are on no card, and what to give instead. */
export const nothingText = (thread: string, undone: boolean): string =>
  `the words of the line for ${thread} only say the work was passed on or is under way, so ${undone ? 'they were taken off the card again, and it holds what it held before that line' : 'they were not written on the card'}. If nothing is in for him yet, its line with state="snoozed" (others or a time have it) or state="wip"; ${underNow() ? `if it serves the work of another open thread, ${joinWords(thread)}; if a separate question of it, add under="th-..."` : `if it is the same matter as another open thread, ${joinWords(thread)}`}; if the result is in, ${replyIsCardNow() ? 'say it in the reply above the same line' : 'the same line again with summary="<the result>"'}.`;

const period = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/**
 * What a line the store refused is told. `needs` passes the store's own refusal on (threads-store.ts
 * patchThread), which names thread_update only for what a line cannot carry (supersedes,
 * separate_reason, same_ask_reason), and says which attributes its fields are.
 */
export const LINE_TOLD_TEXTS = {
  /** A line that names no open thread of the task (reply-card.ts notOpenReason). */
  gone: (why: string) => `${clause(why)}. That line is not written; give no line for it.`,
  /** A state line with no thread id where one belongs (lib/card-tag.ts `unnamed`): a placeholder, "none", a made-up id. */
  unnamed: (value: string) => `a card line named no thread (thread=${JSON.stringify(value)}): a line is only for a thread whose id you were given, in the note on his message or here. That line is not written; give no line for it.`,
  merge: (thread: string, why: string) => `${thread} was not merged: ${period(why)}${/\buser_words\b/.test(why) ? ' In a merge line user_words is words="...".' : ''} Give it a line with its own state, or merge it into a thread that takes it${underNow() ? ' (a separate question of it: under="th-..." on its line)' : ''}.`,
  /** A close on his words (state done with words) the store refused (reply-card-decision.ts applyCloseCard). */
  close: (thread: string, why: string) => `${thread} was not closed. ${period(why)}${/\buser_words\b/.test(why) ? ' In a card line user_words is words="...".' : ''} Give it a line with its own state, or its line again with words="..." quoting him exactly.`,
  needs: (thread: string, why: string) => `the decision on ${thread} was not put to him. ${period(why)}${/\buser_kind\b/.test(why) ? ' In a card line user_kind is kind="..." and user_kind_why is why="...".' : ''}${/\boptions\b/.test(why) ? ' In a card line they are options="first; second", 1 to 5, the one you recommend first.' : ''} Its card line again, with that fixed.`,
  /** A line's under="..." the store refused (thread-under.ts underRefusal: the switch, or the layer's own rules). */
  under: (thread: string, why: string) => `${thread} was not put under another thread: ${period(why)} Give it a line with its own state, or under="th-..." naming an open thread.`,
} as const;

/** A line that yielded to the turn's own thread_update: what stands, and where a newer word goes. */
export const yieldedText = (thread: string): string =>
  `${thread}: your thread_update of this turn stands, so this card line (its state and summary) was not written. A newer word for it goes in with thread_update {"id":"${thread}","reply":"...","state":"..."}.`;

/** The same, when no earlier turn end was known (reply-card-op.ts): the op may be from any turn. */
export const yieldedUnboundedText = (thread: string): string =>
  `${thread}: the summary your thread_update wrote on it stands, so this card line (its state and summary) was not written. To change it, write it with thread_update {"id":"${thread}","reply":"...","state":"..."}.`;

/** The same, when the op gave the card no question and the line's was written: his answer is to that question. */
export const yieldedQuestionText = (thread: string, question: string): string =>
  `${thread}: your thread_update stands but gave no question, so only this card line's question was written, and his answer there is to it: "${oneLine(question)}"`;

/** The thread a reader's error names, if any. */
export const threadIn = (error: string): string | undefined => /\bth-[0-9a-f]{6,32}\b/.exec(error)?.[0];

/**
 * What a turn's reads tell (reply-card.ts applyReplyCards): the last message's lines that could not be read and its
 * placeholders where a thread id belongs, as the Stop check reads them; and an earlier message's line whose words went
 * on no card (WORDS_ON_NO_CARD; a later plain line's, LATER_WORDS_ON_NO_CARD), which no check reads there (review
 * answer-once r2, M1), each once. Pure.
 */
export function readRefusals(reads: readonly Pick<CardRead, 'errors' | 'unread' | 'unnamed'>[]): LineRefusal[] {
  const last = reads[reads.length - 1];
  if (!last) return [];
  const of = (r: Pick<CardRead, 'unread'>, e: string): LineRefusal => refusal.unread(e, r.unread.find((u) => u.error === e)?.thread ?? threadIn(e));
  const lost = reads.slice(0, -1).flatMap((r) => r.errors.filter((e) => (e.endsWith(WORDS_ON_NO_CARD) || e.endsWith(LATER_WORDS_ON_NO_CARD)) && !last.errors.includes(e)).map((e) => of(r, e)));
  return [...last.errors.map((e) => of(last, e)), ...[...new Set(last.unnamed)].map(refusal.unnamed), ...lost.filter((x, i) => lost.findIndex((y) => y.key === x.key) === i)];
}

/** What a line for a closed thread carried is on no card now (three such results were lost in one day). */
export const lostResultText = (thread: string): string =>
  `The result it carried is on no card: a new ask about that subject is a new thread; when the same matter goes on, reopen it with thread_update {"id":"${thread}","reopen":true} and give its line again.`;

/**
 * The refusals for a turn's state lines whose new words wrote nothing (sessions/status-thread-line.ts
 * LINE_TOLD), with threads_line_words_current on; with it off only the ones told whatever it says
 * (LINE_TOLD_ALWAYS: a line refused for leaving its card with nothing to read, review r1 of
 * 2026-12-11), the rest only logged. Pure but for the switch.
 */
export function unwrittenRefusals(outcomes: readonly LineOutcome[]): LineRefusal[] {
  const told = lineWordsCurrentNow() ? LINE_TOLD : LINE_TOLD_ALWAYS;
  // A write whose words did not fit is told by its words (toldReason: kept_result, with the room).
  return outcomes.flatMap((o) => { const why = toldReason(o); return o.news && why !== 'written' && told.has(why) ? [refusal.unwritten(o.id, why, o.store, o.room)] : []; });
}

/** The words told for a refusal. */
export async function refusalText(r: LineRefusal): Promise<string> {
  const L = LINE_TOLD_TEXTS;
  const t = r.thread ?? '';
  switch (r.kind) {
    case 'unread': return (await import('./reply-card-stop.js')).CARD_STOP_LINES.unread(r.reason);
    case 'unnamed': return L.unnamed(r.reason);
    case 'gone': return r.lostResult ? `${L.gone(r.reason)} ${lostResultText(t)}` : L.gone(r.reason);
    case 'merge': return L.merge(t, r.reason);
    case 'under': return L.under(t, r.reason);
    case 'close': return L.close(t, r.reason);
    case 'needs': return L.needs(t, r.reason);
    case 'yielded': return r.question ? yieldedQuestionText(t, r.question) : r.unbounded ? yieldedUnboundedText(t) : yieldedText(t);
    case 'nothing': return nothingText(t, !!r.undone);
    case 'unwritten': return unwrittenText(t, r.why, r.store, r.room);
    case 'opening':
    case 'asksOn':
    case 'stands':
    case 'beside':
    case 'seen':
    case 'until':
    case 'thin':
    case 'asks':
    case 'cut':
    case 'newer':
    case 'said':
    case 'notapplied':
    case 'turnunread': return r.reason;
  }
}

/** Per session, what it was told about its card lines here, by refusal and turn end, and when. */
const said = new Map<string, Map<string, number>>();
const SAID_MS = 24 * 3_600_000;
const SAID_SIDS_MAX = 500;
const SAID_KEYS_MAX = 200;

/** These things were told to `sid` (keys of `saidKey`). */
function noteSaid(sid: string, keys: Iterable<string>, now = Date.now()): void {
  const cur = said.get(sid) ?? new Map<string, number>();
  for (const k of keys) { cur.delete(k); cur.set(k, now); }
  while (cur.size > SAID_KEYS_MAX) cur.delete(cur.keys().next().value!);
  said.delete(sid);
  if (cur.size) said.set(sid, cur);
  if (said.size > SAID_SIDS_MAX) said.delete(said.keys().next().value!);
}

function saidBefore(sid: string, key: string, now: number): boolean {
  const at = said.get(sid)?.get(key);
  return at !== undefined && now - at <= SAID_MS;
}

/**
 * One refusal at one turn end. A state line's unwritten words are told once while the reason stands
 * (threads_line_words_current: the same line comes every turn, and its card is unchanged): by its
 * thread and reason alone, until a line writes that thread (forgetStanding).
 */
const saidKey = (r: LineRefusal, turnEnd: string) => (r.kind === 'unwritten' || r.standing ? r.key : `${r.key}@${turnEnd}`);

/** The threads a turn's lines wrote: what was told of their unwritten words, or of their close (`standing`), stands no more. */
function forgetStanding(sid: string, threads: readonly string[]): void {
  const cur = said.get(sid);
  if (!cur) return;
  for (const k of [...cur.keys()]) if ((k.startsWith(UNWRITTEN) && threads.some((id) => k.startsWith(`${UNWRITTEN}${id}:`))) || threads.some((id) => k === `gone:${id}`)) cur.delete(k);
}

/** The riding item of one thread and reason (and part, for a kind whose refusals of one line ride apart). */
const rideKey = (r: LineRefusal) => `card-line:${r.thread ?? r.key}:${r.kind}${r.rideApart ? `:${r.rideApart}` : ''}`;

/**
 * Tell `sessionId` every refusal of its turn's end, once (see the header): logs each with how it was
 * told. `turnEnd`: when that turn ended (the same end announced again tells nothing new). `written`:
 * the threads the turn's lines wrote, whose earlier refusals still riding are dropped first. Answers the refusals
 * with `told` set where they were told now. `via`: the lines were the status answer's, not a reply's
 * card lines (sessions/status-threads.ts), which their riding words then name. Never throws.
 */
export async function tellRefusals(input: { taskId: string; sessionId: string; refusals: readonly LineRefusal[]; turnEnd: string; written?: readonly string[]; now?: number; via?: 'status answer' }): Promise<Array<LineRefusal & { told?: boolean }>> {
  const { taskId, sessionId, turnEnd } = input;
  const now = input.now ?? Date.now();
  const out: Array<LineRefusal & { told?: boolean }> = [];
  const seen = new Set<string>();
  for (const r of input.refusals) {
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    out.push({ ...r });
  }
  try {
    const { rideLine } = await import('../sessions/status-riding.js');
    const { forgetRefusedRows, noteRefusedRow } = await import('../sessions/status-thread-asked.js');
    // A thread this turn wrote a line for: what an earlier turn's refusal of it still says is no news.
    // The status answer's writes end only what was told of its own unwritten words: a reply's refusal still riding is the reply's to end.
    if (input.written?.length) { if (!input.via) forgetRefusedRows(taskId, sessionId, input.written); forgetStanding(sessionId, input.written); }
    if (!out.length) return out;
    const decisions: DecisionItem[] = [];
    for (const r of out) {
      if (saidBefore(sessionId, saidKey(r, turnEnd), now)) continue;
      const text = await refusalText(r);
      const ride = rideKey(r);
      if (!rideLine(sessionId, ride, rideText(text, input.via), now)) continue;
      r.told = true;
      // A thread the question lists says it on its row instead (a closed or moved one is never listed; the row says "not written", so never a notice).
      const row = r.thread && !r.notice && r.kind !== 'gone' && r.kind !== 'unnamed' ? r.thread : undefined;
      if (r.decision && r.thread) decisions.push({ thread: r.thread, text, ride, ...(row ? { row } : {}) });
      else if (row) noteRefusedRow(taskId, row, sessionId, { ride, text }, now);
    }
    noteSaid(sessionId, out.filter((r) => r.told).map((r) => saidKey(r, turnEnd)), now);
    if (decisions.length) for (const d of await tellNow(taskId, sessionId, decisions, now)) if (d.row) noteRefusedRow(taskId, d.row, sessionId, d, now);
  } catch (err) {
    log.task.warn('reply card lines: refused lines not told', { taskId, sessionId, error: errorText(err) });
  }
  log.task.info('reply card lines: refused', { taskId, sessionId, ...(input.via ? { via: input.via } : {}), refused: out.map((r) => ({ thread: r.thread, kind: r.kind, reason: r.reason, ...(r.notice ? { notice: true } : {}), told: r.told ? 'now' : 'before' })) });
  return out;
}

/** A decision that was not written: its thread, the words told for it, its riding item, and the thread's row that may say it instead. */
interface DecisionItem { thread: string; text: string; ride: string; row?: string }

/** The riding line of a refusal. */
const rideText = (text: string, via?: 'status answer'): string => `- On the ${via === 'status answer' ? 'thread lines of your last status answer' : 'card lines of your last reply'}: ${text}`;

/**
 * Per session and thread, the notes sent in a row for its refused decisions. A note starts a turn, whose own
 * line may be refused again: NOTES_IN_A_ROW, each within NOTE_ROW_MS of the one before, then it is told as
 * any refusal, so a session that repeats a bad line never runs on by itself.
 */
const notesSent = new Map<string, { n: number; at: number }>();
export const NOTES_IN_A_ROW = 3;
export const NOTE_ROW_MS = 10 * 60_000;
const NOTES_KEPT = 500;

/** The note for decisions that were not written: Walnut's notification, each refusal's own words once. Pure. */
export function decisionNote(texts: readonly string[]): string {
  const one = texts.length === 1;
  return buildWalnutMessage({
    kind: 'notification',
    attrs: { from: 'Walnut: threads', outcome: 'card-line-late', note: `${one ? 'a decision line' : 'decision lines'} of your last reply not written` },
    body: [
      `${one ? 'A decision line' : `${texts.length} decision lines`} of your last reply ${one ? 'was' : 'were'} not written, so he does not see ${one ? 'the decision' : 'these decisions'} and cannot answer until a line for ${one ? 'it' : 'each'} is written:`,
      ...texts.map((t) => `- ${t}`),
    ].join('\n'),
  });
}

/**
 * Send the session one note now for these decisions (see the header), in place of their riding items, so
 * each is said once. Answers the ones no note was sent for: they ride. Never throws.
 */
async function tellNow(taskId: string, sessionId: string, items: readonly DecisionItem[], now: number): Promise<DecisionItem[]> {
  const key = (i: DecisionItem) => `${sessionId}:${i.thread}`;
  const row = (i: DecisionItem) => { const at = notesSent.get(key(i)); return at && now - at.at <= NOTE_ROW_MS ? at.n : 0; };
  const due = items.filter((i) => row(i) < NOTES_IN_A_ROW);
  if (!due.length) return [...items];
  const { rideLine, unrideLine } = await import('../sessions/status-riding.js');
  let told: DecisionItem[] = [];
  try {
    const [{ getTask }, { getSessionsForTask }, { pickDeliverySession }, { personStopped, sendThreadNote }] = await Promise.all([
      import('../task-manager.js'), import('../session-tracker.js'), import('../routines/session-target.js'), import('./thread-recheck.js'),
    ]);
    if ((await getTask(taskId).catch(() => null))?.phase === 'COMPLETE') return [...items];
    const target = pickDeliverySession(await getSessionsForTask(taskId));
    if (!target || target.claudeSessionId !== sessionId || personStopped(target)) return [...items];
    // The note says them, so their riding items come off; one that rides no more, a message told meanwhile.
    told = due.filter((i) => unrideLine(sessionId, i.ride));
    if (told.length) {
      // `afterTurn`: a turn that runs is never interrupted; an idle session starts one now.
      await sendThreadNote(sessionId, decisionNote(told.map((i) => i.text)), taskId, { afterTurn: true });
      for (const i of told) { const n = row(i) + 1; notesSent.delete(key(i)); notesSent.set(key(i), { n, at: now }); }
      while (notesSent.size > NOTES_KEPT) notesSent.delete(notesSent.keys().next().value!);
      log.task.info('reply card lines: a decision line was not written, its session is told now', { taskId, sessionId, threads: told.map((i) => i.thread) });
    }
    return items.filter((i) => !due.includes(i));
  } catch (err) {
    for (const i of told) rideLine(sessionId, i.ride, rideText(i.text), now);
    log.task.warn('reply card lines: the note of a refused decision line was not sent, it rides', { taskId, sessionId, error: errorText(err) });
    return [...items];
  }
}

/** Tests only. */
export function resetToldRefusals(): void {
  said.clear();
  notesSent.clear();
}

/**
 * A turn end's queued write (reply-card.ts turnEndedWith), told when it throws outside applyReplyCards,
 * which tells its own: the queue keeps going whatever a write does (status-thread-carded.ts heldAtMost),
 * so a throw there was a turn's lines dropped with a log row alone (2026-12-19, Walnut VP on the user's
 * 12-08 question, "will it show error to ai if failed?"). `cards`: the task asks card lines. Never throws.
 */
export async function linesLostTold(at: { taskId: string; sessionId: string; endedAt: string; cards: boolean }, write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (err) {
    log.task.warn('reply card lines: the turn end write threw', { taskId: at.taskId, sessionId: at.sessionId, error: err instanceof Error ? err.message : String(err) });
    if (at.cards) await tellRefusals({ taskId: at.taskId, sessionId: at.sessionId, refusals: [refusal.notApplied(at.endedAt)], turnEnd: at.endedAt }).catch(() => []);
  }
}
