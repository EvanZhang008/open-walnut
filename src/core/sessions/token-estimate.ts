/**
 * How many tokens a text is to a model, estimated from the characters alone: what an engine switch or a
 * move weighs a conversation with before it says the new session has room for it.
 *
 * Counted by what the text is made of, never by its length: a tokenizer spends about a token on a word but
 * also on a bracket or three digits, so code, JSON and logs hold up to twice the tokens of prose of the same
 * length. One rate for all of it (3.5 characters a token) called such a conversation half its size, and it
 * went along whole into a window it did not fit. The weights are fitted to the input tokens the Claude 5
 * models report (Haiku 5.5, Sonnet 5.6 and Opus 5.6 count alike) over source, docs, JSON, logs, diffs and prose
 * in a dozen languages; tests/core/token-estimate.test.ts holds counts to check them by. Another vendor's
 * tokenizer may spend fewer, so what fits its window is asked of carryBudget (engine-switch-context.ts).
 */

/** A word (a run of ASCII letters, one camelCase part at a time) and each letter of it past the fifth. */
const WORD = 1.3;
const LONG_WORD_LETTER = 0.5;
const LONG_WORD = 5;
/** Up to three digits in a row. */
const DIGITS = 1.2;
/** An ASCII sign, and each repeat of the one before it (a rule of dashes is cheap). */
const SIGN = 1;
const SIGN_AGAIN = 0.1;
/** A line break with the indent after it, a wide gap, or the space before a number; one between words is free. */
const BREAK = 1.2;
/** Han, kana and their punctuation; a Hangul syllable takes more. */
const CJK = 1.2;
const HANGUL = 1.5;
/** A letter of any other script, or a symbol. */
const OTHER = 0.7;
/** A character past the first plane (emoji, rare Han), which is two UTF-16 units. */
const ASTRAL = 3;

const enum Kind { Start, Lower, Upper, Digit, Sign, Space, Line, Other }

function kindOf(c: number): Kind {
  if (c >= 97 && c <= 122) return Kind.Lower;
  if (c >= 65 && c <= 90) return Kind.Upper;
  if (c >= 48 && c <= 57) return Kind.Digit;
  if (c === 32 || c === 9) return Kind.Space;
  if (c === 10 || c === 13) return Kind.Line;
  return c < 128 ? Kind.Sign : Kind.Other;
}

function otherCost(c: number): number {
  if (c >= 0xd800 && c <= 0xdbff) return ASTRAL;
  if (c >= 0xdc00 && c <= 0xdfff) return 0; // the second half of the pair above
  if (c >= 0xac00 && c <= 0xd7af) return HANGUL;
  const cjk = (c >= 0x3000 && c <= 0x9fff) || (c >= 0xf900 && c <= 0xfaff) || (c >= 0xff00 && c <= 0xffef);
  return cjk ? CJK : OTHER;
}

export function estimateTokens(text: string): number {
  let tokens = 0;
  let prev = Kind.Start;
  let run = 0; // characters of the current word, number or gap so far
  for (let i = 0; i < text.length; i++) {
    const c = text.charCodeAt(i);
    const kind = kindOf(c);
    switch (kind) {
      case Kind.Lower:
      case Kind.Upper:
        // "fooBar" is two words, "Foo" and "HTTP" are one each.
        if (prev === kind || (kind === Kind.Lower && prev === Kind.Upper)) {
          if (++run > LONG_WORD) tokens += LONG_WORD_LETTER;
        } else { run = 1; tokens += WORD; }
        break;
      case Kind.Digit:
        if (prev === Kind.Digit) { if (++run % 3 === 1) tokens += DIGITS; }
        else { tokens += DIGITS + (prev === Kind.Space && run === 1 ? BREAK : 0); run = 1; }
        break;
      case Kind.Sign:
        tokens += prev === Kind.Sign && c === text.charCodeAt(i - 1) ? SIGN_AGAIN : SIGN;
        break;
      case Kind.Space:
        // An indent went with its line break; a second space makes a gap.
        if (prev === Kind.Line) run = 2;
        else if (prev === Kind.Space) { if (++run === 2) tokens += BREAK; }
        else run = 1;
        break;
      case Kind.Line:
        if (prev !== Kind.Line) tokens += BREAK;
        break;
      default:
        tokens += otherCost(c);
    }
    prev = kind;
  }
  return Math.ceil(tokens);
}

/** The end of `text` that weighs at most `tokens`: weighed again after each cut, for its parts are not equally dense (a prose start, a JSON end). */
export function endWithin(text: string, tokens: number): string {
  let end = text;
  for (let weighs = estimateTokens(end); weighs > tokens && end; weighs = estimateTokens(end)) {
    end = end.slice(Math.ceil(end.length * (1 - (0.99 * Math.max(0, tokens)) / weighs)));
  }
  return end.replace(/^[\udc00-\udfff]/, '');
}
