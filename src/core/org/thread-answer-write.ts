/**
 * The answer under a message of his, and the one way it is written (moved out of threads-model.ts,
 * review round 2, S8). setAnswers files answers by message id; fileAnswer is the rule for one
 * message; what an answer is (a holding part, open or not; what may fill it) is
 * thread-answer-facts.ts, which the view and the web read too.
 * Guards: tests/core/org/reply-part-answers-guard.test.ts, tests/core/org/thread-answer-off-guard.test.ts.
 */
import { oneMatterOpenNow } from './thread-one-object-switch.js';
import type { ThreadMessage, ThreadsFile } from './threads-model.js';
import { hasThreadNews } from './thread-view.js';
import { answerMayAttach } from './thread-answer-off.js';
import { isInterim, mayFillHeld, resultOfHandOff } from './thread-answer-facts.js';
import { handOffHold } from './thread-handed-on.js';
import { handedFills, withResultOf } from './thread-handed-result.js';
import type { HandOffLinks } from './thread-handed-result.js';
import { THREAD_ANSWER_MAX } from './thread-answer-max.js';

const isStr = (v: unknown): v is string => typeof v === 'string';

/** An answer kept whole up to this (thread-answer-max.ts: a module the web reads too). */
export { THREAD_ANSWER_MAX };

export interface ThreadAnswer {
  /** The node's reply as its chat shows it (Markdown, its rich markup kept for the chat renderer). */
  text: string;
  at: string;
  /** The tasks the reply is about (its `<walnut-about>` line, or the history parse). */
  about?: string[];
  clipped?: boolean;
  /** Read from the letter's own thread (a letter note's answer, thread-answers.ts letterAnswerOf). */
  from?: 'letter';
  /**
   * Put here by the answered check (thread-answered-check.ts): a model judged this reply the answer to
   * his question. While he has not reacted, a later reply the model names may replace it. An older
   * build keeps the field (normalizeMessage spreads it) and reads the answer as before.
   */
  judged?: true;
  /**
   * threads_reply_is_card: the words of the reply above this thread's line (its part), filed under
   * each message of his its turn answered (reply-part-answers.ts), so each thread reads its own words,
   * never the whole reply that spoke for several. A whole reply read from the chat never goes over it
   * (fileAnswer). An older build keeps the field (normalizeMessage spreads it) and reads the answer
   * as before.
   */
  part?: true;
  /**
   * Beside `part` only: the part of a line that held the work (working, waiting), not its result
   * (thread-answer-facts.ts isInterim). Words that may fill it (mayFillHeld) take its place: a later
   * part, a summary that answers the thread, the answered check's `replace`; the chat's whole reply
   * never does. An older build keeps the field and reads the answer as before. Also on a whole reply
   * (no `part`) whose turn handed his request on (thread-handed-on.ts handOffHold).
   */
  interim?: true;
  /**
   * threads_settle_seen_own: the answer under his act alone (ThreadMessage.act) that holds no new result
   * for him, so it needs no reaction of his to be seen (thread-settle.ts actAnswered): a part a done,
   * working or waiting line filed (reply-part-answers.ts partAnswer), or a whole reply with no line the
   * Done check read as no result (act-reply-read.ts). An answered line's words never get it. An older
   * build keeps the field unread.
   */
  forAct?: true;
  /**
   * Beside `interim` only: the reply handed his request on, to these tasks (thread-handed-on.ts;
   * empty when none is known): his card says the result is with them. Gone with the holding words once a result fills them.
   * An older build keeps the field unread.
   */
  handedTo?: string[];
  /**
   * Beside `handedTo` only: the reply requests the hand-off made (`rq-...`, session-requests.ts),
   * when it made one (a send or a start that expects a reply). Read back when a result is filed:
   * the request answered by that task, or settled by its completion, links the result to it
   * (thread-handed-result.ts). An older build keeps the field unread.
   */
  handedAsks?: string[];
  /**
   * Beside `handedAsks` only: those requests were found in the request records for a row written
   * before that field (thread-handed-settle.ts requestsOfRow), not recorded by the hand-off itself.
   * A settle of a found request before the row was written answers nothing; a recorded one counts
   * whenever (thread-answer-facts.ts recordedAsks). An older build keeps the field unread.
   */
  handedAsksFound?: true;
  /**
   * Beside `handedTo` only: when every reply request of the hand-off (`handedAsks`, recorded by the
   * hand-off or found for an older row: `handedAsksFound`) was settled by the task it went to,
   * answered or completed: the latest of those settles, read from the request records
   * (thread-handed-settle.ts settleHandedHolds). Never earlier than the row for found requests. A
   * result written at or after it, and after the row, answers the question (thread-answer-facts.ts
   * resultOfHandOff). An older build keeps the field unread.
   */
  handedSettledAt?: string;
  /**
   * On a result only: the hand-off requests it is the result of, each answered by its task (or
   * settled by its completion) within the turn that wrote it (thread-handed-result.ts withResultOf).
   * Held words that made one of them are answered by it (thread-answer-facts.ts handedResultIn).
   * Absent on every other answer. An older build keeps the field unread.
   */
  resultOfAsks?: string[];
  /**
   * The session whose words these are: the transcript they were read from, or the letter turn's
   * recorded writer. Absent = not recorded (an answer kept before 2026-11-07, or a letter turn with
   * no writer on it): a path in it opens nowhere until the user picks a machine.
   */
  sid?: string;
  /** That session's host as Walnut read it then ('__local__' = the primary). */
  host?: string;
  /**
   * When this leader filed it (its own clock; fileAnswer's `filedAt`): `at` is the transcript row's time
   * on the node's host, which can be long before the answer reached his card (a late attach: a turn's
   * words filed at its end, a host link that was down, a background read) or skewed. The time rule
   * reads the later of the two (thread-view.ts readAfter), so a message of his sent before the answer
   * was on his card never reads it (2026-12-05 review, S1). Kept when the same answer is filed again;
   * a replacement gets its own. Absent (an answer filed before it, or by a pure caller that states no
   * time): `at` alone, as before. An older build keeps the field unread (normalizeMessage spreads it).
   */
  filedAt?: string;
  /**
   * A whole reply read from the chat (thread-answers.ts): the id of the chat message it is (the
   * transcript's message id, the one its text deltas carried), so a turn's end tells its own message
   * from an earlier turn's (earlierTurnAnswer; review 2026-12-05, M2 round 2, R2-1). Absent on an
   * answer filed before it, and on a part. An older build keeps the field unread (normalizeMessage
   * spreads it).
   */
  msgId?: string;
}

/**
 * The turn whose part is filed now, as its end knows it: the ids of its own chat messages (a message
 * the reply-language check sent back included) and their words.
 */
export interface TurnOwn { ids: readonly string[]; texts: readonly string[] }

/**
 * Who wrote a piece of a thread (its summary, its first post), as Walnut verified it: the caller's
 * own session record behind `x-walnut-caller-sid`, never a sid or host from a request body
 * (2026-11-07: a summary's path opened on the node's current machine, not the writer's).
 */
export interface ThreadTextSource {
  sid: string;
  /** '__local__' = the primary. */
  host?: string;
}

/** A letter note whose answer was not read from its letter (filed before 2026-11-03, taken from the chat). */
export function letterAnswerMissing(m: Pick<ThreadMessage, 'via' | 'answer'>): boolean {
  return m.via === 'letter' && m.answer?.from !== 'letter';
}

const SOURCE_MAX = 128;
/** A recorded session id or host as kept: a short non-empty string, else nothing. */
const sourceStr = (v: unknown): string | undefined => (isStr(v) && v.trim() && v.length <= SOURCE_MAX ? v.trim() : undefined);

/** A source handed in by Walnut's own code (the route's verified caller, a transcript read), checked the same way. */
export function verifiedSource(s: ThreadTextSource | undefined | null): ThreadTextSource | undefined {
  const sid = sourceStr(s?.sid);
  if (!sid) return undefined;
  const host = sourceStr(s?.host);
  return { sid, ...(host ? { host } : {}) };
}

/** `x` with `sid`/`host` kept only as short strings (a host only with its session), none at all for the user's own words. */
export function withSource<T extends { sid?: string; host?: string }>(x: T, human: boolean): T {
  const { sid, host, ...rest } = x;
  const s = human ? undefined : verifiedSource({ sid: sid ?? '', host });
  return { ...rest, ...(s ? { sid: s.sid, ...(s.host ? { host: s.host } : {}) } : {}) } as unknown as T;
}

/**
 * Walnut read these answers from the node's chat (thread-answers.ts): each lands on its message, by
 * id, wherever the message is now (a merge or split moved it). An answer already kept stays, unless
 * `replace`: the node's later reply that gave the answer to his question takes the place of an
 * interim one ("I am looking into it"; org/thread-answered-check.ts). A letter note's answer is
 * never replaced from the chat. The rule for a reply's part is fileAnswer's; whether words may fill a
 * holding answer is mayFillHeld's, asked here for every message (review round 2, M1). Every answer
 * first goes through handOffHold: one its turn handed the thread on is holding words (thread-handed-on.ts).
 * `upTo`: the end of the turn the answers are from, on the server's clock (a hand-off after it is a later turn's).
 * `again`: those are the same turn's other words, and that turn's earlier read filed its parts then (fileAnswer).
 * `own`: the parts' turn, its own chat messages (earlierTurnAnswer: an earlier turn's answer stays).
 * `filedAt`: now on this leader's clock, stamped on each answer written (ThreadAnswer.filedAt).
 * `links`, `since`: the hand-off requests as their records stand (thread-handed-result.ts handOffLinks) and
 * when the turn the answers are from began reading (the session's turn before it ended): a result
 * written in the turn that took the answer of a hand-off's request says so, and fills the question
 * that hand-off held (thread-handed-result.ts). Without both, nothing is linked.
 * `continued`: the messages a line's continues named (reply-part-answers.ts continuedOf): their holding words are filled.
 */
export function setAnswers(file: ThreadsFile, answers: ReadonlyMap<string, ThreadAnswer>, opts: { replace?: boolean; upTo?: string; again?: string; own?: TurnOwn; filedAt?: string; links?: HandOffLinks; since?: string; continued?: ReadonlySet<string> } = {}): { file: ThreadsFile; changed: string[]; skipped: AnswerSkip[] } {
  const skipped: AnswerSkip[] = [];
  if (!answers.size) return { file, changed: [], skipped };
  const changed: string[] = [];
  const threads = file.threads.map((t) => {
    // A reply whose turn handed this thread on is holding words, not his answer (thread-handed-on.ts);
    // a result on a thread holding a hand-off says whose result it is (thread-handed-result.ts).
    const given = new Map(t.messages.flatMap((m) => { const a = answers.get(m.id); return a ? [[m.id, withResultOf(t, handOffHold(t, m, a, opts.upTo), opts)] as const] : []; }));
    // The questions handed to the task whose result it is, in a row up to it: one exchange.
    const runs = handedFills(t.messages, given);
    // A holding answer is filled only while no newer message of his there still waits (mayFillHeld, read
    // from the thread), by the result of the task it was handed to (resultOfHandOff), or by a reply whose
    // line's continues named it (`continued`: the agent's own word, reply-part-answers.ts continuedOf).
    const messages = t.messages.map((m) => {
      const a = given.get(m.id) ?? runs.get(m.id);
      // One end's words already filed under another of his messages here: that end heard again (a restart forgot it), never a second
      // copy; a hand-off's result still fills every question handed with it.
      if (a && !resultOfHandOff(m.answer, a) && t.messages.some((o) => o.id !== m.id && !!o.answer && sameEndPart(o.answer, a))) { skipped.push({ thread: t.id, message: m.id, why: 'heard_again' }); return m; }
      if (!a) return m;
      const out = fileAnswer(m, a, { replace: opts.replace, fillsHeld: isInterim(m) && (mayFillHeld(t, m) || resultOfHandOff(m.answer, a) || !!opts.continued?.has(m.id)), ...(opts.again ? { again: opts.again } : {}), ...(opts.own ? { own: opts.own } : {}), ...(opts.filedAt ? { filedAt: opts.filedAt } : {}) });
      if (out === m) skipped.push({ thread: t.id, message: m.id, why: whyKept(m, a, t) });
      return out;
    });
    const hit = messages.some((m, i) => m !== t.messages[i]);
    if (!hit) return t;
    changed.push(t.id);
    const next = { ...t, messages };
    if (next.closed?.reacted && hasThreadNews(next)) delete next.closed;
    return next;
  });
  return changed.length ? { file: { ...file, threads }, changed, skipped } : { file, changed, skipped };
}

/** An answer given for a message that kept what it had, and why (ids only: the store logs it). */
export interface AnswerSkip { thread: string; message: string; why: 'heard_again' | 'answer_off' | 'predates' | 'held_newer_waits' | 'held_not_filled' | 'kept_own' | 'letter' }

/** Why fileAnswer left `m` as it was for `a` (the same checks, in its order). Pure. */
function whyKept(m: ThreadMessage, a: ThreadAnswer, t: ThreadsFile['threads'][number]): AnswerSkip['why'] {
  if (m.via === 'letter') return 'letter';
  if (m.answer && isInterim(m)) return mayFillHeld(t, m) || resultOfHandOff(m.answer, a) ? 'held_not_filled' : 'held_newer_waits';
  if (m.answer) return 'kept_own';
  return answerMayAttach(m, a) ? 'predates' : 'answer_off';
}

/**
 * An answer kept under a message is an earlier turn's than the turn whose part comes now, so the part
 * never goes over it (review 2026-12-05, M2 round 1 part 2 and round 2, R2-1). Holding words are no
 * answer: words that may fill them do (mayFillHeld). A real part is an earlier turn's unless it is
 * this turn's own (`again`: the time its earlier end filed it). A whole reply read from the chat is
 * told by the chat message it is, never by its words or a clock: the id it carries among this turn's
 * own message ids (`own.ids`) is this turn's own (the Threads read that came first, a sent-back
 * message rewritten), any other id an earlier turn's. One with no id (filed before ids were kept), or
 * a turn whose ids did not reach this leader (a host-run session's deltas, lost across a gap): this
 * turn's own when its own messages hold the stored reply's start, an earlier turn's otherwise; a
 * stored reply too short to tell (under SHORT_ANSWER) stays. No turn known (`own` absent): kept. Pure.
 */
export function earlierTurnAnswer(was: ThreadAnswer | undefined, own: TurnOwn | undefined, again?: string): boolean {
  if (!was || was.interim) return false;
  if (was.part) return !(again && was.at === again);
  if (!own) return true;
  if (was.msgId && own.ids.length) return !own.ids.includes(was.msgId);
  const head = folded(was.text).slice(0, SAME_WORDS_HEAD);
  if (head.length < SHORT_ANSWER) return true;
  return !own.texts.some((t) => folded(t).includes(head));
}

/** How much of a stored reply's start a turn's own messages must hold, its spaces folded. */
const SAME_WORDS_HEAD = 160;
/** A stored reply shorter than this (folded) cannot be told from a later turn's words: it stays. */
export const SHORT_ANSWER = 24;
const folded = (s: string): string => s.replace(/\s+/g, ' ').trim();

/**
 * The one decision whether `a` takes the place of the answer `was` kept under `m` (fileAnswer, and
 * so every write of an answer: tests/core/org/reply-part-answers-guard.test.ts). Holding words (a
 * holding part, or a whole reply that handed the request on) give way only to words that may fill
 * them. A real part gives way only to its own turn's other words (`again`, review round 1, S2). A
 * part goes over a whole reply of its own turn, never over an earlier turn's (earlierTurnAnswer). A
 * letter note keeps its answer; the same answer again is no change. Pure.
 */
export function replacesAnswer(m: Pick<ThreadMessage, 'via'>, was: ThreadAnswer, a: ThreadAnswer, opts: { replace?: boolean; fillsHeld?: boolean; again?: string; own?: TurnOwn }): boolean {
  const sameTurn = !!was.part && !!a.part && !!opts.again && was.at === opts.again;
  const over = sameTurn || (was.interim ? !!opts.fillsHeld && (!!a.part || !!opts.replace) : was.part ? false : !!opts.replace || (!!a.part && !earlierTurnAnswer(was, opts.own, opts.again)));
  return over && m.via !== 'letter' && (!sameReply(was, a) || judgedNow(was, a));
}

const sameReply = (was: ThreadAnswer, a: ThreadAnswer): boolean => was.at === a.at && was.text === a.text;
/**
 * The same end's part: the same words, holding or not, dated by the same end (a late end is dated
 * when it ended, however often it is heard: org/turn-end-late.ts; review round 1 of Part A, S3). Pure.
 */
export const sameEndPart = (was: ThreadAnswer, a: ThreadAnswer): boolean => !!was.part && !!a.part && was.text === a.text && !!was.interim === !!a.interim && was.at === a.at;
/**
 * The same reply filed again is no change, but for the answered check's verdict on the reply the
 * chat's read filed first: it is written, judged, keeping when it reached his card (2026-12-05: once
 * the read matched his row, the verdict's `judged` was dropped as the same answer).
 */
const judgedNow = (was: ThreadAnswer, a: ThreadAnswer): boolean => sameReply(was, a) && !!a.judged && !was.judged;

/** Clocks of two hosts may differ by this much: a reply this little before his message may still be after it. */
export const ANSWER_CLOCK_SKEW_MS = 60_000;

/** The reply was written before his message (beyond clock skew), with threads_one_matter_open on. */
export function answerPredates(m: Pick<ThreadMessage, 'at' | 'via'>, a: Pick<ThreadAnswer, 'at' | 'from'>): boolean {
  // A letter's answer is dated by its letter, sent before his answer to it.
  if (!oneMatterOpenNow() || m.via === 'letter' || a.from === 'letter') return false;
  const [mt, at] = [Date.parse(m.at), Date.parse(a.at)];
  return Number.isFinite(mt) && Number.isFinite(at) && at < mt - ANSWER_CLOCK_SKEW_MS;
}

/**
 * The one rule that files an answer under one message (setAnswers, and updateThread for a summary
 * that answers a holding part): `m` with `a` as its answer, or `m` itself when it keeps its own. An
 * answer already kept stays, unless `replace` (the answered check). A letter note's answer from its
 * letter replaces one an older Walnut took from the chat. A reply's part (ThreadAnswer.part, phase 2
 * of threads_reply_is_card): a part takes the place of a whole reply filed first; a real part is
 * never replaced, but by the same turn's own other words (`again`: the time an earlier end of that
 * turn filed it, org/reply-turn-read.ts turnAgain); a holding part (`interim`) gives way only to
 * words that may fill it (`fillsHeld`, thread-answer-facts.ts mayFillHeld) that are a part or a
 * `replace`, never to the chat's whole reply. The same reply filed again changes nothing, unless it
 * comes `judged` where it was not (the check's verdict on the reply the chat's read filed first): then
 * it is written as any replacement, with its first `filedAt`. `filedAt`: this leader's time of the
 * write, stamped on the answer it writes (ThreadAnswer.filedAt); an answer kept as it is keeps its own. Pure.
 */
export function fileAnswer(m: ThreadMessage, a: ThreadAnswer, opts: { replace?: boolean; fillsHeld?: boolean; again?: string; own?: TurnOwn; filedAt?: string } = {}): ThreadMessage {
  const was = m.answer;
  const replaces = !!was && replacesAnswer(m, was, a, opts);
  const verdict = !!was && judgedNow(was, a);
  if (was && !replaces && !(a.from === 'letter' && letterAnswerMissing(m))) return m;
  // Never the reply the node took off it (thread-answer-off.ts); a new one ends the mark.
  if (!answerMayAttach(m, a)) return m;
  // threads_one_matter_open: a reply written before his message never answers it (design note 28,
  // 2026-12-08: a reply of 12-03 was filed under his follow-up of 12-07). His message reads as
  // unanswered until a reply after it.
  if (answerPredates(m, a)) return m;
  // New holding words restart the wait (2026-12-06, review round 2 of the hand-off box): they never
  // inherit the hand-off they replace (its tasks, its requests, its settle). Plain holding words wait
  // on the node by the ordinary rule; a new hand-off row carries only its own requests.
  const filedAt = verdict ? was!.filedAt : opts.filedAt;
  const put = filedAt ? { ...a, filedAt } : a;
  const clipped = put.text.length > THREAD_ANSWER_MAX;
  const { answerOff: _ended, ...kept } = m;
  // Its session is the one Walnut read it from (ThreadAnswer.sid), or none: never the message's own `sid`.
  return { ...kept, answer: { ...withSource(put, false), text: clipped ? `${put.text.slice(0, THREAD_ANSWER_MAX - 1)}…` : put.text, ...(clipped ? { clipped: true } : {}) } };
}
