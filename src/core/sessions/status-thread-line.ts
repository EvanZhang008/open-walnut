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
 *  - those words go on the card ABOVE that result, kept whole as its earlier note
 *    (org/thread-one-matter.ts withEarlierWhole), the card staying answered; the result is kept on the
 *    thread (`wordsOver`, org/thread-words-over.ts), so the next line replaces only the words; a
 *    result too long to keep whole is not written over (`kept_result`);
 *  - every line with new words that writes nothing is told to the session that wrote it, by its
 *    reason (LINE_TOLD, reply-card.ts writeCards; tests/core/org/line-words-guard.test.ts).
 * The outcomes are counted and logged whatever the switch says (`unwritten` on the log rows).
 * Pure but for the switch and the Done check's read (doneReadKind).
 */
import { asksHimNow, onlyHoldsWork, summaryPointsElsewhere, summaryRepeatsHim } from '../org/thread-summary-content.js';
import { askQuestionStands, lastUserAt, THREAD_REPLY_MAX, type OrgThread, type ThreadPatch, type ThreadsFile } from '../org/threads-model.js';
import type { OwnThreadOpen, OwnThreadWrite, OwnWriteRefused } from '../org/threads-store.js';
import { hasThreadNews } from '../org/thread-view.js';
import { reactedOnItsCard, standsAfterAct } from '../org/thread-settle.js';
import { ackHoldsResult, lineMay } from '../org/thread-known.js';
import { settleNow } from '../org/thread-settle.js';
import { opensForLine } from '../org/thread-closed-by.js';
import { doneHoldsResult, doneKind } from '../org/thread-done-kind.js';
import { doneReadKind } from '../org/done-has-result.js';
import { earlierInline, earlierWholeRoom, withEarlierWhole, withoutEarlier } from '../org/thread-one-matter.js';
import { heldResult, lineWordsCurrentNow, ownResult } from '../org/thread-words-over.js';
import { cardHolds, keepsCardWords, withoutRestated } from './status-thread-card.js';
import { opWroteThisTurn, saysWhatStands, type TurnBound } from '../org/reply-card-op.js';
import { descriptionNow, replyIsCardNow } from '../org/reply-is-card-switch.js';
import { explicitOpenNow } from '../org/thread-agent-files-switch.js';
import { endsMatter, statusLineWords } from '../org/reply-part.js';
import { asksAnswer, waitsForAnswer } from '../org/thread-answer-facts.js';
import { cutToWidth } from '../../lib/thread-latest.js';
import { answeredReadable, readableOn } from '../org/thread-answered-readable.js';
import type { Described } from '../org/thread-reply-view.js';

// The experiment's switch lives with its mark (the model reads it there); its names stay importable from here.
export { lineWordsCurrentNow, setLineWordsCurrent } from '../org/thread-words-over.js';

/** The states a status line names. */
export const THREAD_LINE_STATES = ['working', 'waiting', 'answered', 'done'] as const;
export type ThreadLineState = typeof THREAD_LINE_STATES[number];
/**
 * One status line, its ref resolved to the thread it names. `upTo`: the thread's newest message
 * (its id, '' for none) when the question listed it: a thread he wrote in since is not written from
 * an answer that never saw his new words (planThreadWrites).
 */
export interface StatusThreadLine {
  id: string; title: string; state: ThreadLineState; progress?: string; upTo?: string; hisAt?: string;
  /** threads_reply_is_card: `progress` is the session's chat reply itself, the description whole (org/reply-part.ts): never judged as a summary, never composed above a result. */
  part?: true;
  /** threads_reply_is_card: the card's one line of what is newest (org/thread-latest-write.ts). */
  latest?: string;
  /**
   * A reply's card line with no words of its own whose turn answered a message of his there with the
   * node's words, which the answers job files under that message after this write (org/thread-answers.ts):
   * the line is not nothing_to_read (readablePlan). Set only by the card turn-end door (org/reply-card.ts cardLines,
   * its `said`: a message of the turn has words beside its card lines, threads_reply_is_card off; on, a line's part
   * is its words, filed by reply-part-answers.ts, and a line with none has none).
   */
  filed?: true;
  /**
   * The Done check read this line's words as only handing the work on or holding it (org/done-has-result.ts
   * kind `handed`): its verdict wins, so the words are holding words (readablePlan), never the description
   * (2026-12-12, QA: a line read `handed` was still written, "written as given"). Set by the card turn-end
   * door (org/reply-card.ts cardLines) and by planThreadWrites from the read of the line's words.
   */
  doneHeld?: true;
  /**
   * The reply's card line said he saw the answer (seen="yes"), set by the card turn-end door (org/reply-card.ts
   * cardLines, threads_settle_seen_own on). Read only for a done line on a card his words reacted on (org/thread-settle.ts reactedOnItsCard),
   * whose close the seen check reads against his words before it lands (status-threads.ts unseenClaims).
   */
  seen?: true;
}
/** A new subject the task follows that no thread covers. */
export interface StatusThreadNew { title: string; state: 'working' | 'waiting'; progress?: string }
/** A title or a reaction for one listed thread, with its newest message then. */
export interface ThreadMark { id: string; upTo?: string; hisAt?: string; title?: string; retitle?: boolean }
/** What the answer said beside its lines (threads_kept_by_walnut): titles for untitled threads, the threads whose answer he reacted to. */
export interface ThreadMarks { titles?: readonly ThreadMark[]; seen?: readonly ThreadMark[] }

/**
 * What became of one line. `written`: a write was planned. Every other reason wrote nothing:
 *   same           nothing new: the same state and words again
 *   kept_result    new words over a result he has not read: with the switch off they are left out
 *                  (as before); on, only when the words and the whole result do not fit on the card
 *   acked          he acknowledged its result: only a done line closes it (org/thread-known.ts lineMay)
 *   words_dropped  words that say nothing on their own (point elsewhere, or say his own words back)
 *   asks_him       words that ask him to decide: the status question names it (status-thread-asked.ts)
 *   waits_on_him   it waits on his decision: only a needs line changes its card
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
 *   nothing_to_read an answered or done line with no words of its own (none, or words that point elsewhere or only hold the work) for a
 *                  card it would leave with nothing to read (readablePlan): it keeps its state, told whatever the switch
 * Told, but written (toldReason): `kept_result` for a write that kept the card's state and left its
 * words off (`room`), and `picture_lost` for a line that moved the card's state with words that do not
 * fit above the node's own picture: its words went on alone, and that picture is no longer on the card.
 */
export const LINE_REASONS = ['written', 'same', 'kept_result', 'acked', 'words_dropped', 'asks_him', 'waits_on_him', 'he_wrote_since', 'closed', 'own_question', 'no_thread', 'restated', 'store_refused', 'yielded', 'picture_lost', 'answer_in_reply', 'nothing_to_read'] as const;
export type LineReason = typeof LINE_REASONS[number];
export type LineUnwrittenReason = Exclude<LineReason, 'written'>;
/** The reasons a reply's card line is told to its session when it carried new words (with the switch on; reply-card.ts writeCards). */
export const LINE_TOLD: ReadonlySet<LineReason> = new Set<LineReason>(['kept_result', 'acked', 'words_dropped', 'waits_on_him', 'store_refused', 'picture_lost', 'nothing_to_read']);
/** Of those, the ones told whatever threads_line_words_current says, as answer_in_reply is: a card left with nothing to read. */
export const LINE_TOLD_ALWAYS: ReadonlySet<LineReason> = new Set<LineReason>(['nothing_to_read']);
/**
 * The reasons after which the line's thread says what the line said: it was written (picture_lost
 * among them), it held it already (`same`), or the write kept the card's state with the words left
 * off (`kept_result`). Its turn's reply lists that thread (org/reply-card-end.ts acceptedLines); every
 * other reason wrote nothing the line stands for.
 */
export const LINE_STANDS: ReadonlySet<LineReason> = new Set<LineReason>(['written', 'same', 'kept_result', 'picture_lost']);

/** One line's outcome: its thread, why, whether it carried words the card does not say yet, and (store_refused) the store's reason. */
export interface LineOutcome { id: string; why: LineReason; news: boolean; store?: { code: string; text: string }; room?: number; lost?: true }
/** A line that wrote nothing, as the log rows name it (ids and reason names only: `store` the store's code). */
export interface LineUnwritten { thread: string; why: LineUnwrittenReason; store?: string }

/**
 * The plan of one line: a write, or none and why. Words that do not fit above the node's own picture
 * (review 2026-12-02): a write with `room` kept the card's state, its marks or close going on and its
 * words left off (told kept_result, with that room); a write with `lost` moved the state, its words on
 * the card alone (told picture_lost). A line that moves the state never loses its words.
 */
export type LinePlan = { patch: ThreadPatch; why: 'written'; room?: number; lost?: true } | { patch: null; why: LineUnwrittenReason; room?: number };

/** A line's outcome as the session is told it (LinePlan): written with `room` is kept_result, with `lost` picture_lost. Pure. */
export const toldReason = (o: Pick<LineOutcome, 'why' | 'room' | 'lost'>): LineReason =>
  (o.why !== 'written' ? o.why : o.lost ? 'picture_lost' : o.room !== undefined ? 'kept_result' : 'written');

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
  return outcomes.flatMap((o) => { const why = toldReason(o); return why === 'written' || why === 'same' ? [] : [{ thread: o.id, why, ...(o.store ? { store: o.store.code } : {}) }]; });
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

/**
 * A line's words as a card's summary, or undefined: words that only say the answer was given
 * elsewhere, or say his own message back, are no summary (org/thread-summary-content.ts; 2026-11-23,
 * a card that read only "the summary was given to you"). Every write of a line's words goes through
 * here: its summary, the close of his acknowledged request and its fallback, a new subject's first
 * post (the threads inspection, item 7: those three wrote the words unchecked). Pure.
 */
export function lineWords(t: Pick<OrgThread, 'messages'> | undefined, words: string | undefined): string | undefined {
  if (!words) return undefined;
  return summaryPointsElsewhere(words) || summaryRepeatsHim(words, (t?.messages ?? []).map((m) => m.text)) ? undefined : words;
}

/** The write one line makes on its thread at `now`, or null for none (lineOutcome says why). Pure but for the Done check's read. */
export function patchForLine(t: OrgThread, line: StatusThreadLine, taskId?: string, now: number = Date.now()): ThreadPatch | null {
  return lineOutcome(t, line, taskId, false, now).patch;
}

/**
 * The write one line makes on its thread, or none and why. A thread the node had said done on
 * (`doneAt`, org/thread-done-kind.ts) is the ordinary kind again after any other line: answered,
 * working or waiting, even one that writes nothing else (`line_done: false`). `taskId`: the node,
 * for the Done check's read of the line (org/done-has-result.ts doneReadKind). `now`: the write's time, which the
 * reopen window is judged at (the caller's clock, never a read of its own: tests and replays write at their own
 * time; tests/core/org/reopen-window-clock-guard.test.ts). Pure but for that read.
 */
export function lineOutcome(t: OrgThread, line: StatusThreadLine, taskId?: string, settled = false, now: number = Date.now()): LinePlan {
  // A thread Walnut closed by itself within the day (org/thread-closed-by.ts opensForLine) opens again
  // only for a line whose words the card does not say, and only when they go on it. A done line, no
  // words, or the card's own words again leave it closed, whatever the state (review r1: he answered
  // "ok thanks", Walnut settled it, and a bare working line opened it again); a latest line alone
  // still goes on (withReplyMarks), the card closed. Older: closed, as any other close.
  if (opensForLine(t, now)) {
    if (line.state === 'done' || !newWords(t, line.progress)) return { patch: null, why: 'same' };
    const { closed: _c, ...open } = t;
    // Its result was settled by his own word: the line's news replaces it (lineSummary keeps none).
    const p = lineOutcome(open, line, taskId, true, now);
    if (!p.patch) return p;
    const onCard = p.patch.reply !== undefined && p.patch.reply !== descriptionNow(t);
    return onCard ? { patch: { ...p.patch, reopen: true }, why: 'written' } : { patch: null, why: 'same' };
  }
  // threads_settle_seen_own: his "ok, thanks" on the answered card is his act, not a request (org/thread-settle.ts standsAfterAct).
  if ((line.state === 'working' || line.state === 'waiting') && standsAfterAct(t)) return { patch: null, why: 'same' };
  const plan = linePatch(t, line, taskId, settled);
  if (!t.doneAt || t.closed || line.state === 'done' || plan.patch?.close) return plan;
  return { patch: { ...(plan.patch ?? {}), line_done: false }, why: 'written' };
}

/**
 * A done line on his request is the finished kind (nothing for him to look at) only when nothing
 * says otherwise: the Done check did not read a result or a question for him in its words, and the
 * words (or, with none, the chat answer his card shows) hold no proof to open and ask him to check
 * nothing. Otherwise it is written as answered, as before. Pure but for the check's read.
 */
function doneNothingToSee(t: OrgThread, reply: string | undefined, taskId: string | undefined, card = reply): boolean {
  const read = taskId && reply ? doneReadKind(taskId, t.id, reply) : undefined;
  if (read === 'result' || read === 'asks') return false;
  // `card`: the summary as it will stand (a kept result under the words holds its proof too).
  const shown = card ?? t.reply ?? [...t.messages].reverse().find((m) => m.answer)?.answer?.text;
  return !doneHoldsResult(shown);
}

const none = (why: LineUnwrittenReason): LinePlan => ({ patch: null, why });
const wrote = (patch: ThreadPatch, room?: number, lost?: boolean): LinePlan => ({ patch, why: 'written', ...(room !== undefined ? { room } : {}), ...(lost ? { lost: true as const } : {}) });

function linePatch(t: OrgThread, line: StatusThreadLine, taskId?: string, settled = false): LinePlan {
  // A thread waiting on him stays his until he answers or the task settles it with thread_update:
  // no line moves it, whatever it says (it may have moved into needs since the question was asked).
  if (t.closed) return none('closed');
  if (t.state === 'needs') return none('waits_on_him');
  // The thread of the task's own question while it asks (ask_threads): a done would close the question
  // away; its report's ask settles it (the place comes off, and an untouched one closes by itself).
  if (line.state === 'done' && askQuestionStands(t)) return none('own_question');
  // Words that say nothing on their own leave the card as it was. The chat reply itself (`part`) is what he read already: it stands as it is.
  const reply = line.part ? line.progress : lineWords(t, line.progress);
  // He acknowledged its result (org/thread-known.ts ackHoldsResult; 2026-11-23, cards back "New
  // since you acknowledged" every turn): a done line closes it, his Acknowledge covering it, its
  // words on the closed card; any other line writes nothing (real news is the node's thread_update).
  if (ackHoldsResult(t)) return line.state === 'done' ? wrote({ close: 'acked', ...(reply ? { reply } : {}) }) : none('acked');
  // Words dropped: the state stays too, so a card never moves into his sight with an older summary
  // (review 2026-11-23); the next question asks for the line again.
  if (line.progress && !reply) return none('words_dropped');
  if (line.state === 'done') {
    // A subject the task opened itself ends closed; his own request is answered, and he closes it.
    if (nodeOpened(t)) return wrote({ close: 'dropped', ...(reply ? { reply } : {}) });
    // Its words above the node's own result, kept whole (lineSummary). Words that do not fit: on a card
    // already answered they are left off, the picture kept and the room told (its done mark still goes
    // on); a card it moves to answered gets them alone, as with the switch off, and the session is told
    // that picture is gone (review 2026-12-02: "the result is in" over a picture of work still going).
    const summed = line.part ? { patch: { reply } } : lineSummary(t, reply, settled);
    const lost = 'room' in summed && t.state !== 'answered';
    const room = 'room' in summed && !lost ? summed.room : undefined;
    const own = !('room' in summed) ? summed : lost ? { patch: { reply } as Pick<ThreadPatch, 'reply' | 'words_over'> } : { patch: {} as Pick<ThreadPatch, 'reply' | 'words_over'>, same: true as const };
    const card = own.same ? t.reply : own.patch.reply;
    // threads_close_settled: it is the finished kind, nothing for him to review (org/thread-done-kind.ts),
    // judged on the card as it will stand. A done that holds something for him is answered, and ends an earlier done mark.
    const kind = settleNow() && doneNothingToSee(t, reply, taskId, card);
    const mark = kind ? { line_done: true } : t.doneAt ? { line_done: false } : {};
    // The same words again: an unchanged done keeps its clock (the day counts from its newest answer).
    const nothing = room !== undefined ? ({ patch: null, why: 'kept_result', room } as const) : none('same');
    if (same(t, 'answered', card)) return kind && doneKind(t) ? nothing : Object.keys(mark).length ? wrote(mark, room) : nothing;
    return wrote({ state: 'answered', ...own.patch, ...mark }, room, lost);
  }
  let state = TARGET[line.state];
  // An answer he has not read yet keeps the thread in his sight (2026-10-31, the user: "I have not
  // even read it and it is put into wait"): it hides only once he has.
  // Not a card with nothing to read (one an older version left so): an interim line takes it out of his sight (review r1 of 2026-12-11, B M2).
  if (state !== 'answered' && t.state === 'answered' && hasThreadNews(t) && readableOn(t)) state = 'answered';
  // A thread the task parked itself stays parked (2026-11-22, a task that set pending four times
  // with thread_update: each status answer said "working" because its land was still queued, and
  // the 30-minute overdue clock nagged it five times). Both states are out of his sight, and a line
  // cannot tell "on it for him now" from "my own work runs", so it never undoes a pending it did
  // not set itself (lineState): his next message, a result (answered, done) or the task's own
  // thread_update moves it. A pending an earlier answer set moves as the answer says (the task took
  // the subject up again). Its words still go on, quietly, as pending.
  if (state === 'working' && t.state === 'pending' && !t.lineState) state = 'pending';
  // Progress words never go over a result he has not read (status-thread-card.ts); with
  // threads_line_words_current on they go ABOVE it, the result kept whole under them.
  // The chat reply itself is the description whole: never kept off nor composed above a result (org/reply-part.ts).
  const keeps = !line.part && keepsCardWords(t, state, TARGET[line.state]);
  if (keeps && reply && lineWordsCurrentNow()) return aboveResult(t, reply);
  // A line's words go above the node's own picture (lineSummary). Words that do not fit: a line that
  // keeps the card's state leaves them off, the picture kept and the room told; one that moves it
  // writes them alone, as with the switch off, and the session is told the picture is gone.
  const summed = line.part ? { patch: { reply } } : !keeps ? lineSummary(t, reply, settled) : undefined;
  const lost = !!summed && 'room' in summed && state !== t.state;
  const room = summed && 'room' in summed && !lost ? summed.room : undefined;
  const own = summed && !('room' in summed) ? summed : undefined;
  const words = keeps || room !== undefined ? undefined : own ? own.patch.reply : reply;
  if (same(t, state, words)) return room !== undefined ? { patch: null, why: 'kept_result', room } : none(keeps && newWords(t, reply) ? 'kept_result' : 'same');
  const patch: ThreadPatch = { state, ...(words ? { reply: words } : {}), ...(own?.patch.words_over ? { words_over: own.patch.words_over } : {}) };
  return lineMay(t, patch) ? wrote(patch, room, lost) : none('acked');
}

/**
 * The summary a line writes, with threads_line_words_current on (2026-12-02, production: an
 * answered line's 240 characters replaced the node's own summary of a turn before, its usage, what
 * was left and the path of its proof video; and a working line's words replaced a 2,219-byte picture
 * the op had written on a working card). Over a card that still holds (cardHolds) whose summary is
 * the node's own (ownResult: its thread_update or thread_create, or the result a line's words
 * already went above), the words go ABOVE it, kept whole as its earlier note with the mark
 * (`words_over`) that lets the next line replace only the words: on an answered card while he has
 * not read it (hasThreadNews), and on a working or waiting card always (out of his sight, it is the
 * picture a reader opens). Words the card says already are `same`, and no room for both is `room`.
 * Anywhere else (the switch off, a line's own summary, a message of his newer than the summary, a
 * result he has read, a card Walnut closed on his own word: `settled`) the words are the summary,
 * as before. Pure but for the switch.
 */
export function lineSummary(t: OrgThread, words: string | undefined, settled = false): { patch: Pick<ThreadPatch, 'reply' | 'words_over'>; same?: true } | { room: number } {
  if (!words) return { patch: {} };
  // Once he has read the result the result he knows may go, as before (review 2026-12-02: a long read result left every later line kept_result for good).
  const keepsPicture = t.state === 'answered' ? hasThreadNews(t) : t.state !== 'needs';
  if (settled || !lineWordsCurrentNow() || !keepsPicture || !cardHolds(t) || !ownResult(t)) return { patch: { reply: words } };
  if (flat(t.reply ?? '').includes(flat(withoutEarlier(words)))) return { patch: {}, same: true };
  const above = composeAbove(t, words);
  return 'room' in above ? above : { patch: above };
}

/**
 * The line's words above what he has not read: the result the last such write kept (`wordsOver`,
 * while it holds) or else ALL of the card's summary, its own earlier note included (earlierInline),
 * whole under one earlier note. Words that already hold it are written alone; a whole that does not
 * fit on the card is not written. Pure.
 */
function aboveResult(t: OrgThread, words: string): LinePlan {
  const above = composeAbove(t, words);
  // How many characters the words may take, for the telling (review r1: "write it whole" alone clipped the result).
  if ('room' in above) return { patch: null, why: 'kept_result', room: above.room };
  if (same(t, 'answered', above.reply)) return none('same');
  const patch: ThreadPatch = { state: 'answered', ...above };
  return lineMay(t, patch) ? wrote(patch) : none('acked');
}

/** The words above the card's result kept whole (aboveResult, lineSummary): the summary and its mark, or the room the words have. Pure. */
function composeAbove(t: OrgThread, words: string): { reply: string; words_over?: string } | { room: number } {
  const result = heldResult(t) ?? earlierInline(t.reply ?? '');
  const reply = withEarlierWhole(words, result, THREAD_REPLY_MAX);
  if (reply === null) return { room: earlierWholeRoom(words, result, THREAD_REPLY_MAX) };
  return { reply, ...(reply !== withoutEarlier(words) ? { words_over: result } : {}) };
}

/** The reasons a line that writes nothing else still writes its latest line on (threads_reply_is_card). */
const LATEST_ALONE: ReadonlySet<LineReason> = new Set<LineReason>(['same', 'kept_result', 'acked', 'words_dropped']);

/**
 * A line's plan with the switch on: its words marked as the chat reply itself when they are
 * (`reply_is`, so the store keeps them whole), and its latest line on the write, or alone when the
 * line writes nothing else and the latest line is new. Pure.
 */
function withReplyMarks(t: OrgThread, line: StatusThreadLine, plan: LinePlan): LinePlan {
  const latest = line.latest?.trim() && cutToWidth(line.latest) !== (t.latest ?? '') ? { latest: line.latest } : {};
  if (plan.patch) return { ...plan, patch: { ...plan.patch, ...(line.part && plan.patch.reply ? { reply_is: 'reply' as const } : {}), ...latest } };
  return latest.latest && LATEST_ALONE.has(plan.why) ? wrote(latest) : plan;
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
 * the write (A M1), after lineWords (words that only point elsewhere are none, B M1). A line with none
 * is not written (nothing_to_read, told). Words that ask him to decide never become an answered card's
 * description (review r2, minor 1: a status answer's words, or a card line's latest= alone, reach here
 * past the asks check on progress): that line goes the asks_him way. A card already answered and empty
 * stays as it is. An answered or done line whose words (its part, its summary) only hold the work
 * (org/thread-summary-content.ts onlyHoldsWork: "on it, will reply later") writes them nowhere: it is
 * judged as a line with no words but its latest line (2026-12-12, production). A reply's line whose
 * turn's words the answers job files under his message next (`filed`) is written as planned, unless
 * those words only hold the work. A line the Done check read as handing on or holding (`doneHeld`) holds,
 * whatever its words: the check's verdict wins (2026-12-12); such a close, or one under holding words, closes
 * nothing (nothing_to_read). Pure.
 */
export function readablePlan(t: OrgThread, line: Pick<StatusThreadLine, 'state' | 'progress' | 'latest' | 'part' | 'filed' | 'doneHeld'>, plan: LinePlan): LinePlan | 'nothing_to_read' | 'asks_him' {
  const holds = (w: string): boolean => !!line.doneHeld || onlyHoldsWork(w);
  const held = endsMatter(line.state) && !!plan.patch?.reply && holds(plan.patch.reply);
  // A close under holding words, or under words the Done check read `handed`, closes nothing: the work is not
  // done, so the card stays as it was and the session is told (nothing_to_read), as for an answered line (review r2 of the fix, M2).
  if (plan.patch?.close && endsMatter(line.state) && (held || !!line.doneHeld)) return 'nothing_to_read';
  const p = held ? withoutReply(plan.patch!) : plan.patch;
  if (p ? p.close || p.reply?.trim() : plan.why !== 'same') return plan;
  const after = { ...t, ...(p?.state ? { state: p.state } : {}) };
  const said = held ? line.latest : line.progress?.trim() || line.latest;
  const words = endsMatter(line.state) ? (line.part && !held ? line.progress : lineWords(t, said?.trim() || undefined)) : undefined;
  const verdict = answeredReadable(t, after, words);
  // Its words are the turn's reply, filed under his message by the answers job right after (line.filed).
  if ('refuse' in verdict) return line.filed && !held && !(line.part && !!line.progress && holds(line.progress)) ? plan : 'nothing_to_read';
  // Read `handed` by the Done check, the line marks nothing answered either: only what else it writes goes on (2026-12-12).
  if (!('fill' in verdict)) return held ? (line.doneHeld ? doneOff(t, plan, p!) : heldOff(t, plan, p!)) : plan;
  // A part is his chat reply itself, never judged as a summary (as the asks check on progress skips it).
  if ((!line.part || held) && asksHimNow(verdict.fill)) return 'asks_him';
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

/** A line the Done check read `handed`, its words and its state left off: what else it writes, or nothing to read (told). Pure. */
function doneOff(t: OrgThread, plan: LinePlan, rest: ThreadPatch): LinePlan | 'nothing_to_read' {
  // Every field but the state: it writes no state at all.
  const other = Object.fromEntries(Object.entries(rest).filter(([k]) => k !== 'state')) as ThreadPatch;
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
 * Its title asks him to decide or pick, while it waits on him no more (2026-11-24, the threads
 * inspection, item 8: "new task panel: three designs, please pick one" sat in his Done after the pick
 * shipped; a title was asked for only while a thread was untitled). The status question asks such a
 * thread for a title that names the subject as it stands. Pure.
 */
export function staleAskTitle(t: Pick<OrgThread, 'title' | 'titled' | 'state' | 'closed'>): boolean {
  return !!t.titled && !t.closed && t.state !== 'needs' && asksHimNow(t.title);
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
export interface ThreadWritesPlan { writes: OwnThreadWrite[]; opens: OwnThreadOpen[]; held: string[]; asked: string[]; restated: string[]; outcomes: LineOutcome[] }

/**
 * Each line as the write it makes on its thread as it is now (run under the store's lock): first a
 * title it was asked for, then the known mark of an answer he reacted to (Walnut's own check of
 * the timing still holds: threads-model.ts knownThrough), then the line. A done line on his own
 * request he reacted to, still answered, closes it as acknowledged (checkClose still decides).
 * Nothing is written to a thread that waits on him, is closed, or has words of his newer than the
 * question. `side`: the lines are the status question's (not his reply's card lines), so an answer
 * that says its list of cards again writes none of those words (`restated`, status-thread-card.ts).
 * Every line given comes back in `outcomes`, in order. `op`: the status answer's turn bound
 * (org/reply-card-op.ts answerBound): a thread the session's own op wrote in that turn takes no line,
 * a line that says what stands is `same` and any other `yielded` (a reply's card lines were held to it
 * by reply-card.ts cardLines already). Pure.
 */
export function planThreadWrites(file: ThreadsFile, lines: readonly StatusThreadLine[], opened: readonly StatusThreadNew[], marks: ThreadMarks = {}, side = false, op?: TurnBound, now: number = Date.now(), vouched: ReadonlySet<string> = new Set()): ThreadWritesPlan {
  const writes: OwnThreadWrite[] = [];
  // Lines that wrote nothing on a thread whose result he acknowledged (logged by applyThreadLines).
  const held: string[] = [];
  // Lines that asked him to decide, written nowhere (status-thread-asked.ts).
  const asked: string[] = [];
  const outcomes: LineOutcome[] = [];
  const open = (m: ThreadMark) => {
    const t = file.threads.find((x) => x.id === m.id);
    return t && !t.closed && t.state !== 'needs' && !movedSince(t, m.upTo) ? t : undefined;
  };
  const replyIsCard = replyIsCardNow();
  for (const m of marks.titles ?? []) {
    const t = open(m);
    // A titled thread is retitled only when its title still asks him what waits on him no more (staleAskTitle).
    // threads_reply_is_card: a session's subject is taken once, whatever it was (org/thread-latest-write.ts).
    if (t && m.title && (replyIsCard ? !t.titleTaken : !t.titled || (m.retitle && staleAskTitle(t)))) writes.push({ id: t.id, patch: { title: m.title } });
  }
  const seen = new Set((marks.seen ?? []).filter((m) => !!open(m) && !wroteSinceQuestion(file, m.hisAt)).map((m) => m.id));
  for (const id of seen) writes.push({ id, patch: { known: 'all' } });
  // threads_explicit_open: the status answer's words are written nowhere, neither the one line nor the
  // card's words: it moves a thread's state alone (stateOnlyLine). The reply's own lines (side false) write theirs.
  const stateOnly = side && explicitOpenNow();
  for (const said of lines) {
    const given = stateOnly ? stateOnlyLine(said) : said;
    const found = file.threads.find((x) => x.id === given.id);
    // threads_reply_is_card: a status answer's words are the latest line, never the description (org/reply-part.ts).
    const line = withDoneHeld(file.taskId, replyIsCard && side && found ? statusLineWords(given) : given);
    const note = (why: LineReason, room?: number, lost?: true) => outcomes.push({ id: line.id, why, news: newWords(found, line.progress), ...(room !== undefined ? { room } : {}), ...(lost ? { lost } : {}) });
    if (!found) { note('no_thread'); continue; }
    if (movedSince(found, line.upTo)) { note('he_wrote_since'); continue; }
    const t = found;
    // One turn writes a thread through one path: the op of the turn this answer is about stands.
    if (opWroteThisTurn(t, op)) { note(saysWhatStands(t, line.state, line.progress) ? 'same' : 'yielded'); continue; }
    if (replyIsCard && side && answerInReply(t, line)) { outcomes.push({ id: t.id, why: 'answer_in_reply', news: true }); continue; }
    if (!line.part && asksHimNow(line.progress)) { asked.push(t.id); note('asks_him'); continue; }
    // threads_settle_seen_own: a done line for his reaction on the card (reactedOnItsCard) closes it as answered (review r31 r1, m2);
    // a seen claim counts only once the seen check read his words as vouching for it (`vouched`: unseenClaims), never the raw mark (r2, m2).
    const reacted = reactedOnItsCard(t, seen.has(t.id) || !!line.seen, vouched.has(t.id), newWords(found, line.progress));
    const own = !t.closed && line.state === 'done' && !ackHoldsResult(t) && (seen.has(t.id) || reacted) && !wroteSinceQuestion(file, line.hisAt) && (t.state === 'answered' || reacted) && !nodeOpened(t);
    const words = line.part ? line.progress : lineWords(t, line.progress);
    const planned: LinePlan = own ? wrote({ close: 'acked', ...(t.state !== 'answered' ? { state: 'answered' as const } : {}), ...(words ? { reply: words } : {}) }) : lineOutcome(t, line, file.taskId, false, now);
    const plan = readablePlan(t, line, replyIsCard ? withReplyMarks(t, line, planned) : planned);
    if (plan === 'nothing_to_read') { outcomes.push({ id: t.id, why: 'nothing_to_read', news: true }); continue; }
    if (plan === 'asks_him') { asked.push(t.id); note('asks_him'); continue; }
    if (!plan.patch) {
      if (ackHoldsResult(t)) held.push(t.id);
      note(plan.why, plan.room);
      continue;
    }
    const patch = plan.patch;
    // A close its thread refuses (he pinned it, he wrote in it and has not reacted): answered, with
    // words that say something (a fallback with none keeps the card's summary). One whose result he
    // acknowledged keeps what he has (lineMay).
    const onCard = line.part ? { patch: { reply: words, reply_is: 'reply' as const } } : lineSummary(t, words);
    const back: ThreadPatch = { state: 'answered', ...('patch' in onCard ? onCard.patch : {}), ...(patch.latest !== undefined ? { latest: patch.latest } : {}) };
    // Words that do not fit above the node's picture get no fallback: a refused close is then
    // store_refused, told, never answered with its words silently left off (review 2026-12-02).
    // Nor one that would leave it answered with nothing to read: the store applies a line's writes as planned (threads-model.ts updateThread `line`).
    const readable = line.filed || !('refuse' in answeredReadable(t, { ...t, ...back }, back.reply));
    // A line the Done check read `handed` never falls back to answered with its words (review r2 of the fix, B1; it closes nothing in readablePlan).
    const fallback = patch.close && !line.doneHeld && !('room' in onCard) && !same(t, 'answered', back.reply) && lineMay(t, back) && readable ? back : undefined;
    const w: OwnThreadWrite = { id: t.id, patch, ...(fallback ? { fallback } : {}) };
    writes.push(w);
    note('written', plan.room, plan.lost);
  }
  // A new subject's words that ask him, or say nothing on their own, are not its first post either: it opens with its title (status-thread-asked.ts).
  // It keeps its line's state; answered, its words that read on their own are its description, and the
  // store opens it answered only with something to read (threads-store.ts writeOwnThreads).
  const opens = opened.map((n): OwnThreadOpen => {
    const words = n.progress && !asksHimNow(n.progress) ? lineWords(undefined, n.progress) : undefined;
    const state = TARGET[n.state];
    return { title: n.title, text: words ?? n.title, state, ...(state === 'answered' && words ? { reply: words } : {}) };
  });
  const kept = side ? withoutRestated(file.threads, writes) : { writes, restated: [] };
  // A line whose write the restated brake took off wrote nothing: said so.
  const left = new Set(kept.writes.filter((w) => lineWrite(w.patch)).map((w) => w.id));
  const out = kept.restated.length ? outcomes.map((o) => (o.why === 'written' && kept.restated.includes(o.id) && !left.has(o.id) ? { ...o, why: 'restated' as const } : o)) : outcomes;
  return { writes: kept.writes, opens, held, asked, restated: kept.restated, outcomes: out };
}
