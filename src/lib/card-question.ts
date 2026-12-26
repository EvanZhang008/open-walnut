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

const key = (s: string): string => s.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
/** The bold question a line opens with says again what he wrote (`his`: his messages on the card, where the reader has them). */
const saysHis = (line: string, his: readonly string[]): boolean => { const q = key(BOLD_QUESTION.exec(line)?.[1] ?? ''); return !!q && his.some((m) => ` ${key(m)} `.includes(` ${q} `)); };

/** The lines of `words` that are the agent's to him: none that says his own question again. */
const ownLines = (words: string, his: readonly string[]): string[] => words.split('\n').filter((l) => !HIS_QUESTION.test(l) && !saysHis(l, his));

/** The bold question `words` put to him, the last one: what stands before it leads up to it. Pure. */
export const boldQuestionIn = (words: string, his: readonly string[] = []): string | undefined =>
  ownLines(words, his).map((l) => BOLD_QUESTION.exec(l)?.[1]!.trim()).filter((q): q is string => !!q).pop();

/** `words` put any question to him, by its mark; his own said again, a link's and code's are none. Pure. */
export const asksHimIn = (words: string, his: readonly string[] = []): boolean => ownLines(words, his).some((l) => /[?\uff1f]/.test(l.replace(LINK_OR_CODE, ' ')));

/** A decision line with no ask= of its own (`words`: those above it, or its summary). Pure. */
export const namesNoQuestion = (c: Pick<CardTag, 'ask' | 'latest' | 'title'>, words: string): boolean =>
  c.ask === c.latest || c.ask === c.title || c.ask === boldQuestionIn(words);

/**
 * The line as every reader reads it: its question is the one its words ask, where it gave none. Read again on its thread
 * (`his`), a question of his the words say again is taken off it: "**Does it smell?** No." asks him nothing. Pure.
 */
export const withItsQuestion = (c: CardTag, words: string, his: readonly string[] = []): CardTag => {
  const said = c.summary?.trim() || words;
  if (c.state !== 'needs' || !namesNoQuestion(c, said)) return c;
  const ask = boldQuestionIn(said, his) ?? c.latest ?? c.title;
  return ask && ask !== c.ask ? { ...c, ask } : c;
};
