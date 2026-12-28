/**
 * What an answer under a message of his is, read the same everywhere: the
 * server's writer (thread-answer-write.ts), the view (thread-view.ts, thread-card-entries.ts), the
 * settle rule, the answered check, the ops and the web. Pure: the web bundles it.
 *
 *  - isInterim: the answer is a holding part (a line in working or waiting said "on it"), not the result.
 *  - heldOpen: such an answer, whatever the thread's state: his question still waits for its answer,
 *    and the node owes it (review round 3, M3: on a card the node called answered or done a held
 *    question kept no waiting row and no reminder, and nobody owed it).
 *  - holdReplaced / handedResultIn: held words a later result there replaced (the same request, or the
 *    result of the reply requests their hand-off made: resultOfHandOff, ThreadAnswer.resultOfAsks, or
 *    any result written once every one of them was settled, ThreadAnswer.handedSettledAt).
 *  - waitsForAnswer: no answer, or a held one, as the STORE holds it: what the writers and every reader
 *    that moves a card or marks words read (settle, done kind, merge, the listing, the known mark) ask,
 *    per message (tests/core/org/handed-result-guard.test.ts finds every reader from the source).
 *  - What a box or a card's top line TELLS him still waits is another reading, the record and no
 *    result of the node's since: still-waits.ts (tests/core/org/still-waits-readers-guard.test.ts lists
 *    each reader of either reading).
 *  - mayFillHeld: the one rule for what may take a holding answer's place, read from the thread itself
 *    (review round 3, M1 and S1): never while a newer message of his there still waits for its own
 *    answer, except one held by the very same words (one part held them together, so one result fills
 *    them together). A plain reaction ("ok, thanks") is no question that waits.
 *  - asksAnswer: a message of his that asks for an answer at all: not a letter's, not a plain reaction
 *    (the fill rule above and the status answer's answered check, status-thread-line.ts answerInReply).
 *  - answerForHim: the answer has words for him to read: written as a reply's part (with the switch
 *    on, so older answers never count), not a hand-off row, and not bare holding words.
 *  - bareHold: words above a working or waiting line that only say someone is on it (measured).
 *  - hasNodeWords: words of the node are on it (any, trimmed): with threads_holding_ack in force,
 *    every box with them is his to read;
 *  - readableWords: words he can read, a result or (threads_holding_ack) holding words with words
 *    (hasNodeWords); heldBeforeSwitch: such holding words filed before the switch came on (read).
 *  - personsReply: a reply he wrote himself, not one an agent sent in his place (ThreadDelivery.by).
 *  - unreadReplyOf: an exchange holds such words under his typed message and he has not read them.
 *  - heldForHisAct: holding words with real words, read only by his own act on their box.
 */
import { readsAsPlainReaction } from './plain-reaction.js';
import { keptReadsSwitch } from './thread-kept.js';
import { ownResult, type ThreadWordsOver } from './thread-words-over.js';
import { markedAnswer, answerTo } from './thread-said.js';

interface WithAnswer { answer?: { interim?: boolean; part?: boolean } }
/** A message of his as the fill rule reads it. */
interface HisMessage { id: string; at: string; via?: string; text?: string; act?: boolean; answer?: { interim?: boolean; part?: boolean; at?: string; text?: string } }

/** The answer is a holding part (ThreadAnswer.interim, written only beside `part`). Pure. */
export function isInterim(x: WithAnswer): boolean {
  return x.answer?.interim === true;
}

/** An answer as the held rule reads it: `handedAsks`, `handedSettledAt`, `resultOfAsks` as ThreadAnswer keeps them. */
export interface HoldAnswer { interim?: boolean; part?: boolean; at?: string; text?: string; handedTo?: readonly string[]; handedAsks?: readonly string[]; handedAsksFound?: true; handedSettledAt?: string; resultOfAsks?: readonly string[] }
/** A thread as the held rule reads it: its state, its summary, its messages and the mark of a state its node's line moved. */
export interface HoldThread { state?: string; needsAt?: string; lineState?: string; reply?: string; replyIs?: string; replyAt?: string; lineReplyAt?: string; wordsOver?: ThreadWordsOver; messages?: ReadonlyArray<{ at?: string; arrivedAt?: string; readAt?: string; answer?: HoldAnswer }> }

/**
 * His messages sent this close together are one request typed in several messages (2026-12-04, the
 * reported card: four messages in 50 s, the node held the first two and answered the request under the
 * last two). Two questions further apart are two questions (review round 1 of 2026-12-06, M3: "how tall
 * should the fence be?" held at 09:00, "what colour should the gate be?" at 09:30).
 */
export const SAME_REQUEST_MS = 2 * 60_000;

/**
 * Words under `m` that the node's own result for the same request replaced: history, never what keeps
 * his question waiting nor an entry of their own (2026-12-05, the user, of a card that stayed in To
 * review after he acknowledged everything on it: "it has no action left"). All of these, or it stays
 * owed (review round 3's M3, and round 1 of 2026-12-06's M3: a line that moves the state for another
 * reason never forgets a held question):
 *  - holding words or a hand-off row (never an answer: one without `part` may be read from the chat
 *    and is the node's real answer);
 *  - the thread is answered (the node's word that its result is in; pending is "no news" and needs
 *    asks him something else: neither says anything about this question);
 *  - a real answer written after them under a message of his of the same request (sent within
 *    SAME_REQUEST_MS of a message these words answer);
 *  - he read that result, and the node's own line said answered AFTER he read it (`lineState`: his
 *    Acknowledge had put the card back to work for the held question, and the node, told so, still
 *    answers that it is answered).
 * Or a later result there is the result of the reply request their hand-off made (handedResultIn).
 * A message of his with no answer at all is never replaced. Pure.
 */
export function holdReplaced(t: HoldThread, m: { answer?: HoldAnswer }): boolean {
  const a = markedAnswer(m);
  if (!a?.at || (!isInterim(m) && a.handedTo === undefined)) return false;
  if (handedResultIn(t, a)) return true;
  if (t.state !== 'answered' || !t.lineState) return false;
  const all = t.messages ?? [];
  const held = all.filter((o) => o.answer?.at === a.at && answerTo(o)?.text === a.text && !!o.at).map((o) => Date.parse(o.at!));
  const sameRequest = (at?: string) => !!at && held.some((h) => Math.abs(Date.parse(at) - h) <= SAME_REQUEST_MS);
  const results = all.filter((o) => !!o.answer?.at && o.answer.interim !== true && o.answer.handedTo === undefined && o.answer.at > a.at! && sameRequest(o.at)).map((o) => o.answer!.at!);
  if (!results.length) return false;
  const resultAt = results.sort().pop()!;
  const readAt = all.map((o) => o.readAt ?? '').filter((r) => r >= resultAt).sort().pop();
  return !!readAt && t.lineState > readAt;
}

/**
 * The requests of hand-off row `a` are the ones its own send or start recorded (`handedAsks` with no
 * `handedAsksFound`), not ones found in the records for an older row (thread-handed-settle.ts). Pure.
 */
export function recordedAsks(a: { handedAsks?: readonly string[]; handedAsksFound?: true } | undefined): boolean {
  return !!a?.handedAsks?.length && a.handedAsksFound !== true;
}

/** The words under his message `m` handed it to a task: when they came (`at`), and when that task was done (`settledAt`), if it is. Pure. */
export function handOffOf(m: { answer?: HoldAnswer }): { at: string; settledAt?: string } | null {
  const a = markedAnswer(m);
  return a?.interim && a.handedTo !== undefined ? { at: a.at ?? '', ...(a.handedSettledAt ? { settledAt: a.handedSettledAt } : {}) } : null;
}

/**
 * The row's settle ends its hold: a recorded request's settle counts whenever it came after the
 * request was made (the task may answer inside the hand-off turn, before the row is written); for
 * requests found for an older row, a settle before the row was another matter (2026-12-06, review
 * rounds 2 and 3 of the hand-off box). Pure.
 */
function settleEnds(a: { at?: string; handedAsks?: readonly string[]; handedAsksFound?: true; handedSettledAt?: string }): boolean {
  return !!a.handedSettledAt && !!a.at && (recordedAsks(a) || a.handedSettledAt >= a.at);
}

/**
 * The result `r` answers the hand-off the holding words `held` came from (2026-12-06, the user, of a
 * card whose first box said "No answer yet" while the box under it held the result of the task that
 * question went to). `r` is a result (no holding words, no hand-off of its own) and either:
 *  - names one of the reply requests that hand-off made (ThreadAnswer.resultOfAsks, written when that
 *    request was settled within the turn that wrote `r`: thread-handed-result.ts withResultOf); or
 *  - was written at or after the moment every one of those requests was settled by the task it went
 *    to (ThreadAnswer.handedSettledAt, read from the request records: thread-handed-settle.ts; settleEnds),
 *    and after the holding words. Whatever `r` says, it is the node's first word after the task's: the
 *    question stays on its box, in his sight (docs/reference/threads.md).
 * Pure.
 */
export function resultOfHandOff(held: { at?: string; handedAsks?: readonly string[]; handedAsksFound?: true; handedSettledAt?: string } | undefined, r: { at?: string; interim?: boolean; handedTo?: readonly string[]; resultOfAsks?: readonly string[] } | undefined): boolean {
  if (!held || !r || r.interim === true || r.handedTo !== undefined) return false;
  if (held.handedAsks?.length && r.resultOfAsks?.some((id) => held.handedAsks!.includes(id))) return true;
  return !!held.handedSettledAt && !!r.at && !!held.at && settleEnds(held) && r.at >= held.handedSettledAt && r.at > held.at;
}

/**
 * A later result on `t` answers the hand-off the holding words `a` came from (resultOfHandOff), or,
 * once every request of that hand-off was settled, the node's summary written since on a thread it
 * calls answered: his question has its answer, and no box of it says "No answer yet". Nothing else
 * counts: no request known, one still open, a result written before the settle, holding words. Pure.
 */
export function handedResultIn(t: HoldThread, a: HoldAnswer): boolean {
  if (!a.at || !(a.handedAsks?.length || a.handedSettledAt)) return false;
  if ((t.messages ?? []).some((o) => !!o.answer?.at && o.answer !== a && o.answer.at > a.at! && resultOfHandOff(a, o.answer))) return true;
  // A summary the node wrote itself (ownResult: never a status line's routine summary, which answers
  // nothing; the sweep's own test, thread-ended.ts hisWordOpen), on a card it calls answered.
  const own = ownResult(t)?.at;
  return settleEnds(a) && t.state === 'answered' && !!own && own >= a.handedSettledAt! && own > a.at;
}

/**
 * `m` holds only holding words: his question still waits, and the node owes its answer, whatever the
 * state of `t` (answered or a decision: the held question is still his), until a later result there
 * replaced them (holdReplaced). Kept with the thread so every reader asks it the same way. Pure.
 */
export function heldOpen(t: HoldThread, m: WithAnswer): boolean {
  return isInterim(m) && !holdReplaced(t, m);
}

/**
 * When he sent his newest message whose own stored answer is a real one (hasOwnAnswer: no holding
 * words, no hand-off row, even one a later result is read as replacing), '' when none: a message of
 * his sent before or after it with no answer of its own is judged by this time. Read by his messages'
 * own times, never by their place in the store (a message filed later with a past time, thread_file)
 * nor by an answer's time (a question he sent while the turn ran, queued behind it, was sent before
 * that turn's answer to the one before it was filed; review of 2026-12-06). A hand-off row read as
 * answered only by the view (handedResultIn) moves nothing here: an older question that never had an
 * answer is not answered by it (review round 3 of the hand-off box, N7b); once the result filled it,
 * its answer is that result and it counts. The ONE reading of "answered up to where" for the card
 * (thread-view.ts cardView, reply option) and the sweep (thread-ended.ts hisWordOpen). Pure.
 */
export function answeredUpTo(t: { messages: ReadonlyArray<{ at: string; answer?: { interim?: boolean; handedTo?: readonly string[] } }> }): string {
  let upTo = '';
  for (const m of t.messages) if (hasOwnAnswer(m) && m.at > upTo) upTo = m.at;
  return upTo;
}

/**
 * His message carries a real answer of its own: filed, neither holding words nor a hand-off row.
 * Stricter than `!waitsForAnswer` (a hand-off row whose hold a later result replaced no longer waits,
 * yet is no answer of its own): the two never disagree on a message that has one. Pure.
 */
export function hasOwnAnswer(m: { answer?: { interim?: boolean; handedTo?: readonly string[] } }): boolean {
  return !!m.answer && !isInterim(m) && m.answer.handedTo === undefined;
}

/**
 * His message still waits for its answer as the store holds it: none under it, or only holding words
 * (heldOpen). The reading for the writers and for every reader that moves a card or marks words read
 * (settle, done kind, merge, the listing): what the node is still owed in the record (review round 2,
 * M3), the node's own read (thread_get's `interim`) and its reminder. What a box or the card's top
 * line TELLS him is still-waits.ts, which also reads the node's later results; the two differ only on
 * a message the node has since answered past on the thread. Pure.
 */
export function waitsForAnswer(t: HoldThread, m: WithAnswer): boolean {
  return !m.answer || heldOpen(t, m);
}

/** One part held both: the same holding words, written at the same time (one turn's line). Pure. */
function heldTogether(a: HisMessage, b: HisMessage): boolean {
  return isInterim(a) && isInterim(b) && a.answer!.at === b.answer!.at && answerTo(a)?.text === answerTo(b)?.text;
}

/**
 * May the result of the thread `t` take the place of the holding answer under `held`? Read from the
 * thread as it stands before the write, never from a set the caller builds: no newer message of his
 * there (not a letter's, not a plain reaction) still waits for its answer (waitsForAnswer), other
 * than one held by the same words as `held`. So a turn that answered a newer question files its words
 * under that one only, a turn whose window missed a newer question files nothing over `held`, and of
 * two questions held in different turns only the newer is filled by the next result. Pure.
 */
export function mayFillHeld(t: { state?: string; messages: ReadonlyArray<HisMessage> }, held: HisMessage): boolean {
  return !t.messages.some((m) => m.at > held.at && asksAnswer(m) && waitsForAnswer(t, m) && !heldTogether(m, held));
}

/**
 * Holding words shorter than this many characters (code points, trimmed) are bare: "on it, back
 * shortly". Measured on his data (2026-12-03, 73 parts of the last seven days written under a working
 * or waiting line): every one under 120 characters only said someone was on it, and the shortest one
 * a person would want to read (a test fixed and merged, production still on the old build) had 148.
 * A wrongly shown card costs him one click; a wrongly hidden reply is the bug, so the cut stays low.
 */
export const BARE_HOLD_MAX = 120;

/**
 * Words above a working or waiting line that only say someone is on it (BARE_HOLD_MAX): what of such a line goes on its
 * card (reply-part.ts partWords, thread-closed-by.ts, card-line-below.ts), and the older read marks of words filed in an
 * answer slot (heldForHisAct, answerForHim). Never what a message of the node is: that is said by the write, or it is
 * his to read (reply-said.ts, 2026-12-25). Pure.
 */
export function bareHold(text: string | undefined): boolean {
  return Array.from((text ?? '').trim()).length < BARE_HOLD_MAX;
}

/**
 * Words of the node are on it: any, of any length, once trimmed (threads_holding_ack in force; 2026-12-08,
 * the user, paraphrased: every box that has a reply, interim, a hand-off or final, has its own
 * Acknowledge, and a reply never reads "No answer yet"). The ONE reading of "this box has words for
 * him" for every reader with the switch in force (readableWords, the boxes' time line); the measured
 * bare-holding cut (bareHold) stays only for the switch off and for what the writer puts on a card
 * (reply-part.ts). Pure.
 */
export function hasNodeWords(text: string | undefined): boolean {
  return !!text && text.trim().length > 0;
}

/** An answer as answerForHim reads it. `handedTo`: the row of a turn that handed his request on (ThreadAnswer.handedTo, thread-handed-on.ts). */
interface AnswerWords { text?: string; part?: boolean; interim?: boolean; handedTo?: readonly string[] }

let holdingAckIn: () => string | undefined = () => undefined;
keptReadsSwitch(() => holdingAckIn());
/**
 * Where threads_holding_ack is read (in force only with threads_card_boxes and the reply as the
 * card): the moment it was turned on for this install, or undefined while it is not in force. The
 * server's switch sync (holding-ack-switch.ts, the moment recorded in config.yaml `experimental_on`)
 * and the web (web/src/components/org/holding-ack-switch.ts, the server's own recorded moment, so the
 * page follows the server's word) each hand theirs in, as reads-nothing.ts does.
 */
export function setHoldingAckRead(fn: () => string | undefined): void {
  holdingAckIn = fn;
}
/** threads_holding_ack is in force, as the side reading it handed in. */
export const holdingAckRead = (): boolean => holdingAckIn() !== undefined;

/**
 * Holding words filed before threads_holding_ack was turned on for this install (holdingAckRead's
 * moment) were never his to acknowledge (the card marked them seen by itself): they count as read,
 * by that one fact, so turning the switch on brings no pile of old cards back. Every later one is
 * read by exactly the rules that read an answer (thread-view.ts exchangesOf). Compared as instants:
 * the later of the words' transcript and filing times (as readAt reads them); a time that does not
 * parse is old. Pure but for the switch.
 */
export function heldBeforeSwitch(a: { at: string; filedAt?: string }): boolean {
  const since = Date.parse(holdingAckIn() ?? '');
  if (!Number.isFinite(since)) return true;
  const filed = a.filedAt ? Date.parse(a.filedAt) : NaN;
  const at = Math.max(Date.parse(a.at), Number.isFinite(filed) ? filed : -Infinity);
  return !(at >= since);
}

/**
 * The key of the moment heldForHisAct counts from, in config.yaml `experimental_on` beside the
 * switch's own moment (holding-ack-switch.ts): written once, by the leader's status sync, the first
 * time it reads the switch in force with none recorded, and never taken off (an older release keeps
 * the key as it is and reads nothing from it).
 */
export const HELD_READ_BY_HIM_KEY = 'threads_held_read_by_him';
/**
 * The first release of the rule counted from this fixed instant. An install whose switch came on
 * before it ran that release, so its first recorded moment is this one, and nothing read or unread
 * there changes on upgrade; an install whose switch comes on later records its switch's moment.
 * Exported: the phone falls back to the same instant while no moment is recorded
 * (tests/web/ios-holding-ack-guard.test.ts holds the two equal).
 */
export const HELD_READ_BY_HIM_FROM = '2026-12-09T00:00:00.000Z';

/**
 * The moment heldForHisAct counts from: the one recorded (`recorded`, a time that parses), else what
 * the first record writes: the switch's moment (`since`), never before HELD_READ_BY_HIM_FROM; undefined
 * while the switch is not in force. The ONE rule for the record (the server's status sync) and the
 * readers before it is written (the server's boot read, the page). Pure.
 */
export function heldReadMoment(recorded: unknown, since: string | undefined): string | undefined {
  if (typeof recorded === 'string' && Number.isFinite(Date.parse(recorded))) return recorded;
  if (since === undefined || !Number.isFinite(Date.parse(since))) return undefined;
  return Date.parse(since) >= Date.parse(HELD_READ_BY_HIM_FROM) ? since : HELD_READ_BY_HIM_FROM;
}

let heldReadIn: () => string | undefined = () => undefined;
keptReadsSwitch(() => heldReadIn());
/**
 * Where the recorded moment of HELD_READ_BY_HIM_KEY is read, undefined while none is recorded: the
 * server's switch sync (holding-ack-switch.ts) and the web (web/src/components/org/holding-ack-switch.ts)
 * each hand theirs in, as for setHoldingAckRead.
 */
export function setHeldReadRecorded(fn: () => string | undefined): void {
  heldReadIn = fn;
}

/**
 * Holding words he is to read (`news`: a reply that says so; a hand-off's row, whose turn said nothing; else, of words
 * filed in the older slot alone, not bareHold), threads_holding_ack in force, filed after the
 * switch came on (heldBeforeSwitch) and from heldReadMoment on: read ONLY by his own act on their box
 * (2026-12-08, the user, paraphrased: every reply is read by him, each with its own Acknowledge). His
 * Acknowledge of it (alone, or with the card's "Acknowledge n replies"), his reply typed in that box,
 * or his Acknowledge or close of the card read them; a seen mark, a later message of his elsewhere (a
 * choice is one), a later answer or the node never do. The ONE reading of it for the view
 * (thread-view.ts exchangesOf) and every writer of a read mark (threads-model.ts recordReaction,
 * markSeen, the known mark, preserveReaction; thread-answer-ack.ts legacyReadMarks; a node's
 * ack_answers, threads-model.ts ackSeenFor) and of an act on a reply (thread-requests-write.ts heldReply).
 * Pure but for the switch.
 */
export function heldForHisAct(a: { interim?: boolean; news?: boolean; handedTo?: readonly string[]; text?: string; at: string; filedAt?: string } | undefined): boolean {
  if (!a || a.interim !== true || !holdingAckRead() || (!a.news && a.handedTo === undefined && bareHold(a.text)) || heldBeforeSwitch(a)) return false;
  const from = Date.parse(heldReadMoment(heldReadIn(), holdingAckIn()) ?? '');
  if (!Number.isFinite(from)) return false;
  const filed = a.filedAt ? Date.parse(a.filedAt) : NaN;
  const at = Math.max(Date.parse(a.at), Number.isFinite(filed) ? filed : -Infinity);
  return at >= from;
}

/**
 * Words he can read (threads_holding_ack in force; 2026-12-07, the user, paraphrased: a question
 * has two things, the first response he reads and acknowledges, and the final result he waits for):
 * a result, or holding words of any length (hasNodeWords), a hand-off's row with words of its own
 * too. Off: a result only, as before. The ONE reading of "may this box be
 * acknowledged, is there something on it to read" for every reader (answerForHim, the boxes and
 * their time line; tests/core/org/unread-reply-readers-guard.test.ts). Pure but for the switch.
 */
export function readableWords(a: Pick<AnswerWords, 'text' | 'interim'> | undefined): boolean {
  if (!a) return false;
  return a.interim !== true || (holdingAckRead() && hasNodeWords(a.text));
}

/**
 * The answer has words for him to read: a reply's part (only the switch
 * writes `part`, so an answer written before it never counts and no pile of old cards comes back),
 * holding words only when they say more than that someone is on it (BARE_HOLD_MAX), and a row that
 * says it was handed on only with threads_holding_ack in force and words of its own (readableWords).
 * With threads_holding_ack in force, holding words of any length are, a reply's part or not.
 * A result is always for him. Pure but for the switch.
 */
export function answerForHim(a: AnswerWords | undefined): boolean {
  if (!a) return false;
  // threads_holding_ack in force: holding words with words are his to read whatever wrote them (one
  // rule: a box with words has its Acknowledge); words filed before the switch came on read as read
  // (heldBeforeSwitch), so no old card comes back.
  if (holdingAckRead()) return (a.part === true || a.interim === true) && readableWords(a);
  if (a.part !== true) return false;
  return a.handedTo === undefined && (a.interim !== true || !bareHold(a.text));
}

/**
 * A reply he wrote himself (no agent's `by`, ThreadDelivery.by): it goes as his own message, is never
 * dropped for a close (thread-reply.ts), and only it can be answered with words for him
 * (unreadReplyOf). The one rule; threads-model.ts re-exports it. Pure.
 */
export function personsReply(m: { delivery?: { by?: string } }): boolean {
  return !m.delivery?.by || m.delivery.by === 'human';
}

/**
 * His reply has not reached the owner's session yet. Here, not in threads-model.ts (which re-exports
 * it), so ask-threads.ts reads it without an import cycle through the model. Pure.
 */
export function deliveryOpen(m: { delivery?: { state?: string } }): boolean {
  return m.delivery?.state === 'pending' || m.delivery?.state === 'claimed';
}

/**
 * His own words on a thread: a message he wrote himself (personsReply), never one a session filed
 * as his (`via: 'import'`, which keeps no author) nor a reply of his that never went. The one
 * reading of "his own words only": the decisions a task's threads carry read when he last wrote by
 * it (card-decision.ts threadDecisionsOf), and a quoted hand-off reads only these
 * (thread-hand-quote.ts). Pure.
 */
export function hisOwnMessage(m: { via?: string; delivery?: { by?: string; state?: string } }): boolean {
  return personsReply(m) && m.delivery?.state !== 'dropped' && m.via !== 'import';
}

/**
 * A message that may be his answer to a decision on its card: his own words, never ones typed in one
 * box of the card (`re`: about that box), but for another option of a decision he picked on there (`repick`), nor chat words kept beside its question (mayAnswer). Which decision it names and whether the words decide are
 * the reader's own test. The one reading, shared by ask-repeat.ts answersOn,
 * sessions/standing-asks.ts endedHow and card-pointer.ts. Pure.
 */
export function decisionReply(m: { via?: string; delivery?: { by?: string; state?: string }; text?: string; re?: unknown; repick?: unknown; beside?: true }): boolean {
  return hisOwnMessage(m) && mayAnswer(m) && (!m.re || !!m.repick) && !!m.text?.trim();
}

/** Words of his that may be an answer to a question they stand on: not kept beside it (asked-answer.ts, the one judge). Asked by every reader that takes his words since a question for its answer. Pure. */
export const mayAnswer = (m: { beside?: true }): boolean => !m.beside;

/** The decision such a message names: the one he answered, or whose pick he changed. Pure. */
export const decisionNamedIn = (m: { answers?: { ask_id: string }; repick?: { askId?: string } }): string | undefined => m.answers?.ask_id ?? m.repick?.askId;

/** The queue rows his message went as: its key in his own chat, and the rows (now or before) that carried his reply from a card above. Pure. */
export const rowsOf = (m: { key?: string; delivery?: { queued?: string; earlierRows?: readonly string[] } }): string[] => [m.key, m.delivery?.queued, ...(m.delivery?.earlierRows ?? [])].filter((r): r is string => !!r);
export const wentAs = (m: Parameters<typeof rowsOf>[0], row: string): boolean => rowsOf(m).includes(row);

/**
 * An exchange (thread-view.ts exchangesOf: his messages and the answer that covers them) holds a
 * reply for him he has not read: an answer for him (answerForHim) under words he typed, not known
 * (his Acknowledge of it, a later message of his after he could read it, his Acknowledge of the
 * card). The ONE reading of "there are words for him on it", whatever the thread's state: every
 * reader that decides whether the card is in his sight, or whether it has an Acknowledge, asks it
 * (tests/core/org/unread-reply-readers-guard.test.ts). Pure.
 */
export function unreadReplyOf(x: { messages: ReadonlyArray<{ via?: string; delivery?: { by?: string } }>; answer?: AnswerWords; known: boolean }): boolean {
  return !x.known && answerForHim(x.answer) && x.messages.some((m) => m.via !== 'letter' && personsReply(m));
}

/**
 * `m` was filed as his act on an answered card (ThreadMessage.act, threads-model.ts actOnAnswered): the one
 * reading of his act, for the server and the card face alike. Pure.
 */
export function actMarked(m: { act?: unknown }): boolean {
  return m.act === true;
}

/**
 * A message of his that asks for an answer at all: not a letter's, not his act (actMarked: his thanks or
 * receipt in any form, "ok, understood, thanks." or "makes sense" too, read by its mark first: review r33
 * r1, the card drew it as a question with no answer yet), not a plain reaction ("thanks, looks good"). Pure
 * but for the switch.
 */
export function asksAnswer(m: Pick<HisMessage, 'via' | 'text' | 'act'>): boolean {
  return m.via !== 'letter' && !actMarked(m) && !(m.text !== undefined && readsAsPlainReaction(m.text));
}

