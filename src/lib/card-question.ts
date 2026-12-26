/**
 * Which question a decision line asks: one rule for every reader of a line, the turn's end and the web alike
 * (card-merge-line.ts setParts, card-chat-pieces.ts). In this order:
 *
 *   1. the line's own ask="...";
 *   2. the bold question its words put to him ("**Which paint goes on the shed door?** ...");
 *   3. its `latest`, else its `title`: what is newest on the card, and no question of its own (card-tag.ts).
 *
 * A line with only the third names no question. Whether it asks a decision the card holds already, whose own question then
 * stays, is the writer's to say (core/org/reply-card-decision.ts). 2026-12-26: "Pick the paint", a card's newest line,
 * took the place of the question it repeated. Pure, no imports of the store: the web reads it too.
 */
import type { CardTag } from './card-tag-types.js';

const LINK_OR_CODE = /https?:\/\/\S+|`[^`]*`/g;
/** The head an answer takes: his own question said again (thread-rules.ts REQUEST_RULE), "You asked:" or "You asked me to:" in his language. It asks him nothing. */
const HIS_QUESTION = /^[\s>*_#-]*(?:you asked\b|\u4f60\u95ee|\u4f60\u8ba9\u6211)/i;
const BOLD_QUESTION = /^\s*(?:\*\*|__)([^*_]*[?\uff1f])\s*(?:\*\*|__)/;

const ownLines = (words: string): string[] => words.split('\n').filter((l) => !HIS_QUESTION.test(l));

/** The bold question `words` put to him, the last one: what stands before it leads up to it. Pure. */
export const boldQuestionIn = (words: string): string | undefined =>
  ownLines(words).map((l) => BOLD_QUESTION.exec(l)?.[1]!.trim()).filter((q): q is string => !!q).pop();

/** `words` put any question to him, by its mark; his own said again, a link's and code's are none. Pure. */
export const asksHimIn = (words: string): boolean => ownLines(words).some((l) => /[?\uff1f]/.test(l.replace(LINK_OR_CODE, ' ')));

/** A decision line with no ask= of its own (`words`: those above it, or its summary). Pure. */
export const namesNoQuestion = (c: Pick<CardTag, 'ask' | 'latest' | 'title'>, words: string): boolean =>
  c.ask === c.latest || c.ask === c.title || c.ask === boldQuestionIn(words);

/** The line as every reader reads it: its question is the one its words ask, where it gave none. Pure. */
export const withItsQuestion = (c: CardTag, words: string): CardTag => {
  const ask = c.state === 'needs' && (c.ask === c.latest || c.ask === c.title) ? boldQuestionIn(c.summary?.trim() || words) : undefined;
  return ask ? { ...c, ask } : c;
};
