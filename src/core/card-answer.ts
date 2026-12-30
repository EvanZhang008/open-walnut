/**
 * How a message that answers a task's own question from its card reads: the frame user-status.ts askAnswerText writes. A leaf, for
 * the reader of his Acknowledge (org/decision-ack.ts) asks it from modules user-status.ts itself is built on.
 */

/** His answer from a card (askAnswerText): `Answer to "<ask>": <words>`. */
export interface CardAnswer { ask: string; words: string }
const CARD_ANSWER_HEAD = 'Answer to "';
const CARD_ANSWER_MID = '": ';
/** How many ways one message is read at most (cardAnswerReadings). */
const CARD_READINGS_MAX = 8;

/**
 * Every way a message reads as a card answer, the shortest ask first; none when it is not one. The
 * writer (askAnswerText) quotes the ask as it is, so an ask that holds `": ` itself (a quoted name,
 * then a colon) can end at each `": ` of the message, and so can his words. A reader that knows the
 * asks he could be answering tries each (org/card-answer-thread.ts); one that only needs to know it
 * is a card answer takes the first (parseCardAnswer). Pure.
 */
export function cardAnswerReadings(text: string): CardAnswer[] {
  const t = text.trim();
  if (!t.startsWith(CARD_ANSWER_HEAD)) return [];
  const out: CardAnswer[] = [];
  for (let i = t.indexOf(CARD_ANSWER_MID, CARD_ANSWER_HEAD.length); i >= 0 && out.length < CARD_READINGS_MAX; i = t.indexOf(CARD_ANSWER_MID, i + 1)) {
    out.push({ ask: t.slice(CARD_ANSWER_HEAD.length, i).trim(), words: t.slice(i + CARD_ANSWER_MID.length).trim() });
  }
  return out;
}
