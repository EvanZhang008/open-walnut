/**
 * What of a turn's card lines was not written is told to the session that wrote them, once: if a
 * refusal is only logged, the session believes the lines were written, which leads to duplicate cards
 * and results that never reach a card. Only that: a line written as given is told nothing about its
 * words, since the wording is the agent's own and is not checked here.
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
 * session, in place of both: he does not see that decision, and the session, which believes it asked him, may wait idle
 * on his answer, so the question would stay lost until the user writes again. Only to the task's delivery session, never to a
 * finished task or a session he stopped himself, and NOTES_IN_A_ROW per thread while the decision keeps failing with no word of his in between;
 * otherwise, or when the send fails, it is told as above. So is a decision that went up over words of his with
 * no answer yet (unnamed-answer.ts `asked`, `up`): the session waits on him while he waits on it (2026-12-28), NOTES_PER_MESSAGE
 * for each message of his that waits, whatever the time between them: a session that never answers is not run on and on.
 *
 * Said once per turn end: one refusal is told once for the turn end that refused it. The very same
 * refusal at a later turn's end is told again, in one short line where its kind has one (reply-card-again.ts).
 * A line the Stop check sent back as unread and that is still unread at the turn's end is told here too,
 * never left unsaid: short once the session read the check's words, else whole (reply-card-stop.ts
 * CARD_STOP_LINES: its hook may have timed out at the CLI, review 2026-11-30). A state line whose
 * new words wrote nothing (`unwritten`, threads_line_words_current) is told once while its reason
 * stands: the node gives that line every turn, so it is told again only after a line wrote the
 * thread (unwrittenText). A line for a thread he closed himself (`standing`) is told once per thread
 * and session (SAID_MS): the thread never opens for a session, so a second tell says nothing new
 * (2026-12-11, thread-closed-by.ts). Kept in memory.
 */
import { decisionNote } from './card-line-note.js';
import { log } from '../../logging/index.js';
import { WORDS_ON_NO_CARD, type CardRead, type CardTag } from '../../lib/card-tag.js';
import { LATER_WORDS_ON_NO_CARD } from '../../lib/card-merge-line.js'; import { endsTwice } from '../../lib/card-turn-blocks.js';
import { partRefusal } from './reply-card-part.js';
import { LINE_PARTS } from '../../lib/card-line-words.js';
import type { PartFault } from '../../lib/card-tag-types.js';
import { closeKey, needsKey } from './reply-card-decision.js';
import { cutToWidth, oneLineOf } from '../../lib/thread-latest.js';
import { clause } from '../../utils/format.js';
import { THREAD_REPLY_MAX } from './threads-model.js';
import { underNow } from './thread-under.js';
import type { SaidRefusal } from './thread-requests-said.js';
import { readWhole, refusalMark, resetStopSent, rideKey, shortOf, stopSentRead, type ConversationRecord } from './reply-card-again.js';
import type { GoesOnRefusal } from './thread-goes-on.js';
import { LINE_TOLD, LINE_TOLD_ALWAYS, lineWordsCurrentNow, type LineOutcome, type LineUnwrittenReason } from '../sessions/status-thread-line.js';

export type RefusalKind = 'asksOn' | 'leftUnread' | 'part' | 'stands' | 'seen' | 'until' | 'unread' | 'opening' | 'unnamed' | 'gone' | 'merge' | 'under' | 'close' | 'needs' | 'yielded' | 'unwritten' | 'cut' | 'newer' | 'turnunread' | 'said' | 'notapplied';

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
  /** A state line with new words that wrote nothing (sessions/status-thread-line.ts LINE_TOLD): why, and (store_refused) the store's words. */
  why?: LineUnwrittenReason;
  store?: { code: string; text: string };
  /** yielded with no earlier turn end known (reply-card-op.ts): the op may be older than this turn. */
  unbounded?: true;
  /** yielded, but the op gave the card no question, so it asks this line's now (reply-card-decision.ts giveLineQuestion). */
  question?: string;
  /** yielded, and its own ask= is on no card (reply-card-asks.ts asksUnheard): told with how to ask another. */
  unheard?: true;
  /** One of several refusals of one kind on one thread that each ride on their own (said: continues and replaces). */
  rideApart?: string;
  /** The line was taken as given: this only tells what came of it. It is answered in `notes`, never as refused, and never marks the thread's row "not written". */
  notice?: true;
  /** Its line put a decision to him, which he does not see now, or which he reads beside a message it should hold (`leftUnread`), or over his own unanswered words (`over`): told at once, as a note of its own. */
  decision?: true;
  /** Of such a one that went up: the messages of his that wait under it. */
  over?: readonly string[];
  /** Lines that end a matter with no words on a card he waits on, though the turn said some: told at once, as a note of its own. */
  bare?: true;
  /** Its reason stands whatever the turn (a thread he closed himself): told once by its key, not once per turn end (saidKey). */
  standing?: true;
  /** A line that could not be read, which asked him to decide. */
  asks?: true;
  /** yielded: the question its line named, so another one is another refusal (reply-card-again.ts refusalMark). */
  ask?: string;
  /** Its reason also says where words of the line went, or what else did not happen: told whole every time (reply-card-again.ts shortOf). */
  more?: true;
  /** A notice that asks a step of the session (a call that adds what he misses): told after the status close, as every line not written is. */
  acts?: true;
}

/** It asks a step of the session: a line not written is written again, and a notice says so itself (`acts`). Never under the status close that says nothing asks it to act (status-riding.ts). */
const asksStep = (r: Pick<LineRefusal, 'notice' | 'acts'>): boolean => !r.notice || !!r.acts;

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
  filed_after: 'your last answer there came after his message',
  decides: 'the last thing you said there before his message is a question that waits on him, and only his answer settles that; nothing else there was left for him to read',
  his_to_read: 'your last answer there is one he must read himself',
  he_marked: 'he marked your last answer there unread himself',
  other_request: 'your last answer there is of another Request than his message',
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
  /** `more`: `err` says more than why nothing was merged (LineRefusal.more). */
  merge: (c: CardTag, err: unknown, words?: 'nowhere' | { on: string }, more = false): LineRefusal => ({ kind: 'merge', ...(words || more ? { more: true as const } : {}), thread: c.thread, key: `merge:${c.thread}:${c.merge}`, reason: `${errorText(err)}${words === 'nowhere' ? `; the words above its merge line were filed on no card: give them on a line of ${c.thread} or ${c.merge}` : words ? `; the words above its merge line were filed as ${words.on}'s answer, not ${c.thread}'s` : ''}` }),
  /** `standing`: the thread it names is closed by him (thread-under.ts underHisClose): told once, not every turn the line comes again. */
  under: (c: CardTag, err: unknown, standing = false): LineRefusal => ({ kind: 'under', thread: c.thread, key: `under:${c.thread}:${c.under}`, reason: errorText(err), ...(standing ? { standing: true as const } : {}) }),
  /** A snoozed line whose until the store refused: its state is written, and it waits until `runs`. */
  until: (c: CardTag, err: unknown, runs?: string): LineRefusal => ({ kind: 'until', thread: c.thread, key: `until:${c.thread}:${c.until ?? ''}`, reason: `${c.thread}: the time you gave (until="${c.until ?? ''}") is not set: ${errorText(err)} ${runs ? `You are woken at ${runs} instead` : 'Nothing wakes you for it'}; give its snoozed line again with until="4h" or a time still to come to change that.` }),
  /** The question of a status answer, put on the reply its turn wrote (ask-on-reply.ts): where it stands now. */
  asksOn: (thread: string, askId: string, ask: string): LineRefusal => ({ kind: 'asksOn', thread, key: `asksOn:${askId}`, reason: `${thread}: your question "${oneLine(ask)}" (${askId}) stands on your reply there now, with its choices, until he answers. To take it back: thread_update {"id":"${thread}","state":"wip"}.`, standing: true, notice: true }),
  /** What a line of `thread` got wrong and was read without, said once (reply-card-part.ts). */
  part: (thread: string, parts: readonly PartFault[]): LineRefusal => partRefusal(thread, parts),
  /** A decision line that left out covers=, with messages of its Request he has not read (ask-beside-reply.ts): once for that decision. `others`: one put beside others that wait there (asked-answer.ts othersAskNote). */
  leftUnread: (thread: string, askKey: string, note: string): LineRefusal => ({ kind: 'leftUnread', thread, key: `leftUnread:${thread}:${askKey}`, reason: note, notice: true, decision: true, standing: true }),
  others: (thread: string, askId: string, note: string): LineRefusal => ({ kind: 'said', thread, key: `others:${askId}`, reason: note, rideApart: 'others', standing: true, notice: true }),
  /** A state line under the decision the turn's own thread_update asked (`now`; reply-card-op.ts opAskedThisTurn), or one with no words under any that waits: it stays up. */
  stands: (thread: string, now: boolean): LineRefusal => ({ kind: 'stands', thread, key: `stands:${thread}`, reason: `${thread}: your decision there still waits for him${now ? ', as your thread_update of this turn asked it' : ''}; your line changed its latest line and left the decision up. To take it back: thread_update {"id":"${thread}","state":"wip"}.`, standing: true, notice: true }),
  /** A line's seen="yes" that marks nothing (thread-goes-on.ts): said once per thread, the rest of the line is written. */
  seen: (thread: string, why: GoesOnRefusal): LineRefusal => ({ kind: 'seen', thread, key: `seen:${thread}`, reason: `${thread}: seen="yes" marked nothing: ${GOES_ON_WHY[why]}.${why === 'decides' ? '' : ' That answer stays unread until he acts on it.'}`, standing: true, notice: true }),
  /** A snoozed line with a time on a thread he put aside himself (hisSnoozeNote): his time stands. */
  hisSnooze: (c: CardTag, words: string, until?: string): LineRefusal => ({ kind: 'until', thread: c.thread, key: `until:his:${c.thread}${until ? `:${until}` : ''}`, reason: `${c.thread}: ${words}`, standing: true }),
  /** A snoozed line with no time: said once per session (`standing`), its thread is only the first it happened on. */
  /** A snoozed line whose time is shorter than a session's snooze may be: the store made it longer (snoozeRaisedNote). */
  shortUntil: (c: CardTag, words: string): LineRefusal => ({ kind: 'until', thread: c.thread, key: 'until:short', reason: `${c.thread}: ${words}`, standing: true, notice: true }),
  noUntil: (c: CardTag, hours: string): LineRefusal => ({ kind: 'until', thread: c.thread, key: 'until:none', reason: `${c.thread} is snoozed with no time given: you are woken in ${hours} to look at it again (a parked task: when its own wait ends), so nothing waits forgotten. Say until="2d" on the line to choose.`, standing: true, notice: true }),
  /** `standing`: as gone's (a thread he closed himself): told once, not every turn the line comes again. */
  close: (c: CardTag, err: unknown, standing = false): LineRefusal => ({ kind: 'close', thread: c.thread, key: `close:${closeKey(c)}`, reason: errorText(err), ...(standing ? { standing: true as const } : {}) }),
  /** `standing`: as gone's (a thread he closed himself): told once, not every turn the line comes again. */
  needs: (c: CardTag, err: unknown, standing = false): LineRefusal => ({
    kind: 'needs', thread: c.thread, key: `needs:${needsKey(c)}`, reason: errorText(err), ...(standing ? { standing: true as const } : {}), decision: true, }),
  /** The turn's own thread_update wrote the thread, and the line says another state or summary (reply-card.ts cardLines). */
  yielded: (c: Pick<CardTag, 'thread'> & Partial<Pick<CardTag, 'ask' | 'decisionId'>>, unbounded = false, question?: string, unheard = false): LineRefusal => ({ kind: 'yielded', thread: c.thread, key: `yielded:${c.thread}`, reason: `${c.thread}: the thread_update ${unbounded ? 'it holds' : 'of this turn'} stands, ${question ? 'only the question of its line was' : 'its line was not'} written`, ...(unbounded ? { unbounded: true as const } : {}), ...(question ? { question } : {}), ...(unheard ? { unheard: true as const } : {}), ...(c.ask || c.decisionId ? { ask: `${c.decisionId ?? ''} ${c.ask ?? ''}` } : {}) }),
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
  /** A state line whose new words wrote nothing (threads_line_words_current; reply-card.ts writeCards). Told once while it stands. */
  unwritten: (thread: string, why: LineUnwrittenReason, store?: { code: string; text: string }): LineRefusal => ({ kind: 'unwritten', thread, key: `${UNWRITTEN}${thread}:${why}`, reason: `${thread}: its line's words were not written (${why}${store ? `: ${store.code}` : ''})`, why, ...(store ? { store } : {}) }),
  /** A place a line named for its reply (continues, replaces) the server refused (thread-requests-said.ts): the line was written, its reply filed by the rule. Or its same (request-words-write.ts): nothing grouped. */
  said: (r: SaidRefusal): LineRefusal => ({ kind: 'said', thread: r.thread, key: `said:${r.thread}:${r.what}:${r.code}`, reason: r.text, rideApart: r.what, ...(r.what === 'answers' || r.what === 'words' || r.code === 'meant' ? { notice: true as const } : {}), ...(r.what === 'answers' && r.code === 'nothing' ? { acts: true as const } : {}), ...(r.code === 'asked' ? { decision: true as const, over: r.his ?? [] } : {}) }),
  /** A decision line with no ask=: its latest line heads the card, for no question is read out of its words (lib/card-question.ts); `sameNoAsk`: with decision="same" the question it names stays (needsPatch). Said once per session. */
  noAsk: (c: CardTag): LineRefusal => ({ kind: 'said', thread: c.thread, key: 'no-ask', reason: `${c.thread}: your line gave no ask=, so he reads its latest line as the question. Give a decision line ask="<the question>".`, rideApart: 'ask', standing: true, notice: true, acts: true }),
  /** A decision written with no choices: a question with no buttons on his card. */
  noOptions: (thread: string, ask: string): LineRefusal => ({ kind: 'said', thread, key: `no-options:${thread}:${ask}`, reason: `${thread}: your line asked him with no options=, so his decision has no buttons. Add them: ${LINE_PARTS.options.call(thread)}.`, rideApart: 'options', standing: true, notice: true, acts: true }),
  sameNoAsk: (c: CardTag): LineRefusal => ({ kind: 'said', thread: c.thread, key: 'same-no-ask', reason: `${c.thread}: your line said decision="same" with no ask=, so the question stays as it was, with the new choices. Give ask="<the question>" if it changed.`, rideApart: 'ask', standing: true, notice: true }),
  /** A decision the turn put up before a later line of its card, which took its place (turn-questions.ts). `since`: the numbers of what he wrote after it. */
  askGone: (c: CardTag, since?: readonly number[]): LineRefusal => {
    const what = `${c.thread}: your question "${clause(c.ask!)}" is not on the card, `;
    const reason = since ? `${what}a later line took its place. He wrote${since.length ? ` ${since.map((n) => `#${n}`).join(' and ')}` : ''} after you asked: if that is his answer, go by it; if not, ask again as your last line there, with needs="you" and ask=.`
      : `${what}for a later line of this turn there took its place. If he still has to decide it, ask it again as your last line there, with needs="you" and ask=.`;
    return { kind: 'said', thread: c.thread, key: `ask-gone:${c.ask}`, reason, rideApart: 'ask', notice: true, decision: true };
  },
  /** Words of the turn no line has, beside lines that have none (reply-card-earlier.ts `bare`): once, by id. `his`: his messages that wait on those cards. `text`: words that the lines of all of them stood right below (lib/card-shared-words.ts). */
  noWords: (threads: readonly string[], his: readonly string[], text?: string): LineRefusal => {
    const many = threads.length > 1, none = `${threads.join(' and ')}: ${many ? 'these lines have' : 'this line has'} no words, so`;
    const apart = `"${cutToWidth(oneLineOf(text ?? ''), 32)}" stands right above the lines of ${threads.join(' and ')}, so it is on ${threads.length === 2 ? 'neither' : 'no'} card. Write each card's own words right above its line; if he only told you something, react="\u{1f44d}" on that line is enough.`;
    const reason = text ? apart : his.length ? `${none} he still waits there: what you wrote is in the chat only, or older than his last message. Write his answer right above that card's line; where he only told you something, react="\u{1f44d}" on that line is enough.` : `${none} what you wrote is in the chat only, not on the card. If it is his answer, write it right above that card's line.`;
    return { kind: 'said', thread: threads[0]!, key: `no-words:${threads.join(',')}${text ? `:${oneLineOf(text)}` : ''}`, reason, rideApart: 'words', notice: true, more: true, ...(his.length ? { decision: true as const, bare: true as const, over: his } : {}) };
  },
  /** The line's words="..." ended no decision (answer-said.ts, whose one line says why and what to do): the line itself is written. */
  words: (c: CardTag, why: string): LineRefusal => ({ kind: 'said', thread: c.thread, key: `words:${c.thread}:${c.words}`, reason: `words="..." on ${c.thread} ended no decision: ${clause(why)}.`, notice: true, acts: true }),
  /** state="done" with words that answer the thread's decision: they are kept as his answer, and no card closes by surprise (answer-said.ts). */
  keptOpen: (c: CardTag): LineRefusal => ({ kind: 'said', thread: c.thread, key: `kept-open:${c.thread}:${c.words}`, reason: `words="..." on ${c.thread} is kept as his answer; ${c.thread} stays open, its reply is his to read. To close it because he asked: thread_update {"id":"${c.thread}","close":"acked","user_words":"<his words>"}.`, notice: true }),
  /** Written, but a line's summary was over what a card holds and lost its end (threads-model.ts THREAD_REPLY_MAX). `name`: its thread, or a new thread's title. */
  /** `inReply`: the words were a card line's, whose card is the reply; a part's words or a summary's say where they go then. */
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
export function unwrittenText(thread: string, why: LineUnwrittenReason | undefined, store?: { code: string; text: string }): string {
  const head = `${thread}: the words of this card line were not written`;
  switch (why) {
    case 'kept_result': return `${head}: its card holds a result he has not read. Write what changed with thread_update {"id":"${thread}","reply":"<your new words>"}.`;
    case 'acked': return `${head}: he acknowledged its result. A line with state="done" needs="nothing" closes it; real news for him goes on with thread_update {"id":"${thread}","state":"done","reply":"..."}.`;
    case 'nothing_to_read': return store ? `${thread}: ${store.text}` : `${head}: it gave no words of its own, and its card holds nothing for him to read (no summary, no answer under a message of his), so it keeps its state. Give the line again with what he should read, readable on its own.`;
    case 'answer_in_reply': return `${thread}: this status line did not mark it answered: his newest message there still waits, and no part of your reply answered it. The answer goes in your chat reply, above this thread's card line.`;
    // A reopen or a needs a line never makes: giving the line again would be dropped the same way.
    case 'store_refused': return store?.code === 'hands_to_user'
      ? `${head}: a card line neither opens a closed thread again nor hands one to him, so its card stands as it was. A closed thread opens again by his own words on it, or by thread_update {"id":"${thread}","reopen":true} where Walnut allows it; a decision for him is a needs line.`
      : `${head}: Walnut refused the write${store ? ` (${oneLine(store.text).replace(/[.\s]+$/, '')})` : ''}. Its card says what it said before; give its line again with that fixed, or say it with thread_update {"id":"${thread}",...}.`;
    default: return `${head}${why ? ` (${why})` : ''}.`;
  }
}

const period = (s: string) => (/[.!?]$/.test(s) ? s : `${s}.`);

/**
 * What a line the store refused is told. `needs` passes the store's own refusal on (threads-store.ts
 * patchThread), and says which attributes its fields are.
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
  /** A line's under="..." the store refused (thread-layers.ts branchFor). */
  under: (thread: string, why: string) => `${thread} was not put under another thread: ${period(why)} Give it a line with its own state, or under="th-..." naming an open thread.`,
} as const;

/** A line that yielded to the turn's own thread_update: what stands, and where a newer word goes. */
export const yieldedText = (thread: string): string =>
  `${thread}: your thread_update of this turn stands, so this card line (its state and summary) was not written. A newer word for it goes in with thread_update {"id":"${thread}","reply":"...","state":"..."}.`;

/** The same, when no earlier turn end was known (reply-card-op.ts): the op may be from any turn. */
export const yieldedUnboundedText = (thread: string): string =>
  `${thread}: the summary your thread_update wrote on it stands, so this card line (its state and summary) was not written. To change it, write it with thread_update {"id":"${thread}","reply":"...","state":"..."}.`;

/** After either, when the line's own ask= is on no card: he sees the question that waits, which it may only have asked in other words. */
export const UNHEARD_ASK = ' It already waits there as your thread_update asked it. Give its line again: decision="same" for that one, decision="new" and its options for another.';

/** The same, when the op gave the card no question and the line's was written: his answer is to that question. */
export const yieldedQuestionText = (thread: string, question: string): string =>
  `${thread}: your thread_update stands but gave no question, so only this card line's question was written, and his answer there is to it: "${oneLine(question)}"`;

/** The thread a reader's error names, if any. */
export const threadIn = (error: string): string | undefined => /\bth-[0-9a-f]{6,32}\b/.exec(error)?.[0];

/**
 * What a turn's reads tell (reply-card.ts applyReplyCards): the last message's lines that could not be read and its
 * placeholders where a thread id belongs, as the Stop check reads them; and an earlier message's line whose words went
 * on no card (WORDS_ON_NO_CARD; a later plain line's, LATER_WORDS_ON_NO_CARD; a card's second decision, endsTwice), which no check
 * reads there (review answer-once r2, M1), each once. Pure.
 */
export function readRefusals(reads: readonly Pick<CardRead, 'errors' | 'unread' | 'unnamed'>[]): LineRefusal[] {
  const last = reads[reads.length - 1];
  if (!last) return [];
  const lostWords = (e: string): boolean => e.endsWith(WORDS_ON_NO_CARD) || e.endsWith(LATER_WORDS_ON_NO_CARD) || endsTwice(e);
  const of = (r: Pick<CardRead, 'unread'>, e: string): LineRefusal => { const u = r.unread.find((x) => x.error === e); return { ...refusal.unread(e, u?.thread ?? threadIn(e)), ...(u?.needs ? { asks: true as const } : {}), ...(lostWords(e) ? { more: true as const } : {}) }; };
  const lost = reads.slice(0, -1).flatMap((r) => r.errors.filter((e) => lostWords(e) && !last.errors.includes(e)).map((e) => of(r, e)));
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
  return outcomes.flatMap((o) => { const why = o.why; return o.news && why !== 'written' && told.has(why) ? [refusal.unwritten(o.id, why, o.store)] : []; });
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
    case 'yielded': return r.question ? yieldedQuestionText(t, r.question) : `${r.unbounded ? yieldedUnboundedText(t) : yieldedText(t)}${r.unheard ? UNHEARD_ASK : ''}`;
    case 'unwritten': return unwrittenText(t, r.why, r.store);
    case 'opening':
    case 'asksOn':
    case 'leftUnread':
    case 'part':
    case 'stands':
    case 'seen':
    case 'until':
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

/**
 * Tell `sessionId` every refusal of its turn's end, once (see the header): logs each with how it was
 * told. `turnEnd`: when that turn ended (the same end announced again tells nothing new). `written`:
 * the threads the turn's lines wrote, whose earlier refusals still riding are dropped first. Answers the refusals
 * with `told` set where they were told now. `via`: the lines were the status answer's, not a reply's
 * card lines (sessions/status-threads.ts), which their riding words then name. `replies`: the turn's
 * messages, oldest first, which tell whether the session read its Stop check's words. Never throws.
 */
export async function tellRefusals(input: { taskId: string; sessionId: string; refusals: readonly LineRefusal[]; turnEnd: string; written?: readonly string[]; now?: number; via?: 'status answer'; replies?: readonly string[] }): Promise<Array<LineRefusal & { told?: boolean }>> {
  const { taskId, sessionId, turnEnd } = input;
  const now = input.now ?? Date.now();
  const out: Array<LineRefusal & { told?: boolean }> = [];
  // The ones told in their short line, for the log.
  const short = new Set<LineRefusal>();
  const seen = new Set<string>();
  for (const r of input.refusals) {
    if (seen.has(r.key)) continue;
    seen.add(r.key);
    out.push({ ...r });
  }
  try {
    const { forgetLinesTold, noteLineTold, rideLine } = await import('../sessions/status-riding.js');
    const { forgetRefusedRows, noteRefusedRow } = await import('../sessions/status-thread-asked.js');
    // Taken whatever comes next: the Stop check's words are of this turn only.
    const stopRead = stopSentRead(sessionId, input.replies);
    // A thread this turn wrote a line for: what an earlier turn's refusal of it still says is no news.
    // The status answer's writes end only what was told of its own unwritten words: a reply's refusal still riding is the reply's to end.
    if (input.written?.length) { if (!input.via) forgetRefusedRows(taskId, sessionId, input.written); forgetStanding(sessionId, input.written); }
    if (!out.length) return out;
    // The conversation the refusals are told in (its last compaction): read once, for their marks.
    let conversation: Promise<ConversationRecord> | undefined;
    const record = () => (conversation ??= import('../session-tracker.js').then((m) => m.getSessionByClaudeId(sessionId)).catch(() => null));
    const decisions: DecisionItem[] = [];
    for (const r of out) {
      if (saidBefore(sessionId, saidKey(r, turnEnd), now)) continue;
      const ride = rideKey(r), brief = shortOf(r), id = brief ? refusalMark(sessionId, r, await record()) : undefined;
      // The Stop check's words were this refusal's own, whole.
      if (id && stopRead.has(r.key)) noteLineTold(sessionId, ride, id, now);
      const again = !!id && readWhole(sessionId, ride, id, now);
      // `mark`: what this text makes known once it is delivered; another refusal told in between ends what was known.
      const text = again ? brief! : await refusalText(r), mark = again ? undefined : id;
      if (!again) forgetLinesTold(sessionId, ride);
      if (!rideLine(sessionId, ride, rideText(text, input.via), now, undefined, mark, undefined, asksStep(r))) continue;
      r.told = true;
      if (again) short.add(r);
      // A thread the question lists says it on its row instead (a closed or moved one is never listed; the row says "not written", so never a notice).
      const row = r.thread && !r.notice && r.kind !== 'gone' && r.kind !== 'unnamed' ? r.thread : undefined;
      if (r.decision && r.thread) decisions.push({ thread: r.thread, text, ride, ...(asksStep(r) ? { asks: true as const } : {}), ...(r.over ? { up: r.over } : {}), ...(r.bare ? { bare: true as const } : {}), ...(row ? { row } : {}), ...(r.kind === 'leftUnread' ? { leftUnread: true as const } : {}), ...(mark ? { mark } : {}) });
      else if (row) noteRefusedRow(taskId, row, sessionId, { ride, text, ...(mark ? { mark } : {}) }, now);
    }
    noteSaid(sessionId, out.filter((r) => r.told).map((r) => saidKey(r, turnEnd)), now);
    if (decisions.length) for (const d of await tellNow(taskId, sessionId, decisions, now)) if (d.row) noteRefusedRow(taskId, d.row, sessionId, d, now);
  } catch (err) {
    log.task.warn('reply card lines: refused lines not told', { taskId, sessionId, error: errorText(err) });
  }
  log.task.info('reply card lines: refused', { taskId, sessionId, ...(input.via ? { via: input.via } : {}), refused: out.map((r) => ({ thread: r.thread, kind: r.kind, reason: r.reason, ...(r.notice ? { notice: true } : {}), told: r.told ? 'now' : 'before', ...(short.has(r) ? { form: 'short' } : {}) })) });
  return out;
}

/** What status lines lost to the store's cap, told to the session that wrote them (its next message, its next question's row). */
export async function tellLineCuts(input: { taskId: string; sessionId: string; cuts: ReadonlyArray<{ name: string; length: number }> }): Promise<void> {
  await tellRefusals({ taskId: input.taskId, sessionId: input.sessionId, refusals: input.cuts.map((c) => refusal.cut(c.name, c.length, THREAD_REPLY_MAX)), turnEnd: new Date().toISOString() });
}

/** A decision that was not written, or (`up`: those messages) was, over words of his with no answer: its thread, the words told for it, its riding item, and the thread's row that may say it instead. */
interface DecisionItem { thread: string; text: string; ride: string; row?: string; /** It asks a step (asksStep). */ asks?: true; /** It was written: he has a message to read beside it. */ leftUnread?: true; up?: readonly string[]; /** Its card has none of the words the turn said. */ bare?: true; /** The mark of its whole text (reply-card-again.ts), kept once told. */ mark?: string }

/** The riding line of a refusal. */
const rideText = (text: string, via?: 'status answer'): string => `- On the ${via === 'status answer' ? 'thread lines of your last status answer' : 'card lines of your last reply'}: ${text}`;

/**
 * Per session and thread (or message of his), the notes sent in a row for its refused decisions. A note starts a turn, whose own
 * line may be refused again: NOTES_IN_A_ROW, each within NOTE_ROW_MS of the one before, then it is told as
 * any refusal, so a session that repeats a bad line never runs on by itself. What he sends the session ends the row: the
 * turn after it is his, no note's (2026-12-31: notes of three of his messages used it up, and his fourth got none).
 */
const notesSent = new Map<string, { n: number; at: number }>();
export const NOTES_IN_A_ROW = 3;
export const NOTE_ROW_MS = 10 * 60_000;
/** The notes one message of his that waits starts, asked over again and again: then it is told as any refusal. */
export const NOTES_PER_MESSAGE = 2;
const NOTES_KEPT = 500;

/**
 * Send the session one note now for these decisions (see the header), in place of their riding items, so
 * each is said once. Answers the ones no note was sent for: they ride. Never throws.
 */
async function tellNow(taskId: string, sessionId: string, items: readonly DecisionItem[], now: number): Promise<DecisionItem[]> {
  const keys = (i: DecisionItem) => (i.up ?? [i.thread]).map((id) => `${sessionId}:${id}`);
  const { noteLineTold, rideLine, unrideLine } = await import('../sessions/status-riding.js');
  let told: DecisionItem[] = [];
  try {
    const [{ getTask }, { getSessionsForTask }, { pickDeliverySession }, { personStopped, sendThreadNote }] = await Promise.all([
      import('../task-manager.js'), import('../session-tracker.js'), import('../routines/session-target.js'), import('./thread-recheck.js'),
    ]);
    if ((await getTask(taskId).catch(() => null))?.phase === 'COMPLETE') return [...items];
    const target = pickDeliverySession(await getSessionsForTask(taskId));
    if (!target || target.claudeSessionId !== sessionId || personStopped(target)) return [...items];
    const hisLast = Date.parse(target.humanInputAt ?? '') || 0;
    const row = (i: DecisionItem, key: string) => { const at = notesSent.get(key); return at && (i.up || (now - at.at <= NOTE_ROW_MS && at.at >= hisLast)) ? at.n : 0; };
    const due = items.filter((i) => keys(i).some((k) => row(i, k) < (i.up ? NOTES_PER_MESSAGE : NOTES_IN_A_ROW)));
    // The note says them, so their riding items come off; one that rides no more, a message told meanwhile.
    told = due.filter((i) => unrideLine(sessionId, i.ride));
    if (told.length) {
      // `afterTurn`: a turn that runs is never interrupted; an idle session starts one now.
      await sendThreadNote(sessionId, decisionNote(told.filter((i) => !i.up && !i.leftUnread).map((i) => i.text), told.filter((i) => i.leftUnread).map((i) => i.text), told.filter((i) => i.up && !i.bare).map((i) => i.text), told.filter((i) => i.bare).map((i) => i.text)), taskId, { afterTurn: true });
      for (const i of told) noteLineTold(sessionId, i.ride, i.mark, now);
      for (const i of told) for (const k of keys(i)) { const n = row(i, k) + 1; notesSent.delete(k); notesSent.set(k, { n, at: now }); }
      while (notesSent.size > NOTES_KEPT) notesSent.delete(notesSent.keys().next().value!);
      log.task.info('reply card lines: the session is told of its decision line now', { taskId, sessionId, threads: told.map((i) => i.thread) });
    }
    return items.filter((i) => !due.includes(i));
  } catch (err) {
    for (const i of told) rideLine(sessionId, i.ride, rideText(i.text), now, undefined, i.mark, undefined, !!i.asks);
    log.task.warn('reply card lines: the note of a refused decision line was not sent, it rides', { taskId, sessionId, error: errorText(err) });
    return [...items];
  }
}

/** Tests only. */
export function resetToldRefusals(): void {
  said.clear();
  notesSent.clear();
  resetStopSent();
}

/**
 * A turn end's queued write (reply-card.ts turnEndedWith), told when it throws outside applyReplyCards,
 * which tells its own: the queue keeps going whatever a write does (status-thread-carded.ts heldAtMost),
 * so without this a throw there would drop a turn's lines with a log row alone, and the session would
 * not learn that the write failed. `cards`: the task asks card lines. Never throws.
 */
export async function linesLostTold(at: { taskId: string; sessionId: string; endedAt: string; cards: boolean }, write: () => Promise<void>): Promise<void> {
  try {
    await write();
  } catch (err) {
    log.task.warn('reply card lines: the turn end write threw', { taskId: at.taskId, sessionId: at.sessionId, error: err instanceof Error ? err.message : String(err) });
    if (at.cards) await tellRefusals({ taskId: at.taskId, sessionId: at.sessionId, refusals: [refusal.notApplied(at.endedAt)], turnEnd: at.endedAt }).catch(() => []);
  }
}
