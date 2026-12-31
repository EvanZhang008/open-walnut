/**
 * The line an agent writes above words that are the answer when it goes on working after them.
 *
 * Only the last words of a turn stay open in the chat; plain words before more work fold with its steps
 * (web/src/components/sessions/fold-rows.ts). Whether such words are the answer cannot be read off them, so
 * the agent says it (session-context.ts asks for it). The form is an opening tag of Walnut's on a line of its
 * own, which every screen and the phone already take out of a reply (internal-lines.ts isWrapper): a saved row
 * keeps it among its `hidden` lines, a streaming one in its text.
 */
import { codeLinesOf } from './internal-lines.js';

export const ANSWER_MARK = '<walnut-answer>';

/** Whether a reply's lines (as written, or the hidden ones of its row) hold the mark, outside code. Pure. */
export function hasAnswerMark(lines: string | undefined): boolean {
  if (!lines?.includes(ANSWER_MARK)) return false;
  const all = lines.split('\n');
  const code = codeLinesOf(all);
  return all.some((l, i) => !code[i] && l.trim() === ANSWER_MARK);
}
