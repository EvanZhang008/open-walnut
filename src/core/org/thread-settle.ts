/**
 * A thread with nothing left for him closes by itself (experiment threads_close_settled; 2026-11-30,
 * the user, paraphrased: a card whose question was answered in the chat hours ago, its summary saying
 * nothing is left, still waited for his Acknowledge; do not be afraid of closing these when there is
 * really nothing on the thread for him, do not overload him; for every node).
 *
 * The earlier rule stays true: an answer he never reacted to is not known (silence is not knowing),
 * and a card does not vanish while he chats elsewhere. This is the narrow case where there is no
 * doubt he saw the answer. A thread settles when ALL hold:
 *   1. nothing on it is unanswered or running: answered, every word of his has its answer, no reply
 *      of his on its way, no message waiting on the node's check of its join, every task it lists
 *      complete; not watched, snoozed or in Acknowledged (thread-ended.ts heldWhy);
 *   2. it holds no decision of his (needs, options, a letter, a Board choice, a task's ask);
 *   3. he reacted to every answer on it (reactedOnCard): his words on or about this card, his
 *      Acknowledge, a read mark, or a thanks the node's reply added nothing to. His message about something
 *      else reads nothing here, so an answer he has not reacted to, or a question under it, waits for him
 *      (2026-12-23: "On it, I will report back" and "Should I send it to her?" were closed by his next
 *      question on another subject). A summary is seen by his reaction after it alone;
 *   4. it is his own request: never a thread the node opened (thread_create, news, a mail).
 * Closed: the ordinary close, by Walnut (`agent`), `settled: 'chat'` for the closed row's reason
 * (web closed-reason.ts), its answers marked known in the same write. It reopens by his words: a
 * Follow up on it, or a message of his the session joins to its subject (settledByWalnut,
 * reopenSettled), and so does a session's line with something for him to read within a day of the
 * close (thread-closed-by.ts opensForLine: a state line with words, a decision); a thread put under
 * it never opens it, nor does a bare progress line. A thread he closed himself, or one dropped, stays closed.
 *
 * Pure but for the switch (thread-settle-run.ts runs it under the node's lock; threads-model.ts
 * updateThread lets a node's own close of such a thread through: thread-reaction-ratchet.test.ts).
 */
import { experimentCache } from '../experimental-cache.js';
import { awayAfterMs } from './away-after.js';
import { heldWhy } from './thread-ended.js';
import { asksQuestion } from './thread-question.js';
import { exchangesOf, heldOpen, onSummarySince, readAfter, seenFrom, summaryAt, summaryReadText, waitsForAnswer, threadReactionAt, uncheckedJoin, type ThreadExchange } from './thread-view.js';
import { actMarked, answerShareable, markSeen, ThreadError, type OrgThread, type ThreadMessage, type ThreadSettled, type ThreadsFile } from './threads-model.js';
import { doneDayPassed, proofsIn, setDoneKindRead } from './thread-done-kind.js';
import { closedByHim, reopened, settledByWalnut } from './thread-closed-by.js';
import { branchKeepsParentNow } from './thread-layers-switch.js';
import { hasOpenSubCard, openSubCards, withOpenSubCards } from './thread-layers-view.js';
import type { SettleOpts } from './thread-settle-types.js';
export type { SettleTask, ThreadExtras, SettleOpts } from './thread-settle-types.js';

const flag = experimentCache('threads_close_settled');
/** The switch as last read (sync, for the model's close check); `settleOn` reads the config now. */
export const settleNow = flag.now;
export const settleOn = flag.on;
export const setSettle = flag.set;
// The finished kind of thread follows the same switch on the server (thread-done-kind.ts); its look is the web's.
setDoneKindRead(() => ({ counts: flag.now(), group: false }));

/** A summary written this soon after the reply to his act was written in that same turn (its card line, or the status answer right after). */
export const SUMMARY_TURN_MS = 2 * 60_000;

/** Why a thread stays open, one per condition, for the log and the count. */
export const SETTLE_STAYS = [
  'closed', 'node_opened', 'needs', 'not_answered', 'watched', 'acknowledged', 'decision', 'unanswered', 'running',
  'shared_answer', 'proof_unseen', 'not_seen_on_card',
] as const;
export type SettleStay = typeof SETTLE_STAYS[number];
/**
 * The stays that only say what he read is not plainly this thread's answer (answerUnseen). They keep
 * a close that rests on him having seen the answer; a close that rests on nothing he saw may pass them.
 */
export const UNSEEN_STAYS: ReadonlySet<SettleStay> = new Set<SettleStay>(['shared_answer', 'proof_unseen']);

export type SettleVerdict = { closes: true; seenAt: string } | { closes: false; why: SettleStay };

/** A message he typed into the node's chat (or its Follow up there): sent to a node session, never a card reply above or a letter's note. */
function typedInChat(m: ThreadMessage): boolean {
  return (m.via === 'chat' || m.via === 'follow-up') && !!m.sid && !m.delivery;
}

/** Every message he typed into this node's chat, any thread, oldest first. */
function hisChatMessages(file: ThreadsFile, upTo?: string): ThreadMessage[] {
  return file.threads.flatMap((t) => t.messages.filter((m) => typedInChat(m) && (!upTo || m.at <= upTo))).sort((a, b) => a.at.localeCompare(b.at));
}

/** How recent a message of his with no answer yet must be to count as a turn still running. */
export const OPEN_WORD_MS = 60 * 60_000;

/**
 * For a sweep (start, switch): his words count only up to just before his first chat message of the
 * last OPEN_WORD_MS still waiting for its answer. That message belongs to a turn still running, whose
 * reply may join it to one of these threads; the turn's own end settles them after it. Undefined when
 * none waits. Pure.
 */
export function beforeHisOpenWord(file: ThreadsFile, now: number): string | undefined {
  // A message on holding words still waits for its answer too (threads_reply_is_card, heldOpen).
  const waits = new Set(file.threads.flatMap((t) => t.messages.filter((m) => waitsForAnswer(t, m)).map((m) => m.id)));
  const first = hisChatMessages(file).find((m) => waits.has(m.id) && now - Date.parse(m.at) < OPEN_WORD_MS);
  return first ? new Date(Date.parse(first.at) - 1).toISOString() : undefined;
}

/** He was in the chat when `at` came: a message he typed there within the away time before it. */
function presentAt(his: readonly ThreadMessage[], at: string, awayMs: number): boolean {
  const t = Date.parse(at);
  return his.some((h) => h.at <= at && t - Date.parse(h.at) < awayMs);
}

/** Marks a reply may close on after its last words: emphasis, quotes, brackets. */
const TRAILING_MARKS = /[\s*_`'"\u201d\u2019)\]\uff09\u300d]+$/;

/**
 * The answer ends by asking him something: its last sentence is a question (thread-question.ts
 * asksQuestion), ending in a question mark. A question word inside a statement ("what changed is
 * ...", common in Chinese) is no question to him.
 */
function endsAsking(text: string): boolean {
  const tail = text.replace(TRAILING_MARKS, '');
  if (!/[?\uff1f]$/.test(tail)) return false;
  const last = tail.split(/(?<=[.!\u3002\uff01\n])/).pop() ?? tail;
  return asksQuestion(last);
}

/**
 * The card asks him something: its summary or its newest answer ends on a question (endsAsking). Asked only when his
 * thanks on it is filed (threads-model.ts actOnAnswered): a thanks to a question answers it, so the node gets its turn. Pure.
 */
export function cardAsksHim(t: Pick<OrgThread, 'reply' | 'messages'>): boolean {
  const newest = [...t.messages].reverse().find((m) => m.answer)?.answer;
  return endsAsking(t.reply ?? '') || (!!newest && endsAsking(newest.text));
}

/**
 * What on `t` still waits on him, or null: the ONE check every close Walnut makes by itself asks
 * (the settled rule, a done thread's day; tests/core/org/thread-settle-ratchet.test.ts). He watches
 * or snoozed it, it is in Acknowledged, it holds a decision (a letter, an ask, a Board choice, one
 * asked in a task: `extras`), a word or reply of his is open, a task it lists still runs or asks
 * him, an open sub-card hangs under it (threads_branch_keeps_parent), or what he read is not plainly
 * its answer (answerUnseen). Pure but for that switch.
 */
export function waitsOnHim(stored: OrgThread, file: ThreadsFile, opts: Pick<SettleOpts, 'now' | 'tasks' | 'extras' | 'openBelow'>): SettleStay | null {
  const x = opts.extras?.get(stored.id);
  const t = x ? { ...stored, ...x } as OrgThread : stored;
  if (t.state === 'needs' || t.options?.length) return 'needs';
  const held = heldWhy(t, opts.now);
  if (held === 'watch') return 'watched';
  if (held === 'acknowledged') return 'acknowledged';
  if (held === 'letter' || held === 'ask' || held === 'choice' || x?.askedIn) return 'decision';
  // A question of his on holding words is owed whatever the state (threads_reply_is_card, heldOpen): never settled.
  // Holding words under his act (actMarked) owe him nothing (QA r31). His act with
  // no reply yet (still queued, or its turn running) holds the card out of every settle pass while that turn
  // may still run (OPEN_WORD_MS): its reply must not land on a card closed under it (review r31 r1, M2).
  if (held || t.messages.some((m) => uncheckedJoin(m, opts.now) || (heldOpen(t, m) && !actMarked(m)) || actAwaitsReply(m, opts.now))) return 'unanswered';
  const linked = (t.tasks ?? []).filter((id) => id !== file.taskId);
  if (opts.tasks && linked.some((id) => { const k = opts.tasks!.get(id); return k?.phase !== 'COMPLETE' || k.user_status?.state === 'needs'; })) return 'running';
  // threads_branch_keeps_parent: a matter card with an open sub-card under it stays while that work
  // runs (2026-12-12, r27: a card a session's sub-card opened again was settled in the same turn end;
  // review r27 M1: the day clock closed it too).
  if (branchKeepsParentNow() && (opts.openBelow ? opts.openBelow.has(t.id) : hasOpenSubCard(file.threads, t.id))) return 'running';
  return answerUnseen(t, file);
}

/** Same answer: the same time and words (one chat reply Walnut filed under several of his messages). */
const sameAnswer = (a: { at: string; text: string }, b: { at: string; text: string }): boolean => a.at === b.at && a.text.trim() === b.text.trim();

/**
 * What he read is not plainly this thread's answer (2026-11-30, read on his data: three short
 * questions seconds apart, three threads, ONE chat reply filed under all three that answered none,
 * the answers only in the cards' summaries written at the turn end):
 *   shared_answer  an answer of it he has not reacted to is also filed under a message of his in
 *                  another thread of the node: the rule cannot tell which of them it answered;
 *   proof_unseen   its summary, unread, names a proof (a link or a path) no answer on it shows: he
 *                  never saw that proof in the chat.
 * Asked by waitsOnHim, so every close Walnut makes by itself asks it. Pure.
 */
function answerUnseen(t: OrgThread, file: ThreadsFile): SettleStay | null {
  const open = exchangesOf(t).filter((x) => x.answer && !x.known).map((x) => x.answer!);
  if (open.length) {
    // The record of a thread merged into this one, or one moved out, holds the same messages: not another subject.
    const others = file.threads.filter((o) => o.id !== t.id && !o.mergedInto && !o.movedTo && !(t.was ?? []).includes(o.id));
    // A reply's part is its own thread's words: never shared (threads-model.ts answerShareable).
    if (others.some((o) => o.messages.some((m) => answerShareable(m.answer) && open.some((a) => answerShareable(a) && sameAnswer(a, m.answer!))))) return 'shared_answer';
  }
  const s = summaryAt(t);
  const unread = !!s && !!t.reply?.trim() && !readAfter({ at: s, text: summaryReadText(t) }, onSummarySince(t, threadReactionAt(t))) && !(t.known?.by === 'human' && !!s && onSummarySince(t, t.known.at) >= s);
  if (unread) {
    const shown = t.messages.map((m) => m.answer?.text ?? '').join('\n');
    if (proofsIn(t.reply).some((p) => !shown.includes(p))) return 'proof_unseen';
  }
  return null;
}

/**
 * He reacted to this card's answer: the exchange reads as known on the card itself (thread-view.ts
 * exchangesOf `known`: a later word of his filed on this card that reads what came before it, a read
 * mark, his Acknowledge, or the node's seen mark, which the Threads rules give only where he reacted to
 * the answer in his own words: thread-rules.ts CARD_SEEN). The ONE
 * check by which a close Walnut makes by itself on his having seen an answer asks whether he did
 * (tests/core/org/settle-seen-own-guard.test.ts). An exchange of his act alone reads so too where the
 * node's reply under it holds nothing new for him (actAnswered; `present`: he was there when it came). Pure.
 */
export function reactedOnCard(x: Pick<ThreadExchange<ThreadMessage>, 'known' | 'messages' | 'answer'>, present = false): boolean {
  return x.known || actAnswered(x, present);
}

/**
 * Every message of the exchange is his act on the card (ThreadMessage.act,
 * decided once when it was filed: threads-model.ts actOnAnswered; read here only by actMarked). The
 * answers before his act are known by it (recordReaction). Pure.
 */
export function actsOnly(x: Pick<ThreadExchange<ThreadMessage>, 'messages'>): boolean {
  return x.messages.length > 0 && x.messages.every(actMarked);
}

/** His act `m` has no reply yet and its turn may still run (OPEN_WORD_MS, as beforeHisOpenWord reads a turn). Pure. */
function actAwaitsReply(m: ThreadMessage, now: number): boolean {
  return actMarked(m) && !m.answer && now - Date.parse(m.at) < OPEN_WORD_MS;
}

/**
 * The exchange is his act alone (actsOnly) and the node's reply under it holds nothing new for him
 * (2026-12-13, QA r31: each reaction of his made a new answer to react to): no reply, or one a done,
 * working or waiting line filed, or a whole reply the Done check read as no result (ThreadAnswer.forAct,
 * reply-part-answers.ts, act-reply-read.ts), in the act's own session,
 * while he was there (`present`). An answered line with words, a whole reply, a letter's or another
 * session's reply, or one written while he was away is read as any answer (review r31 r1, B3). Pure.
 */
function actAnswered(x: Pick<ThreadExchange<ThreadMessage>, 'messages' | 'answer'>, present: boolean): boolean {
  if (!actsOnly(x)) return false;
  const a = x.answer;
  if (!a) return true;
  const m = x.messages[x.messages.length - 1]!;
  return !!a.forAct && a.from !== 'letter' && !a.judged && a.at >= m.at && !!a.sid && a.sid === m.sid && present;
}

/**
 * `t` is answered and its newest exchange is his act on it (actsOnly): a working or waiting line the
 * node writes for that act moves nothing (status-thread-line.ts lineOutcome; QA r31). Pure.
 */
export function standsAfterAct(t: OrgThread): boolean {
  if (t.state !== 'answered') return false;
  const ex = exchangesOf(t);
  return ex.length > 1 && actsOnly(ex[ex.length - 1]!);
}

/**
 * His reaction filed on card `t` came after an answer it read (the answer before it known by it), and
 * nothing but the node's reply to it is on it since: his act (actsOnly). A seen mark alone is no such
 * reaction: a short new request of his read as a plain ok, and closing on it hid the result he asked
 * for (review r31 r3, Md1). A done line for it may close the card as an answered card's would
 * (status-thread-line.ts planThreadWrites `own`; QA r31). A new request of his is not (review r31 r1, m1). Pure.
 */
export function reactedOnItsCard(t: OrgThread): boolean {
  const r = reactionOnItsCard(t);
  return !!r && actsOnly(r.last);
}

/**
 * The shape reactedOnItsCard reads: `t` working or answered, its newest exchange words of his (`last`) after an answer
 * they made known (`before`). Pure.
 */
export function reactionOnItsCard(t: OrgThread): { before: ThreadExchange<ThreadMessage>; last: ThreadExchange<ThreadMessage> } | null {
  if (t.state !== 'working' && t.state !== 'answered') return null;
  const ex = exchangesOf(t);
  const before = ex[ex.length - 2];
  const last = ex[ex.length - 1];
  return before?.answer && before.known && last?.messages.length ? { before, last } : null;
}

/** Whether `t` settles now, and if not the first condition that keeps it. Pure. */
export function settleVerdict(t: OrgThread, file: ThreadsFile, opts: SettleOpts): SettleVerdict {
  const stay = (why: SettleStay): SettleVerdict => ({ closes: false, why });
  if (t.closed || t.movedTo || t.mergedInto) return stay('closed');
  // 4. His own request.
  if (t.opener || !t.messages.length) return stay('node_opened');
  // 1. Nothing unanswered or running; 2. no decision.
  if (t.state === 'needs' || t.options?.length) return stay('needs');
  if (t.state !== 'answered') return stay('not_answered');
  const waits = waitsOnHim(t, file, opts);
  if (waits) return stay(waits);
  // 3. He reacted to every answer on it (reactedOnCard), never merely wrote about something else.
  const his = hisChatMessages(file, opts.upTo);
  const awayMs = opts.awayMs ?? awayAfterMs();
  const exchanges = exchangesOf(t);
  // His act's reply counts only while he was there (actAnswered): his act itself says he was.
  if (exchanges.some((x) => x.answer && !reactedOnCard(x, presentAt([...his, ...x.messages], seenFrom(x.answer), awayMs)))) return stay('not_seen_on_card');
  // A summary he has not read: seen by his reaction after it, a known mark written on it since (his, or the
  // node's seen mark on his words about it), or as the words a line wrote in reply to his act (forAct), in that same turn.
  const s = summaryAt(t);
  // Neither counts from before a merge brought the summary here (onSummarySince).
  const read = onSummarySince(t, threadReactionAt(t));
  const knownAt = onSummarySince(t, t.known?.at);
  if (s && t.reply?.trim() && !readAfter({ at: s, text: summaryReadText(t) }, read) && !(knownAt && knownAt >= s)) {
    const actTurn = exchanges.some((x) => actsOnly(x) && !!x.answer?.forAct && s >= x.messages[0].at && Date.parse(s) - Date.parse(x.answer.at) <= SUMMARY_TURN_MS);
    if (!actTurn) return stay('not_seen_on_card');
  }
  return { closes: true, seenAt: [read ?? '', knownAt].sort().pop() || new Date(opts.now).toISOString() };
}

/** `t` closed as settled at `at`: by Walnut, its reason on the row (`why`), every answer marked known. Pure. */
export function settledThread(t: OrgThread, seenAt: string, at: string, why: ThreadSettled = 'chat'): OrgThread {
  const { snoozed: _s, options: _o, ...rest } = markSeen(t, seenAt, 'agent', at);
  return { ...rest, updatedAt: at, by: 'agent', closed: { how: 'acked', at, by: 'agent', settled: why } };
}

/** `opts` for a pass over every thread of `file`: what is asked of its tree is read once. */
const passOver = <O extends object>(file: ThreadsFile, opts: O): O & Pick<SettleOpts, 'openBelow'> => (branchKeepsParentNow() ? { ...opts, openBelow: withOpenSubCards(file.threads) } : opts);

/**
 * Every done thread of `file` (thread-done-kind.ts) a day after its newest answer, he having done
 * nothing: closed, "Done, a day passed". One he watches or snoozed, or one that holds anything of
 * his (thread-ended.ts heldWhy), stays. Pure.
 */
export function doneDayFile(file: ThreadsFile, opts: Pick<SettleOpts, 'now' | 'tasks' | 'extras'>): { file: ThreadsFile; closed: string[] } {
  const now = opts.now;
  const at = new Date(now).toISOString();
  const closed: string[] = [];
  const pass = passOver(file, opts);
  const threads = file.threads.map((t) => {
    if (t.opener || t.movedTo || !doneDayPassed(t, now) || waitsOnHim(t, file, pass)) return t;
    closed.push(t.id);
    return settledThread(t, at, at, 'day');
  });
  return closed.length ? { file: { ...file, threads }, closed } : { file, closed };
}

/** Every thread of `file` that settles now but those in `except` (the ones that took a message or a join in the turn just ended), closed. Pure. */
export function settleFile(file: ThreadsFile, opts: SettleOpts & { except?: ReadonlySet<string> }): { file: ThreadsFile; closed: string[] } {
  const at = new Date(opts.now).toISOString();
  const closed: string[] = [];
  const pass = passOver(file, opts);
  const threads = file.threads.map((t) => {
    if (opts.except?.has(t.id)) return t;
    const v = settleVerdict(t, file, pass);
    if (!v.closes) return t;
    closed.push(t.id);
    return settledThread(t, v.seenAt, at);
  });
  return closed.length ? { file: { ...file, threads }, closed } : { file, closed };
}

/**
 * A node's own close (`close: acked`, a done line) of `t` is let through without his reaction when
 * the thread settles by this rule, with the switch on. Pure but for the switch.
 */
export function closeSettles(file: ThreadsFile, t: OrgThread, at: string): boolean {
  return settleNow() && settleVerdict(t, file, { now: Date.parse(at) }).closes;
}

/**
 * A node's close of `t` that its check refused (not_reacted) while an open sub-card hangs under it,
 * with threads_branch_keeps_parent on: the refusal names that sub-card, the reason the settled rule
 * did not let the close through (review r27 M4). Any other error as it is. Pure but for the switch.
 */
export function namingOpenSubCards(file: Pick<ThreadsFile, 'threads'>, t: Pick<OrgThread, 'id'>, err: unknown): unknown {
  if (!(err instanceof ThreadError) || err.code !== 'not_reacted' || !branchKeepsParentNow()) return err;
  const open = openSubCards(file.threads, t.id);
  if (!open.length) return err;
  const named = open.map((id) => `${id} ${JSON.stringify(file.threads.find((x) => x.id === id)?.title ?? '')}`).join(', ');
  return new ThreadError(err.code, err.status, `${err.message} Also, ${t.id} has an open sub-card under it (${named}): a card with open work under it never closes without his reaction while that work runs. Finish or close the sub-card first.`);
}

/** Closed by Walnut as settled (this rule, or the day clock of a done thread): his words may open it again. The one rule of who closed a thread: thread-closed-by.ts. */
export { settledByWalnut } from './thread-closed-by.js';

/**
 * `t` open again for his message that a session joins to its subject: its close and the close's
 * reason go, its messages and known marks stay; the join's own rules then give it its state (his
 * words make it the node's turn). Throws for a thread Walnut did not close as settled: one he
 * closed or acknowledged, one dropped, moved or merged stays closed. Pure.
 */
export function reopenSettled(t: OrgThread, at: string): OrgThread {
  if (!settledByWalnut(t)) throw new ThreadError('thread_closed', 409, `Thread ${t.id} is closed${closedByHim(t) ? ': the user closed it himself' : ''}: only a thread Walnut closed as settled opens again for his words.`);
  return reopened(t, at);
}
