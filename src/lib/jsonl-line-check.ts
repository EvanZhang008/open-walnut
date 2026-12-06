/**
 * The check an incremental JSONL reader keeps of the last line it parsed: its length and its
 * first and last 64 characters. The next read finds that line again at its offset and compares
 * it before trusting that the file only grew (session-history.ts, session-changes.ts).
 *
 * The head and tail are own copies (lib/own-string.ts): the check outlives the read, and a cut of
 * the line shares the storage of the whole text it was cut from (a 1 to 4 MB window).
 */
import type { JsonlLineCheck } from '../core/types.js';
import { ownString } from './own-string.js';

export function jsonlLineCheckOf(line: string): JsonlLineCheck {
  return { len: line.length, head: ownString(line.slice(0, 64)), tail: ownString(line.slice(-64)) };
}

export function jsonlLineMatches(line: string, check: JsonlLineCheck): boolean {
  return line.length === check.len && line.slice(0, 64) === check.head && line.slice(-64) === check.tail;
}
