/**
 * A line of an agent's own list of thread ids and states (`th-<id>: needs | <words> | unknown`). The strip of
 * Walnut's lines (internal-lines.ts stripInternalLines) reads it to pair the wrapper tag lines around a kept
 * thread block; such a list itself shows as the agent wrote it. Pure and shared with the web client; the
 * patterns it shares with the strip are thread-line-patterns.ts.
 */
import { ID_FIRST, TABLE_OR_QUOTE, THREAD_AFTER_ID, THREAD_ID, THREAD_STATE, THREAD_TAG_LINE, TITLE_FIRST, TITLE_ID_CLOSE } from './thread-line-patterns.js';

/**
 * A line of an agent's own thread list: a thread's id first (or a short title, the id in brackets and
 * a colon), its state, then fields after a `|` or a `\u00b7`. Never inside inline code. Pure.
 */
export function isThreadListLine(line: string): boolean {
  const after = afterIdOf(line);
  if (after === null) return false;
  const state = THREAD_STATE.exec(after);
  return state !== null && LIST_FIELDS.test(after.slice(state[0].length));
}
/** The words after a list line's id (its title and separators off); null for no such line. */
function afterIdOf(line: string): string | null {
  const m = THREAD_ID.exec(line);
  if (!m || TABLE_OR_QUOTE.test(line) || THREAD_TAG_LINE.test(line)) return null;
  const before = line.slice(0, m.index);
  const rest = line.slice(m.index + m[0].length);
  // An id inside inline code that runs on past it is code: the format written as an example.
  if ((before.split('`').length - 1) % 2 === 1 && rest.indexOf('`') > 0) return null;
  if (ID_FIRST.test(before)) return rest.slice(THREAD_AFTER_ID.exec(rest)?.[0].length ?? 0);
  const close = TITLE_FIRST.test(before) ? TITLE_ID_CLOSE.exec(rest) : null;
  return close ? rest.slice(close[0].length) : null;
}
const LIST_FIELDS = /^\s*[|\u00b7]/u;
