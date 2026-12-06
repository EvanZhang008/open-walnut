/**
 * What an answer under a message of his is, read the same everywhere (threads_reply_is_card): the
 * server's writer (thread-answer-write.ts), the view (thread-view.ts, thread-card-entries.ts), the
 * settle rule, the answered check, the ops and the web. Pure: the web bundles it.
 *
 *  - isInterim: the answer is a holding part (a line in working or waiting said "on it"), not the result.
 *  - heldOpen: such an answer, whatever the thread's state: his question still waits for its answer,
 *    and the node owes it (review round 3, M3: on a card the node called answered or done a held
 *    question kept no waiting row and no reminder, and nobody owed it).
 *  - waitsForAnswer: no answer, or a held one: what every "is his word still owed" reader asks.
 *  - mayFillHeld: the one rule for what may take a holding answer's place, read from the thread itself
 *    (review round 3, M1 and S1): never while a newer message of his there still waits for its own
 *    answer, except one held by the very same words (one part held them together, so one result fills
 *    them together). A plain reaction ("ok, thanks") is no question that waits.
 *  - asksAnswer: a message of his that asks for an answer at all: not a letter's, not a plain reaction
 *    (the fill rule above and the status answer's answered check, status-thread-line.ts answerInReply).
 *  - answerShareable: a whole reply may be "one reply to this and another thread"; a part never.
 *  - answerForHim: the answer has words for him to read: written as a reply's part (with the switch
 *    on, so older answers never count), not a hand-off row, and not bare holding words.
 *  - bareHold: words above a working or waiting line that only say someone is on it (measured).
 *  - personsReply: a reply he wrote himself, not one an agent sent in his place (ThreadDelivery.by).
 *  - unreadReplyOf: an exchange holds such words under his typed message and he has not read them.
 */
import { readsAsPlainReaction } from './plain-reaction.js';

interface WithAnswer { answer?: { interim?: boolean; part?: boolean } }
/** A message of his as the fill rule reads it. */
interface HisMessage { id: string; at: string; via?: string; text?: string; answer?: { interim?: boolean; part?: boolean; at?: string; text?: string } }

/** The answer is a holding part (ThreadAnswer.interim, written only beside `part`). Pure. */
export function isInterim(x: WithAnswer): boolean {
  return x.answer?.interim === true;
}

/** A thread as the held rule reads it: its state, its messages and the mark of a state its node's line moved. */
interface HoldThread { state?: string; lineState?: string; messages?: ReadonlyArray<{ at?: string; readAt?: string; answer?: { interim?: boolean; at?: string; text?: string; handedTo?: readonly string[] } }> }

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
 * A message of his with no answer at all is never replaced. Pure.
 */
export function holdReplaced(t: HoldThread, m: { answer?: { interim?: boolean; at?: string; text?: string; handedTo?: readonly string[] } }): boolean {
  const a = m.answer;
  if (!a?.at || t.state !== 'answered' || !t.lineState) return false;
  if (!isInterim(m) && a.handedTo === undefined) return false;
  const all = t.messages ?? [];
  const held = all.filter((o) => o.answer?.at === a.at && o.answer?.text === a.text && !!o.at).map((o) => Date.parse(o.at!));
  const sameRequest = (at?: string) => !!at && held.some((h) => Math.abs(Date.parse(at) - h) <= SAME_REQUEST_MS);
  const results = all.filter((o) => !!o.answer?.at && o.answer.interim !== true && o.answer.handedTo === undefined && o.answer.at > a.at! && sameRequest(o.at)).map((o) => o.answer!.at!);
  if (!results.length) return false;
  const resultAt = results.sort().pop()!;
  const readAt = all.map((o) => o.readAt ?? '').filter((r) => r >= resultAt).sort().pop();
  return !!readAt && t.lineState > readAt;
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
 * When he sent his newest message that has an answer of its own (holding words are none: heldOpen),
 * '' when none: a message of his sent after it with no answer still waits for its own. Read by his
 * messages' own times, never by their place in the store (a message filed later with a past time,
 * thread_file) nor by an answer's time (a question he sent while the turn ran, queued behind it, was
 * sent before that turn's answer to the one before it was filed; review of 2026-12-06). The ONE
 * reading of "answered up to where" for the card (thread-view.ts cardView, reply option) and the
 * sweep (thread-ended.ts hisWordOpen). Pure.
 */
export function answeredUpTo(t: HoldThread & { messages: ReadonlyArray<{ at: string; answer?: { interim?: boolean; at?: string; text?: string; handedTo?: readonly string[] } }> }): string {
  let upTo = '';
  for (const m of t.messages) if (m.answer && !heldOpen(t, m) && m.at > upTo) upTo = m.at;
  return upTo;
}

/**
 * His message still waits for its answer: none under it, or only holding words (heldOpen). The one
 * reading of "it has its answer" for every reader that decides whether something of his is still
 * owed (review round 2, M3). Pure.
 */
export function waitsForAnswer(t: { state?: string }, m: WithAnswer): boolean {
  return !m.answer || heldOpen(t, m);
}

/** One part held both: the same holding words, written at the same time (one turn's line). Pure. */
function heldTogether(a: HisMessage, b: HisMessage): boolean {
  return isInterim(a) && isInterim(b) && a.answer!.at === b.answer!.at && a.answer!.text === b.answer!.text;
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
 * Words above a working or waiting line that only say someone is on it (BARE_HOLD_MAX). The one
 * reading of "bare holding words" for both its readers: whether an answer under his message is words
 * for him (answerForHim), and whether a part becomes its thread's description when the turn answered
 * no message of his there (reply-part.ts partWords). Pure.
 */
export function bareHold(text: string | undefined): boolean {
  return Array.from((text ?? '').trim()).length < BARE_HOLD_MAX;
}

/** An answer as answerForHim reads it. `handedTo`: the row of a turn that handed his request on (ThreadAnswer.handedTo, thread-handed-on.ts). */
interface AnswerWords { text?: string; part?: boolean; interim?: boolean; handedTo?: readonly string[] }

/**
 * The answer has words for him to read (threads_reply_is_card): a reply's part (only the switch
 * writes `part`, so an answer written before it never counts and no pile of old cards comes back),
 * never a row that says it was handed on, and holding words only when they say more than that
 * someone is on it (BARE_HOLD_MAX). A result is always for him. Pure.
 */
export function answerForHim(a: AnswerWords | undefined): boolean {
  if (!a || a.part !== true || a.handedTo !== undefined) return false;
  return a.interim !== true || !bareHold(a.text);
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
 * His own words on a thread: a message he wrote himself (personsReply), never one a session filed
 * as his (`via: 'import'`, which keeps no author) nor a reply of his that never went. The one
 * reading of "his own words only": the decisions a task's threads carry read when he last wrote by
 * it (thread-report-ask.ts threadDecisionsOf), and a quoted hand-off reads only these
 * (thread-hand-quote.ts). Pure.
 */
export function hisOwnMessage(m: { via?: string; delivery?: { by?: string; state?: string } }): boolean {
  return personsReply(m) && m.delivery?.state !== 'dropped' && m.via !== 'import';
}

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

/** A message of his that asks for an answer at all: not a letter's, not a plain reaction ("thanks, looks good"). Pure. */
export function asksAnswer(m: Pick<HisMessage, 'via' | 'text'>): boolean {
  return m.via !== 'letter' && !(m.text !== undefined && readsAsPlainReaction(m.text));
}

/**
 * May this answer be "one reply to this and another thread" (thread-view.ts sharedAnswers, the
 * settle rule's shared_answer)? A whole reply filed under messages in several threads may; a reply's
 * part (ThreadAnswer.part) is its own thread's words, never shared, even where two lines shared them. Pure.
 */
export function answerShareable(a: { part?: boolean } | undefined): boolean {
  return !!a && !a.part;
}
