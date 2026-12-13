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
 *   2. it asks him nothing: no decision (needs, options, a letter, a Board choice, a task's ask), and
 *      neither its summary nor its newest answer asks him (thread-summary-content.ts asksHimNow, the
 *      check status lines are held to; thread-question.ts asksQuestion on its last sentence, when
 *      that ends in a question mark);
 *   3. he saw every answer on it not already known: each is the chat reply to his own message in
 *      this thread, read from that node's chat (thread-answers.ts: the reply run right after his row,
 *      so the turn his message started; never a letter's, never one the answered check picked), given
 *      while he was there (within the away time of a message he typed there, user-away.ts), and he
 *      wrote again in that same chat after he could read it. A summary is seen only when it was
 *      written in that same turn (SUMMARY_TURN_MS of such an answer) and he wrote after it; one
 *      written later (a thread_update, a line of a turn he did not start, a team's result) is not;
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
import { replyIsCardNow } from './reply-is-card-switch.js';
import { awayAfterMs } from './away-after.js';
import { heldWhy, type EndedTask } from './thread-ended.js';
import { asksHimNow } from './thread-summary-content.js';
import { asksQuestion } from './thread-question.js';
import { exchangesOf, heldOpen, readAfter, seenFrom, summaryAt, summaryReadText, waitsForAnswer, threadReactionAt, uncheckedJoin, type ThreadExchange, type ViewThread } from './thread-view.js';
import type { Task } from '../types.js';
import { actMarked, answerShareable, markSeen, ThreadError, type OrgThread, type ThreadMessage, type ThreadSettled, type ThreadsFile } from './threads-model.js';
import { doneDayPassed, proofsIn, setDoneKindRead } from './thread-done-kind.js';
import { wordsOverOrigin } from './thread-words-over.js';
import { closedByHim, reopened, settledByWalnut } from './thread-closed-by.js';
import { branchKeepsParentNow } from './thread-layers-switch.js';
import { hasOpenSubCard, openSubCards } from './thread-layers-view.js';
// threads_settle_seen_own: rule 3 reads only his words on or about the card.
import { settleSeenOwnNow } from './settle-seen-switch.js';

const flag = experimentCache('threads_close_settled');
/** The switch as last read (sync, for the model's close check); `settleOn` reads the config now. */
export const settleNow = flag.now;
export const settleOn = flag.on;
export const setSettle = flag.set;
// The finished kind of thread follows the same switch on the server (thread-done-kind.ts); its look is the web's.
setDoneKindRead(() => ({ counts: flag.now(), group: false }));
export { settleSeenOwnNow, settleSeenOwnOn, setSettleSeenOwn } from './settle-seen-switch.js';

/** A summary written this soon after a seen chat answer was written in that same turn (its card line, or the status answer right after). */
export const SUMMARY_TURN_MS = 2 * 60_000;

/** Why a thread stays open, one per condition, for the log and the count. */
export const SETTLE_STAYS = [
  'closed', 'node_opened', 'needs', 'not_answered', 'watched', 'acknowledged', 'decision', 'unanswered', 'running',
  'asks', 'not_chat', 'judged', 'away', 'not_seen_since', 'summary_later', 'shared_answer', 'proof_unseen',
  'not_seen_on_card',
] as const;
export type SettleStay = typeof SETTLE_STAYS[number];
/**
 * The stays that only say what he read is not plainly this thread's answer (answerUnseen). They keep
 * a close that rests on him having seen the answer; a close that rests on nothing he saw may pass them.
 */
export const UNSEEN_STAYS: ReadonlySet<SettleStay> = new Set<SettleStay>(['shared_answer', 'proof_unseen']);

export type SettleVerdict = { closes: true; seenAt: string } | { closes: false; why: SettleStay };

/** A linked task as the rule reads it: not complete, or asking him, keeps the thread. */
export type SettleTask = EndedTask & Partial<Pick<Task, 'user_status'>>;
/** What the node's view adds to a stored thread (threads-store.ts nodeView): a decision asked in a task, the node's own ask on it. */
export type ThreadExtras = Pick<ViewThread, 'askedIn'> & { heldAsk?: unknown };

export interface SettleOpts {
  now: number;
  /** The tasks by id: a listed task not complete, or asking him, keeps it open. Absent: not checked. */
  tasks?: ReadonlyMap<string, SettleTask>;
  /** Per thread id, what the node's view adds (nodeView): read with the stored thread. */
  extras?: ReadonlyMap<string, ThreadExtras>;
  awayMs?: number;
  /**
   * Only his messages up to this time count (the end of the turn being settled): a message he sent
   * after it belongs to the next turn, which settles at its own end, after its reply joined it.
   */
  upTo?: string;
  /**
   * threads_reply_is_card in force (reply-is-card-switch.ts replyIsCardNow, read by the caller): only
   * words typed in the chat's own composer count as typed in that chat (typedInChat).
   */
  replyIsCard?: boolean;
}

/**
 * A message he typed into the node's chat (or its Follow up there): sent to a node session, never a
 * card reply above or a letter's note. With threads_reply_is_card in force (`composerOnly`), only the
 * chat's own composer (`via: 'chat'`): a card's Follow up proves he saw that card, not the chat, so
 * the answers he asked from cards wait for his Acknowledge (2026-12-03: every follow-up's answer is
 * read, and the next Follow up to the same session closed the card with all of them marked known).
 */
function typedInChat(m: ThreadMessage, composerOnly = false): boolean {
  return (m.via === 'chat' || (!composerOnly && m.via === 'follow-up')) && !!m.sid && !m.delivery;
}

/** Every message he typed into this node's chat, any thread, oldest first. */
function hisChatMessages(file: ThreadsFile, upTo?: string, composerOnly = false): ThreadMessage[] {
  return file.threads.flatMap((t) => t.messages.filter((m) => typedInChat(m, composerOnly) && (!upTo || m.at <= upTo))).sort((a, b) => a.at.localeCompare(b.at));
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

/** The first message he typed in session `sid` after he could read `word`, or null. */
function wroteAfter(his: readonly ThreadMessage[], sid: string, word: { at: string; text?: string }): string | null {
  return his.find((h) => h.sid === sid && readAfter(word, h.at))?.at ?? null;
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
 * The card asks him something: its summary, or its newest answer (asksHimNow, or its last sentence a
 * question: endsAsking). The ONE ask check of the settled rule (rule 2, settleVerdict) and of his act
 * on an answered card (threads-model.ts actOnAnswered: his thanks to a question answers it). Pure.
 */
export function cardAsksHim(t: Pick<OrgThread, 'reply' | 'messages'>): boolean {
  const newest = [...t.messages].reverse().find((m) => m.answer)?.answer;
  return asksHimNow(t.reply) || (!!newest && answerAsksHim(newest.text));
}

/** One answer's words ask him something (asksHimNow, or its last sentence a question: endsAsking). Pure. */
export function answerAsksHim(text: string): boolean {
  return asksHimNow(text) || endsAsking(text);
}

/**
 * What on `t` still waits on him, or null: the ONE check every close Walnut makes by itself asks
 * (the settled rule, a done thread's day; tests/core/org/thread-settle-ratchet.test.ts). He watches
 * or snoozed it, it is in Acknowledged, it holds a decision (a letter, an ask, a Board choice, one
 * asked in a task: `extras`), a word or reply of his is open, a task it lists still runs or asks
 * him, an open sub-card hangs under it (threads_branch_keeps_parent), or what he read is not plainly
 * its answer (answerUnseen). Pure but for that switch.
 */
export function waitsOnHim(stored: OrgThread, file: ThreadsFile, opts: Pick<SettleOpts, 'now' | 'tasks' | 'extras'>): SettleStay | null {
  const x = opts.extras?.get(stored.id);
  const t = x ? { ...stored, ...x } as OrgThread : stored;
  if (t.state === 'needs' || t.options?.length) return 'needs';
  const held = heldWhy(t, opts.now);
  if (held === 'watch') return 'watched';
  if (held === 'acknowledged') return 'acknowledged';
  if (held === 'letter' || held === 'ask' || held === 'choice' || x?.askedIn) return 'decision';
  // A question of his on holding words is owed whatever the state (threads_reply_is_card, heldOpen): never settled.
  // threads_settle_seen_own: holding words under his act (actMarked) owe him nothing (QA r31). His act with
  // no reply yet (still queued, or its turn running) holds the card out of every settle pass while that turn
  // may still run (OPEN_WORD_MS): its reply must not land on a card closed under it (review r31 r1, M2).
  if (held || t.messages.some((m) => uncheckedJoin(m, opts.now) || (heldOpen(t, m) && !actMarked(m)) || actAwaitsReply(m, opts.now))) return 'unanswered';
  const linked = (t.tasks ?? []).filter((id) => id !== file.taskId);
  if (opts.tasks && linked.some((id) => { const k = opts.tasks!.get(id); return k?.phase !== 'COMPLETE' || k.user_status?.state === 'needs'; })) return 'running';
  // threads_branch_keeps_parent: a matter card with an open sub-card under it stays while that work
  // runs (2026-12-12, r27: a card a session's sub-card opened again was settled in the same turn end;
  // review r27 M1: the day clock closed it too).
  if (branchKeepsParentNow() && hasOpenSubCard(file.threads, t.id)) return 'running';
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
  const unread = !!s && !!t.reply?.trim() && !readAfter({ at: s, text: summaryReadText(t) }, threadReactionAt(t)) && !(t.known?.by === 'human' && !!t.known.at && t.known.at >= s);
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
 * the answer in his own words: thread-rules.ts CARD_SEEN, checked by thread-seen-check.ts). The ONE
 * check by which a close Walnut makes by itself on his having seen an answer asks whether he did
 * (tests/core/org/settle-seen-own-guard.test.ts). With threads_settle_seen_own off, a later word of his
 * anywhere in that chat counts as well (settleVerdict), as before. With it on, an exchange of his act
 * alone reads so too where the node's reply under it holds nothing new for him (actAnswered; `present`:
 * he was there when it came). Pure but for the switch.
 */
export function reactedOnCard(x: Pick<ThreadExchange<ThreadMessage>, 'known' | 'messages' | 'answer'>, present = false): boolean {
  return x.known || actAnswered(x, present);
}

/**
 * threads_settle_seen_own: every message of the exchange is his act on the card (ThreadMessage.act,
 * decided once when it was filed: threads-model.ts actOnAnswered; read here only by actMarked). The
 * answers before his act are known by it (recordReaction). Pure but for the switch.
 */
export function actsOnly(x: Pick<ThreadExchange<ThreadMessage>, 'messages'>): boolean {
  return x.messages.length > 0 && x.messages.every(actMarked);
}

/** His act `m` has no reply yet and its turn may still run (OPEN_WORD_MS, as beforeHisOpenWord reads a turn). Pure but for the switch. */
function actAwaitsReply(m: ThreadMessage, now: number): boolean {
  return actMarked(m) && !m.answer && now - Date.parse(m.at) < OPEN_WORD_MS;
}

/**
 * The exchange is his act alone (actsOnly) and the node's reply under it holds nothing new for him
 * (2026-12-13, QA r31: each reaction of his made a new answer to react to): no reply, or one a done,
 * working or waiting line filed, or a whole reply the Done check read as no result (ThreadAnswer.forAct,
 * reply-part-answers.ts, act-reply-read.ts), in the act's own session,
 * while he was there (`present`). An answered line with words, a whole reply, a letter's or another
 * session's reply, or one written while he was away is read as any answer (review r31 r1, B3). Pure but for the switch.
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
 * node writes for that act moves nothing (status-thread-line.ts lineOutcome; QA r31). Pure but for the switch.
 */
export function standsAfterAct(t: OrgThread): boolean {
  if (t.state !== 'answered' || !settleSeenOwnNow()) return false;
  const ex = exchangesOf(t);
  return ex.length > 1 && actsOnly(ex[ex.length - 1]!);
}

/**
 * His reaction filed on card `t` came after an answer it read (the answer before it known by it), and
 * nothing but the node's reply to it is on it since: his act (actsOnly), or his words the line's seen
 * mark names (`seenClaimed`: only a claim the seen check read his words as vouching for, before the
 * write lands, status-threads.ts unseenClaims `passed`; never the raw mark: review r31 r2, m2). A done line for it may close the card as an answered card's would (status-thread-line.ts
 * planThreadWrites `own`; QA r31). A new request of his is neither (review r31 r1, m1). Pure but for the switch.
 */
export function reactedOnItsCard(t: OrgThread, seenClaimed: boolean, vouched = false, news = false): boolean {
  const r = reactionOnItsCard(t);
  // A seen claim counts only once the seen judge passed it (`vouched`); for his words on the card, which made the answer
  // known already, it is read by thread-seen-check.ts reactionClaims. Never by length alone: a short new request of his
  // read as a plain ok, and closing on it hid the result he asked for (review r31 r3, Md1). The judge sorts by subject,
  // so a follow-up on the same subject passes it: a line that carries new words for him (`news`, a result of what he
  // asked) is news he has not read, whatever the judge said; only a bare line for his words closes.
  return !!r && (actsOnly(r.last) || (seenClaimed && vouched && !news));
}

/**
 * The shape reactedOnItsCard reads: `t` working or answered, its newest exchange words of his (`last`) after an answer
 * they made known (`before`). Null with threads_settle_seen_own off. Pure but for the switch.
 */
export function reactionOnItsCard(t: OrgThread): { before: ThreadExchange<ThreadMessage>; last: ThreadExchange<ThreadMessage> } | null {
  if ((t.state !== 'working' && t.state !== 'answered') || !settleSeenOwnNow()) return null;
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
  // 2. Nothing asks him.
  if (cardAsksHim(t)) return stay('asks');
  // 3. He saw every answer not known yet. threads_settle_seen_own: only his words on or about this
  // card (reactedOnCard); his words in that chat about something else read nothing here.
  const ownOnly = settleSeenOwnNow();
  const composerOnly = !!opts.replyIsCard;
  const his = hisChatMessages(file, opts.upTo, composerOnly);
  const awayMs = opts.awayMs ?? awayAfterMs();
  let seenAt = '';
  const turns: Array<{ asked: string; answered: string; sid: string }> = [];
  for (const x of exchangesOf(t)) {
    if (!x.answer) continue;
    const m = x.messages[x.messages.length - 1];
    const a = m.answer!;
    const why: SettleStay | null = !typedInChat(m, composerOnly) || a.from === 'letter' || (a.sid && a.sid !== m.sid) || a.at < m.at ? 'not_chat'
      : a.judged ? 'judged' : !presentAt(his, seenFrom(a), awayMs) ? 'away' : null;
    const after = why ? null : wroteAfter(his, m.sid!, a);
    // A known one (he reacted to it) needs nothing more; it still dates the turn a summary was written in.
    if (after) turns.push({ asked: m.at, answered: a.at, sid: m.sid! });
    // His act's reply counts only in its own session while he was there (actAnswered): his act itself says he was.
    if (reactedOnCard(x, presentAt([...his, ...x.messages], seenFrom(a), awayMs))) continue;
    if (why) return stay(why);
    if (ownOnly) return stay('not_seen_on_card');
    if (!after) return stay('not_seen_since');
    if (after > seenAt) seenAt = after;
  }
  // A summary he has not read: seen only when written in a seen turn, and he wrote after it.
  const s = summaryAt(t);
  const read = threadReactionAt(t);
  const marked = t.known?.by === 'human' && !!t.known.at && !!s && t.known.at >= s;
  if (s && t.reply?.trim() && !readAfter({ at: s, text: summaryReadText(t) }, read) && !marked) {
    // threads_settle_seen_own: a summary is seen only by his reaction on this card (read above) or a
    // known mark written on it since (his, or the node's seen mark on his words about it).
    // The words a done, working or waiting line wrote in reply to his act (actAnswered: forAct), in that same turn, are no news for him.
    const actTurn = exchangesOf(t).some((x) => actsOnly(x) && !!x.answer?.forAct && s >= x.messages[0].at && Date.parse(s) - Date.parse(x.answer.at) <= SUMMARY_TURN_MS);
    if (ownOnly && !actTurn && !(t.known?.at && t.known.at >= s)) return stay('not_seen_on_card');
    // A card a line's words went above an unread result (thread-words-over.ts): the result keeps its
    // own time, and it too must have been written in a turn he saw (review r1: the line's turn alone
    // settled a result he never read).
    const kept = wordsOverOrigin(t);
    for (const when of ownOnly ? [] : kept ? [s, kept.at] : [s]) {
      const turn = turns.find((x) => !!when && when >= x.asked && Date.parse(when) - Date.parse(x.answered) <= SUMMARY_TURN_MS && (!t.reply_sid || t.reply_sid === x.sid));
      const after = turn ? wroteAfter(his, turn.sid, { at: when, text: summaryReadText(t) }) : null;
      if (!after) return stay('summary_later');
      if (after > seenAt) seenAt = after;
    }
  }
  // With threads_settle_seen_own, what he read on the card is as of his reaction there or its known mark.
  if (ownOnly) seenAt = [read, t.known?.at ?? ''].sort().pop() ?? '';
  return { closes: true, seenAt: seenAt || new Date(opts.now).toISOString() };
}

/** `t` closed as settled at `at`: by Walnut, its reason on the row (`why`), every answer marked known. Pure. */
export function settledThread(t: OrgThread, seenAt: string, at: string, why: ThreadSettled = 'chat'): OrgThread {
  const { snoozed: _s, options: _o, ...rest } = markSeen(t, seenAt, 'agent', at);
  return { ...rest, updatedAt: at, by: 'agent', closed: { how: 'acked', at, by: 'agent', settled: why } };
}

/**
 * Every done thread of `file` (thread-done-kind.ts) a day after its newest answer, he having done
 * nothing: closed, "Done, a day passed". One he watches or snoozed, or one that holds anything of
 * his (thread-ended.ts heldWhy), stays. Pure.
 */
export function doneDayFile(file: ThreadsFile, opts: Pick<SettleOpts, 'now' | 'tasks' | 'extras'>): { file: ThreadsFile; closed: string[] } {
  const now = opts.now;
  const at = new Date(now).toISOString();
  const closed: string[] = [];
  const threads = file.threads.map((t) => {
    if (t.opener || t.movedTo || !doneDayPassed(t, now) || waitsOnHim(t, file, opts)) return t;
    closed.push(t.id);
    return settledThread(t, at, at, 'day');
  });
  return closed.length ? { file: { ...file, threads }, closed } : { file, closed };
}

/** Every thread of `file` that settles now but those in `except` (the ones that took a message or a join in the turn just ended), closed. Pure. */
export function settleFile(file: ThreadsFile, opts: SettleOpts & { except?: ReadonlySet<string> }): { file: ThreadsFile; closed: string[] } {
  const at = new Date(opts.now).toISOString();
  const closed: string[] = [];
  const threads = file.threads.map((t) => {
    if (opts.except?.has(t.id)) return t;
    const v = settleVerdict(t, file, opts);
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
  return settleNow() && settleVerdict(t, file, { now: Date.parse(at), replyIsCard: replyIsCardNow() }).closes;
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
