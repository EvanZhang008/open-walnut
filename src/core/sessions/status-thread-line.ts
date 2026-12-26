/**
 * The line-to-write rule: what one status line writes on its thread, a reply's card line
 * (org/reply-card.ts) and a line of the status answer (status-threads.ts applyThreadLines) alike.
 * Moved here out of status-threads.ts (2026-12-01) with one change: every line comes back with an
 * outcome (LineOutcome), never a bare null.
 *
 * 2026-12-01, two days of real use: of 621 card lines, 145 named a thread and were neither written
 * nor refused, so the session heard nothing and the card kept its old summary. 91 were one rule: a
 * working or waiting line with new words on a card that still holds a result he has not read (the
 * words were dropped to keep that result in his sight; one card showed a five-day-old summary for 28
 * hours). So, with threads_line_words_current on (lineWordsCurrentNow):
 *  - those words are the card's summary, the card staying answered; the result stands on the thread as a
 *    reply of its own, unread (org/thread-requests-replies.ts), and the card is marked that the words went
 *    over it (`wordsOver`, org/thread-words-over.ts);
 *  - every line with new words that writes nothing is told to the session that wrote it, by its
 *    reason (LINE_TOLD, reply-card.ts writeCards; tests/core/org/line-words-guard.test.ts).
 * The outcomes are counted and logged whatever the switch says (`unwritten` on the log rows).
 * Pure but for the switch and the Done check's read (doneReadKind).
 */
import { askQuestionStands, lastUserAt, type OrgThread, type ThreadPatch, type ThreadsFile } from '../org/threads-model.js';
import type { OwnThreadOpen, OwnThreadWrite, OwnWriteRefused } from '../org/threads-store.js';
import { hasThreadNews, staysToRead } from '../org/thread-view.js';
import { reactedOnItsCard, standsAfterAct } from '../org/thread-settle.js';
import { ackHoldsResult, lineMay } from '../org/thread-known.js';
import { opensForNews } from '../org/thread-closed-by.js';
import { TELLS } from '../org/threads-model-facts.js';
import { doneKind } from '../org/thread-done-kind.js';
import { stillHis } from '../org/thread-requests.js';
import { doneReadKind } from '../org/done-has-result.js';
import { withoutEarlier } from '../org/thread-one-matter.js';
import { lineWordsCurrentNow, ownResult, wordsOverOrigin } from '../org/thread-words-over.js';
import { cardHolds, keepsCardWords, withoutRestated } from './status-thread-card.js';
import { opWroteThisTurn, saysWhatStands, type TurnBound } from '../org/reply-card-op.js';
import { descriptionNow, replyIsCardNow } from '../org/reply-is-card-switch.js';
import { endsMatter, statusLineWords } from '../org/reply-part.js';
import { asksAnswer, waitsForAnswer } from '../org/thread-answer-facts.js';
import { cutToWidth } from '../../lib/thread-latest.js';
import { lineOver } from '../org/thread-line-over.js';
import { answeredReadable, readableOn } from '../org/thread-answered-readable.js';
import { pickRefusal } from '../org/thread-owed.js';
import type { Described } from '../org/thread-reply-view.js';
import type { ThreadLineState, StatusThreadLine, StatusThreadNew, ThreadMark } from './status-thread-types.js';
import { asksDecision } from '../org/undecided.js';
export { THREAD_LINE_STATES, type ThreadLineState, type StatusThreadLine, type StatusThreadNew, type ThreadMark } from './status-thread-types.js';

// The experiment's switch lives with its mark (the model reads it there); its names stay importable from here.
export { lineWordsCurrentNow, setLineWordsCurrent } from '../org/thread-words-over.js';

/** What the answer said beside its lines (threads_kept_by_walnut): titles for untitled threads, the threads whose answer he reacted to. */
export interface ThreadMarks { titles?: readonly ThreadMark[]; seen?: readonly ThreadMark[] }

/**
 * What became of one line. `written`: a write was planned. Every other reason wrote nothing:
 *   same           nothing new: the same state and words again
 *   kept_result    new words over a result he has not read, with the switch off: they are left out
 *   acked          he acknowledged its result: only a done line closes it, and the chat reply's own new words go on (org/thread-known.ts lineMay)
 *   he_wrote_since he wrote in it since the line's answer was given: his message is answered next
 *   closed         closed (a reply's line for it is refused as gone before the plan, reply-card.ts)
 *   own_question   a done line on the task's own question while it asks: its report's ask settles it
 *   no_thread      no thread has that id now
 *   restated       the status answer said its cards again: none of those words is written (status-thread-card.ts)
 *   store_refused  planned, and the store did not make it (threads-store.ts writeOwnThreads: a refusal of
 *                  its thread, or a reopen a line does not make); its reason rides on the outcome (withStoreRefusals)
 *   yielded        a status answer's line for a thread the session's own op wrote in the turn the answer is
 *                  about (org/reply-card-op.ts): the op stands, and the session is told (status-threads.ts)
 *   answer_in_reply a status answer's answered or done line (threads_reply_is_card) for a thread whose newest
 *                  message of his still waits for its answer, which no part gave (answerInReply): the
 *                  thread keeps its state, and the session is told its answer goes in its reply (status-threads.ts)
 *   nothing_to_read an answered or done line with no words of its own (none, or ones the Done check read as handed on) for a
 *                  card it would leave with nothing to read (readablePlan), or over a choice he pressed that nothing was said
 *                  of since (org/thread-owed.ts pickRefusal, its words in `store`): it keeps its state, told whatever the switch
 */
export const LINE_REASONS = ['written', 'same', 'kept_result', 'acked', 'he_wrote_since', 'closed', 'own_question', 'no_thread', 'restated', 'store_refused', 'yielded', 'answer_in_reply', 'nothing_to_read'] as const;
export type LineReason = typeof LINE_REASONS[number];
export type LineUnwrittenReason = Exclude<LineReason, 'written'>;
/** The reasons a reply's card line is told to its session when it carried new words (with the switch on; reply-card.ts writeCards). */
export const LINE_TOLD: ReadonlySet<LineReason> = new Set<LineReason>(['kept_result', 'acked', 'store_refused', 'nothing_to_read']);
/** Of those, the ones told whatever threads_line_words_current says, as answer_in_reply is: a card left with nothing to read. */
export const LINE_TOLD_ALWAYS: ReadonlySet<LineReason> = new Set<LineReason>(['acked', 'nothing_to_read']);
/**
 * The reasons after which the line's thread says what the line said: it was written,
 * it held it already (`same`), or the words were left off over a result (`kept_result`). Its turn's reply lists that thread (org/reply-card-end.ts acceptedLines); every
 * other reason wrote nothing the line stands for.
 */
export const LINE_STANDS: ReadonlySet<LineReason> = new Set<LineReason>(['written', 'same', 'kept_result']);

/** One line's outcome: its thread, why, whether it carried words the card does not say yet, and (store_refused, or a pick nothing was said of) the reason in words. */
export interface LineOutcome { id: string; why: LineReason; news: boolean; store?: { code: string; text: string } }
/** A line that wrote nothing, as the log rows name it (ids and reason names only: `store` the store's code). */
export interface LineUnwritten { thread: string; why: LineUnwrittenReason; store?: string }

/** The plan of one line: a write, or none and why. `wordsHeld`: only its latest line went on, and why its new words did not (told by that reason). */
export type LinePlan = { patch: ThreadPatch; why: 'written'; wordsHeld?: LineUnwrittenReason } | { patch: null; why: LineUnwrittenReason };

const flat = (s: string): string => s.replace(/\s+/g, ' ').trim();

/** The line carries words his card does not say yet (a card whose words went above its result counts by those words). Pure. */
export function newWords(t: Described | undefined, words: string | undefined): boolean {
  const w = flat(words ?? '');
  if (!w) return false;
  // A long reply's part compares whole while the switch is in force (reply-is-card-switch.ts descriptionNow).
  const stands = (t ? descriptionNow(t) : undefined) ?? '';
  return w !== flat(stands) && w !== flat(withoutEarlier(stands));
}

/** The lines that wrote nothing, but the ones that changed nothing (`same`), for the log. Pure. */
export function unwrittenOf(outcomes: readonly LineOutcome[]): LineUnwritten[] {
  return outcomes.flatMap((o) => { const why = o.why; return why === 'written' || why === 'same' ? [] : [{ thread: o.id, why, ...(o.store ? { store: o.store.code } : {}) }]; });
}

/** A line's own write, not the title or the known mark planned beside it. Pure. */
const lineWrite = (p: ThreadPatch): boolean => p.title === undefined && p.known === undefined;

/**
 * The outcomes once the store wrote (threads-store.ts writeOwnThreads): a line planned as written
 * whose own write the store did not make is `store_refused`, with the store's reason. Pure.
 */
export function withStoreRefusals(outcomes: readonly LineOutcome[], refused: readonly OwnWriteRefused[]): LineOutcome[] {
  // A new subject the store opened working, as it had nothing to read answered: its line is told so.
  const opened = refused.filter((r) => r.code === 'nothing_to_read' && !outcomes.some((o) => o.id === r.id)).map((r): LineOutcome => ({ id: r.id, why: 'nothing_to_read', news: true }));
  const by = new Map(refused.filter((r) => lineWrite(r.patch)).map((r) => [r.id, r]));
  if (!by.size) return [...outcomes, ...opened];
  return [...outcomes.map((o) => {
    const r = o.why === 'written' ? by.get(o.id) : undefined;
    return r ? { ...o, why: 'store_refused' as const, store: { code: r.code, text: r.text } } : o;
  }), ...opened];
}

/** A subject the task opened itself, not his request. */
const nodeOpened = (t: OrgThread): boolean => !!t.opener && t.opener.by !== 'human';

/** The thread state each line writes; done is a close, or answered (lineOutcome). */
const TARGET: Record<Exclude<ThreadLineState, 'done'>, OrgThread['state']> = { working: 'working', waiting: 'pending', answered: 'answered' };

/** The write one line makes on its thread, or null for none (lineOutcome says why). Pure but for the Done check's read. */
export function patchForLine(t: OrgThread, line: StatusThreadLine, taskId?: string): ThreadPatch | null {
  return lineOutcome(t, line, taskId).patch;
}

/**
 * The write one line makes on its thread, or none and why. A thread the node had said done on
 * (`doneAt`, org/thread-done-kind.ts) is the ordinary kind again after any other line: answered,
 * working or waiting, even one that writes nothing else (`line_done: false`). `taskId`: the node,
 * for the Done check's read of the line (org/done-has-result.ts doneReadKind). Pure but for that read.
 */
export function lineOutcome(t: OrgThread, line: StatusThreadLine, taskId?: string, settled = false): LinePlan {
  // A thread Walnut or an agent closed (org/thread-closed-by.ts opensForNews) opens again only for a line whose words are
  // his to read and the card does not say, and only when they go on it. A done line, no words, or the card's own words
  // again leave it closed, whatever the state (review r1: he answered "ok thanks", Walnut settled it, and a bare working
  // line opened it again); a latest line alone still goes on (withReplyMarks), the card closed.
  if (opensForNews(t)) {
    if (line.state === 'done' || !newWords(t, line.progress)) return { patch: null, why: 'same' };
    // Words that only tell how the work goes are its latest line, the answer he read kept.
    if (TELLS.has(TARGET[line.state]) && !line.update) return { patch: { latest: line.latest ?? line.progress }, why: 'written' };
    const { closed: _c, ...open } = t;
    // Its result was settled by his own word: the line's news replaces it (lineSummary keeps none).
    const p = lineOutcome(open, line, taskId, true);
    if (!p.patch) return p;
    const onCard = p.patch.reply !== undefined && p.patch.reply !== descriptionNow(t);
    return onCard ? { patch: { ...p.patch, reopen: true }, why: 'written' } : { patch: null, why: 'same' };
  }
  // His "ok, thanks" on the answered card is his act, not a request (org/thread-settle.ts standsAfterAct).
  if ((line.state === 'working' || line.state === 'waiting') && standsAfterAct(t)) return { patch: null, why: 'same' };
  const plan = linePatch(t, line, taskId, settled);
  if (!t.doneAt || t.closed || line.state === 'done' || plan.patch?.close) return plan;
  return { patch: { ...(plan.patch ?? {}), line_done: false }, why: 'written' };
}

/**
 * A done line on his request is the finished kind (nothing for him to look at) by the node's own word
 * (2026-12-23: a link in it, or the Done check's "he learns something", used to turn it back to answered,
 * so he acknowledged what he had picked himself). What is still his holds it open: a decision not
 * made, an earlier answer he has not read (stillHis), and words the Done check read as asking him. Pure but for the check's read.
 */
function doneNothingToSee(t: OrgThread, reply: string | undefined, taskId: string | undefined): boolean {
  // A decision stands, or an earlier answer is unread: still his.
  if (asksDecision(t) || (!doneKind(t) && stillHis(t))) return false;
  return !(taskId && reply && doneReadKind(taskId, t.id, reply) === 'asks');
}

const none = (why: LineUnwrittenReason): LinePlan => ({ patch: null, why });
const wrote = (patch: ThreadPatch): LinePlan => ({ patch, why: 'written' });
/** The close a done line makes, the one shape of it: its words are nothing for him by the line's own word, or the close would be refused over them (thread-close-handled.ts), and every other line of the turn with it. */
function closes(close: 'acked' | 'dropped', reply: string | undefined, more: Pick<ThreadPatch, 'state'> = {}): LinePlan {
  return wrote({ close, ...more, ...(reply ? { reply, line_done: true } : {}) });
}

function linePatch(t: OrgThread, line: StatusThreadLine, taskId?: string, settled = false): LinePlan {
  // A thread waiting on him takes a line as any other (2026-12-21: the node moves its card as it sees fit).
  if (t.closed) return none('closed');
  // The thread of the task's own question while it asks (ask_threads): a done would close the question
  // away; its report's ask settles it (the place comes off, and an untouched one closes by itself).
  if (line.state === 'done' && askQuestionStands(t)) return none('own_question');
  const reply = line.progress || undefined;
  // He acknowledged its result (org/thread-known.ts ackHoldsResult; 2026-11-23, cards back "New
  // since you acknowledged" every turn): a done line closes it, his Acknowledge covering it, its
  // words on the closed card; any other line writes nothing (real news is the node's thread_update), but the words of
  // the chat reply itself, when the card does not say them yet: they are the node's own as that call's are (lineMay).
  const tells = line.state !== 'done' && !!line.part && newWords(t, reply);
  if (ackHoldsResult(t) && !tells) return line.state === 'done' ? closes('acked', reply) : none('acked');
  if (line.state === 'done') {
    // A subject the task opened itself ends closed; his own request is answered, and he closes it.
    if (nodeOpened(t)) return closes('dropped', reply);
    const own = line.part ? { patch: { reply } as Pick<ThreadPatch, 'reply' | 'words_over'> } : lineSummary(t, reply, settled);
    const card = 'same' in own ? t.reply : own.patch.reply;
    // It is the finished kind, nothing for him to review (org/thread-done-kind.ts),
    // by the node's word. A done that still asks him something is answered, and ends an earlier done mark.
    // A result of the node's these words go over is one he has not read.
    const kept = 'same' in own ? hasThreadNews(t) && wordsOverOrigin(t) : own.patch.words_over;
    const kind = !kept && doneNothingToSee(t, reply, taskId);
    const mark = kind ? { line_done: true } : t.doneAt ? { line_done: false } : {};
    // The same words again: an unchanged done keeps its clock (the day counts from its newest answer).
    if (same(t, 'answered', card)) return !(kind && doneKind(t)) && Object.keys(mark).length ? wrote(mark) : none('same');
    return wrote({ state: 'answered', ...own.patch, ...mark });
  }
  let state = TARGET[line.state];
  // An answer he has not read yet keeps the thread in his sight (2026-10-31, the user: "I have not
  // even read it and it is put into wait"): it hides only once he has.
  // Not a card with nothing to read (one an older version left so): an interim line takes it out of his sight (review r1 of 2026-12-11, B M2).
  // Nor a wait whose card he sees all the same until he has read it (staysToRead): kept answered, the wait had no time and was lost.
  const waits = line.state === 'waiting' && staysToRead({ ...t, state: 'pending' });
  if (state !== 'answered' && !waits && t.state === 'answered' && hasThreadNews(t) && readableOn(t)) state = 'answered';
  // A thread the task parked itself stays parked (2026-11-22, a task that set pending four times
  // with thread_update: each status answer said "working" because its land was still queued, and
  // the 30-minute overdue clock nagged it five times). Both states are out of his sight, and a line
  // cannot tell "on it for him now" from "my own work runs", so it never undoes a pending it did
  // not set itself (lineState): his next message, a result (answered, done) or the task's own
  // thread_update moves it. A pending an earlier answer set moves as the answer says (the task took
  // the subject up again). Its words still go on, quietly, as pending.
  if (state === 'working' && t.state === 'pending' && !t.lineState) state = 'pending';
  // Progress words never go over a result he has not read (status-thread-card.ts); with
  // threads_line_words_current on they do, for that result stands as a reply of its own (overResult).
  // The chat reply itself is the description whole: never kept off a result (org/reply-part.ts).
  const keeps = !line.part && keepsCardWords(t, state, TARGET[line.state]);
  if (keeps && reply && lineWordsCurrentNow()) return overResult(t, reply);
  const own: Pick<ThreadPatch, 'reply' | 'words_over'> = keeps ? {} : line.part ? { reply } : lineSummary(t, reply, settled).patch;
  if (same(t, state, own.reply)) return none(keeps && newWords(t, reply) ? 'kept_result' : 'same');
  const patch: ThreadPatch = { state, ...(own.reply ? own : {}) };
  return lineMay(t, line.part ? { ...patch, reply_is: 'reply' } : patch) ? wrote(patch) : none('acked');
}

/**
 * The summary a line writes: its words. With threads_line_words_current on, over a card that still
 * holds (cardHolds) whose summary is the node's own (ownResult: its thread_update or thread_create, or
 * the result a line's words already went over), the write is marked (`words_over`): that result
 * stands on the thread as a reply of its own (thread-requests-replies.ts), and the readers of the
 * node's own result still know when it was written (thread-words-over.ts). On an answered card while he
 * has not read it (hasThreadNews), on a working or waiting card always. Words the card says already
 * are `same`. `settled`: a card Walnut closed on his own word. Pure but for the switch.
 */
export function lineSummary(t: OrgThread, words: string | undefined, settled = false): { patch: Pick<ThreadPatch, 'reply' | 'words_over'>; same?: true } {
  if (!words) return { patch: {} };
  const keepsPicture = t.state === 'answered' ? hasThreadNews(t) : t.state !== 'needs';
  if (settled || !lineWordsCurrentNow() || !keepsPicture || !cardHolds(t) || !ownResult(t)) return { patch: { reply: words } };
  const has = flat(t.reply ?? ''), says = flat(withoutEarlier(words));
  // The very words again go with the write, for they may be the result now (threads-store.ts WriteOpts.spoke); they change nothing of the summary.
  if (has.includes(says)) return { patch: has === says ? { reply: t.reply } : {}, same: true };
  return { patch: { reply: words, words_over: true } };
}

/** A line's words over a result he has not read: they are the summary, that result a reply of its own, the card still answered. Pure. */
function overResult(t: OrgThread, words: string): LinePlan {
  if (!newWords(t, words)) return none('same');
  const patch: ThreadPatch = { state: 'answered', reply: words, words_over: true };
  return lineMay(t, patch) ? wrote(patch) : none('acked');
}

/** The reasons a line that writes nothing else still writes its latest line on (threads_reply_is_card). */
const LATEST_ALONE: ReadonlySet<LineReason> = new Set<LineReason>(['same', 'kept_result', 'acked']);

/**
 * A line's plan with the switch on: its words marked as the chat reply itself when they are
 * (`reply_is`, so the store keeps them whole), and its latest line on the write, or alone when the
 * line writes nothing else and the latest line is new: another one, or the same said again after a decision of his (lineOver). Pure.
 */
function withReplyMarks(t: OrgThread, line: StatusThreadLine, plan: LinePlan): LinePlan {
  const latest = line.latest?.trim() && (cutToWidth(line.latest) !== (t.latest ?? '') || lineOver(t)) ? { latest: line.latest } : {};
  if (plan.patch) return { ...plan, patch: { ...plan.patch, ...(line.part && plan.patch.reply ? { reply_is: 'reply' as const } : {}), ...latest } };
  if (!latest.latest || !LATEST_ALONE.has(plan.why)) return plan;
  // The one line went on, its new words did not: their reason stands, so the session is told (2026-12-25: a result he never got read as written).
  return { ...wrote(latest), ...(plan.why !== 'same' && newWords(t, line.progress) ? { wordsHeld: plan.why } : {}) };
}

/**
 * threads_reply_is_card: a status answer's answered or done line would mark this thread over while
 * his newest message there that asks for an answer (org/thread-answer-facts.ts asksAnswer: not a
 * letter's, not a plain reaction) still waits for it (waitsForAnswer: none, or only holding words):
 * no part of a reply answered it, so the card would read answered with nothing to read. Its state
 * stays, and the session is told the answer belongs in its chat reply (answer_in_reply). A part that
 * answered it leaves his message answered, so this is the whole test (a "this turn's part" bound by
 * time reads a part the turn before wrote at its end as this turn's). A closed thread, or one that
 * waits on him, keeps its own reason (review round 1, M2: a thread he thanked closes again). A
 * message his request was handed on under (its holding words name the task: ThreadAnswer.handedTo)
 * waits on that task and not on this turn's words, so the status answer writes its state and its
 * latest line there, never a fill (thread-handed-on.ts; tests/e2e/reply-handed-on.test.ts). Pure.
 */
export function answerInReply(t: OrgThread, line: Pick<StatusThreadLine, 'state' | 'part'>): boolean {
  if (line.part || !endsMatter(line.state) || t.closed || t.state === 'needs') return false;
  const newest = [...t.messages].reverse().find(asksAnswer);
  return !!newest && waitsForAnswer(t, newest) && !newest.answer?.handedTo;
}

/**
 * The rule of org/thread-answered-readable.ts on a line's plan (2026-12-11, a node's own subject read
 * answered with nothing to read): a card the plan would leave so takes an answered or done line's own
 * words as its description (a working or waiting line's words are no result, review r1 B M2): its
 * summary, or a status answer's words, its latest line even when equal to the card's and so left off
 * the write (A M1). A line with none is not written (nothing_to_read, told). A card already answered and
 * empty stays as it is. A reply's line whose turn's words the answers job files under his message next
 * (`filed`) is written as planned. What the words say is judged by the state the line gives, and by the
 * Done check alone: a line it read as handing on or holding (`doneHeld`) writes them nowhere, is judged
 * as a line with no words but its latest line, and closes nothing (nothing_to_read, 2026-12-12). Pure.
 */
export function readablePlan(t: OrgThread, line: Pick<StatusThreadLine, 'state' | 'progress' | 'latest' | 'part' | 'filed' | 'doneHeld'>, plan: LinePlan): LinePlan | 'nothing_to_read' {
  const held = !!line.doneHeld && endsMatter(line.state) && !!plan.patch?.reply;
  // A close under words the Done check read `handed` closes nothing: the work is not
  // done, so the card stays as it was and the session is told (nothing_to_read), as for an answered line (review r2 of the fix, M2).
  if (plan.patch?.close && endsMatter(line.state) && line.doneHeld) return 'nothing_to_read';
  const p = held ? withoutReply(plan.patch!) : plan.patch;
  if (p ? p.close || p.reply?.trim() : plan.why !== 'same') return plan;
  const after = { ...t, ...(p?.state ? { state: p.state } : {}) };
  const said = held ? line.latest : line.progress?.trim() || line.latest;
  const words = endsMatter(line.state) ? (line.part && !held ? line.progress : said?.trim() || undefined) : undefined;
  const verdict = answeredReadable(t, after, words);
  // Its words are the turn's reply, filed under his message by the answers job right after (line.filed).
  if ('refuse' in verdict) return line.filed && !held && !(line.part && !!line.progress && line.doneHeld) ? plan : 'nothing_to_read';
  // Read `handed` by the Done check, the line marks nothing answered either: only what else it writes goes on (2026-12-12).
  if (!('fill' in verdict)) return held ? doneOff(t, plan, p!) : plan;
  return { ...plan, patch: { ...(p ?? {}), reply: verdict.fill }, why: 'written' };
}

/**
 * threads_explicit_open: a thread's one line (`latest`) is its TL;DR and its card's words are the
 * reply's, both the node's own to write (thread_create, thread_update, its reply's own lines). A status
 * answer Walnut asks after a turn moves the state alone: its words are taken off before the line is
 * planned (QA 2026-12-18: a reason the reply never gave under eight cards' subjects in six runs, one
 * line on 12 threads in one run; review r1: the words reached the card as its words too). Pure.
 */
export function stateOnlyLine(line: StatusThreadLine): StatusThreadLine {
  const { progress: _p, latest: _l, ...rest } = line;
  return rest;
}

/** The line's plan ends the thread (a close, or answered where it was not) and says nothing: no words, no reply of its turn to be filed there, no new one line. Pure. */
const endsWordless = (t: OrgThread, line: StatusThreadLine, plan: LinePlan): boolean => endsMatter(line.state) && !line.part && !line.filed && !line.progress?.trim()
  && !(line.latest?.trim() && cutToWidth(line.latest) !== (t.latest ?? '')) && (!!plan.patch?.close || (plan.patch?.state === 'answered' && t.state !== 'answered'));

/** A line the Done check read `handed`, its words and its state left off: what else it writes, or nothing to read (told). Pure. */
function doneOff(t: OrgThread, plan: LinePlan, rest: ThreadPatch): LinePlan | 'nothing_to_read' {
  // Every field but the state: it writes no state at all, and no done mark, for the work it says done is not.
  const other = Object.fromEntries(Object.entries(rest).filter(([k, v]) => k !== 'state' && !(k === 'line_done' && v === true))) as ThreadPatch;
  return Object.keys(other).length ? heldOff(t, plan, other) : 'nothing_to_read';
}

/** The line, marked as holding the work when the Done check read its words `handed` (org/done-has-result.ts): its verdict wins (2026-12-12). Pure but for that read. */
function withDoneHeld(taskId: string | undefined, line: StatusThreadLine): StatusThreadLine {
  if (line.doneHeld || !taskId || !line.progress?.trim()) return line;
  return doneReadKind(taskId, line.id, line.progress) === 'handed' ? { ...line, doneHeld: true } : line;
}

/** The line's write with its holding words left off: what else it writes, or nothing when that is only the state the card has. Pure. */
function heldOff(t: OrgThread, plan: LinePlan, rest: ThreadPatch): LinePlan {
  const more = Object.keys(rest).some((k) => k !== 'state') || (rest.state !== undefined && rest.state !== t.state);
  return more ? { ...plan, patch: rest, why: 'written' } : { patch: null, why: 'same' };
}

/** A line's write without its words for the card (the description, and the marks that go with it). Pure. */
function withoutReply(p: ThreadPatch): ThreadPatch {
  const rest = { ...p };
  delete rest.reply;
  delete rest.reply_is;
  delete rest.words_over;
  return rest;
}

/** Nothing new: the same state and words again never move its clock or its place in the list. */
function same(t: OrgThread, state: OrgThread['state'], reply: string | undefined): boolean {
  return t.state === state && (!reply || (descriptionNow(t) ?? '').trim() === reply.trim());
}

/**
 * He wrote in it (or a merge brought words in) since the question listed it: the answer never saw
 * them, so nothing of it is written there (review round 1: a short new request read as his "ok"
 * and closed the thread). A line or mark with no `upTo` (an older caller) is not fenced.
 */
function movedSince(t: OrgThread, upTo: string | undefined): boolean {
  return upTo !== undefined && (t.messages[t.messages.length - 1]?.id ?? '') !== upTo;
}

/**
 * He wrote anywhere since the question (review round 2: "wait, the login page is broken" filed in
 * another thread): a reaction the answer read in his earlier words may be taken back by these, so
 * no known mark and no close from it. Its state and summary lines still go on.
 */
function wroteSinceQuestion(file: ThreadsFile, hisAt: string | undefined): boolean {
  return hisAt !== undefined && (lastUserAt(file) ?? '') !== hisAt;
}

/** What planThreadWrites plans: the writes, the new subjects, and an outcome for every line it was given. */
export interface ThreadWritesPlan { writes: OwnThreadWrite[]; opens: OwnThreadOpen[]; held: string[]; restated: string[]; outcomes: LineOutcome[] }

/**
 * Each line as the write it makes on its thread as it is now (run under the store's lock): first a
 * title it was asked for, then the known mark of an answer he reacted to (Walnut's own check of
 * the timing still holds: threads-model.ts knownThrough), then the line. A done line on his own
 * request he reacted to, still answered, closes it as acknowledged (thread-owed.ts still decides).
 * Nothing is written to a thread that is closed, or has words of his newer than the question. `side`: the lines are the status question's (not his reply's card lines), so an answer
 * that says its list of cards again writes none of those words (`restated`, status-thread-card.ts).
 * Every line given comes back in `outcomes`, in order. `op`: the status answer's turn bound
 * (org/reply-card-op.ts answerBound): a thread the session's own op wrote in that turn takes no line,
 * a line that says what stands is `same` and any other `yielded` (a reply's card lines were held to it
 * by reply-card.ts cardLines already). Pure.
 */
export function planThreadWrites(file: ThreadsFile, lines: readonly StatusThreadLine[], opened: readonly StatusThreadNew[], marks: ThreadMarks = {}, side = false, op?: TurnBound, now: number = Date.now()): ThreadWritesPlan {
  const writes: OwnThreadWrite[] = [];
  // Lines that wrote nothing on a thread whose result he acknowledged (logged by applyThreadLines).
  const held: string[] = [];
  const outcomes: LineOutcome[] = [];
  const open = (m: ThreadMark) => {
    const t = file.threads.find((x) => x.id === m.id);
    return t && !t.closed && t.state !== 'needs' && !movedSince(t, m.upTo) ? t : undefined;
  };
  const replyIsCard = replyIsCardNow();
  for (const m of marks.titles ?? []) {
    const t = file.threads.find((x) => x.id === m.id && !x.closed && !movedSince(x, m.upTo));
    // Any title it gives is written, a rename too and on a card waiting on him (2026-12-21: no subject is kept
    // from a later title), unless he wrote there since the question.
    if (t && m.title) writes.push({ id: t.id, patch: { title: m.title } });
  }
  const seen = new Set((marks.seen ?? []).filter((m) => !!open(m) && !wroteSinceQuestion(file, m.hisAt)).map((m) => m.id));
  for (const id of seen) writes.push({ id, patch: { known: 'all' } });
  // The status answer's words are written nowhere, neither the one line nor the card's words: it moves
  // a thread's state alone (stateOnlyLine). The reply's own lines (side false) write theirs.
  const stateOnly = side;
  for (const said of lines) {
    const given = stateOnly ? stateOnlyLine(said) : said;
    const found = file.threads.find((x) => x.id === given.id);
    // threads_reply_is_card: a status answer's words are the latest line, never the description (org/reply-part.ts).
    const line = withDoneHeld(file.taskId, replyIsCard && side && found ? statusLineWords(given) : given);
    const note = (why: LineReason) => outcomes.push({ id: line.id, why, news: newWords(found, line.progress) });
    if (!found) { note('no_thread'); continue; }
    if (movedSince(found, line.upTo)) { note('he_wrote_since'); continue; }
    const t = found;
    // One turn writes a thread through one path: the op of the turn this answer is about stands.
    if (opWroteThisTurn(t, op)) { note(saysWhatStands(t, line.state, line.progress) ? 'same' : 'yielded'); continue; }
    if (replyIsCard && side && answerInReply(t, line)) { outcomes.push({ id: t.id, why: 'answer_in_reply', news: true }); continue; }
    // A done line for his reaction on the card (reactedOnItsCard) closes it as answered (review r31 r1, m2).
    const reacted = reactedOnItsCard(t);
    const own = !t.closed && line.state === 'done' && !ackHoldsResult(t) && (seen.has(t.id) || reacted) && !wroteSinceQuestion(file, line.hisAt) && (t.state === 'answered' || reacted) && !nodeOpened(t);
    const words = line.progress || undefined;
    const planned: LinePlan = own ? closes('acked', words, t.state !== 'answered' ? { state: 'answered' } : {}) : lineOutcome(t, line, file.taskId);
    // Done or closed with no words, over a choice he pressed that nothing was said of since: it keeps its state, and is told which.
    const pick = endsWordless(t, line, planned) ? pickRefusal(t, planned.patch?.close ? 'closed' : 'marked done') : null;
    if (pick) { outcomes.push({ id: t.id, why: 'nothing_to_read', news: true, store: { code: pick.code, text: pick.message } }); continue; }
    const plan = readablePlan(t, line, replyIsCard ? withReplyMarks(t, line, planned) : planned);
    if (plan === 'nothing_to_read') { outcomes.push({ id: t.id, why: 'nothing_to_read', news: true }); continue; }
    if (!plan.patch) {
      if (ackHoldsResult(t)) held.push(t.id);
      note(plan.why);
      continue;
    }
    const patch = plan.patch;
    // A close its thread refuses (he pinned it, his decision or question waits): answered, with
    // its words (a fallback with none keeps the card's summary). One whose result he
    // acknowledged keeps what he has (lineMay).
    const onCard = line.part ? { patch: { reply: words, reply_is: 'reply' as const } } : lineSummary(t, words);
    const back: ThreadPatch = { state: 'answered', ...onCard.patch, ...(patch.latest !== undefined ? { latest: patch.latest } : {}) };
    // No fallback that would leave it answered with nothing to read: the store applies a line's writes as planned (threads-model.ts updateThread `line`).
    const readable = line.filed || !('refuse' in answeredReadable(t, { ...t, ...back }, back.reply));
    // A line the Done check read `handed` never falls back to answered with its words (review r2 of the fix, B1; it closes nothing in readablePlan).
    const fallback = patch.close && !line.doneHeld && !same(t, 'answered', back.reply) && lineMay(t, back) && readable ? back : undefined;
    const w: OwnThreadWrite = { id: t.id, patch, ...(fallback ? { fallback } : {}) };
    writes.push(w);
    note(plan.wordsHeld ?? 'written');
  }
  // A new subject keeps its line's state; answered, its words are its description, and the
  // store opens it answered only with something to read (threads-store.ts writeOwnThreads).
  const opens = opened.map((n): OwnThreadOpen => {
    const words = n.progress || undefined;
    const state = TARGET[n.state];
    return { title: n.title, text: words ?? n.title, state, ...(state === 'answered' && words ? { reply: words } : {}) };
  });
  const kept = side ? withoutRestated(file.threads, writes) : { writes, restated: [] };
  // A line whose write the restated brake took off wrote nothing: said so.
  const left = new Set(kept.writes.filter((w) => lineWrite(w.patch)).map((w) => w.id));
  const out = kept.restated.length ? outcomes.map((o) => (o.why === 'written' && kept.restated.includes(o.id) && !left.has(o.id) ? { ...o, why: 'restated' as const } : o)) : outcomes;
  return { writes: kept.writes, opens, held, restated: kept.restated, outcomes: out };
}
