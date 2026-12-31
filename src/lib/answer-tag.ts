/**
 * The mark an agent writes above words that are the answer when it goes on working after them.
 *
 * Only the last words of a turn stay open in the chat; plain words before more work fold with its steps
 * (web/src/components/sessions/fold-rows.ts). Whether such words are the answer cannot be read off them, so
 * the agent says it (session-context.ts asks for it, on a line of its own). Agents write tags in other forms too,
 * so the mark counts and goes in each: alone on its line, self-closing, with the words after it, with a closing
 * tag behind them. internal-lines.ts takes it out of what every screen shows and reads it (hasAnswerMark); a saved
 * row keeps it among its `hidden` lines, a streaming one in its text. A leaf: reply-parts.ts reads it too.
 * iOS: InternalLines.swift, the same cases (tests/fixtures/internal-lines/cases.json). Pure.
 */
export const ANSWER_MARK = '<walnut-answer>';
/** What every form of the mark holds: the cheap test before a text is read line by line. */
export const ANSWER_TAG = '<walnut-answer';
const CLOSING = '</walnut-answer>';

/** A line that opens an answer: the mark first on it, whatever stands behind. */
const OPENS = /^\s{0,3}<walnut-answer(?![A-Za-z0-9_-])[^>\n]*>/u;
const AT_START = /^(\s{0,3})(?:<\/?walnut-answer(?![A-Za-z0-9_-])[^>\n]*>\s*)+/u;
/** A closing tag anywhere on a line, but for one in backticks: that is someone writing about it. */
const CLOSES = /(?<!`)<\/walnut-answer\s*>/gu;

export const opensAnswer = (line: string): boolean => OPENS.test(line);
/** The words under the mark, down to the end of `text`; '' with no mark. Pure. */
export function wordsUnderMark(text: string): string {
  const lines = text.includes(ANSWER_TAG) ? text.split('\n') : [], at = lines.findIndex(opensAnswer);
  return at < 0 ? '' : lines.slice(at).map(cutAnswerTags).join('\n').trim();
}
/** The line without any tag of the mark. */
export const cutAnswerTags = (line: string): string => line.replace(AT_START, '$1').replace(CLOSES, '');
/** The line, still coming in, without a closing tag that is not whole yet. */
export function cutClosingSoFar(line: string): string {
  const at = line.lastIndexOf('<');
  return at >= 0 && CLOSING.startsWith(line.slice(at)) ? line.slice(0, at) : line;
}
