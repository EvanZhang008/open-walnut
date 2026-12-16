/**
 * The guidance lines the user himself deleted, in Walnut's own editors (the notes editor, the Files panel) as the
 * person in his own window: never put back (guidance-lost.ts). A line that sets a limit and leaves the file outside
 * the reflection's writes is put back once, as a node's rewrite may drop it to make room (2026-12-15 audit); his own
 * delete is his decision and stays out at once (Walnut VP, 12-16: one delete of his is enough). A node or an agent
 * writing the file never comes through here: only a write the route reads as the person's (person-caller.ts).
 */
import path from 'node:path';
import { log } from '../../../logging/index.js';
import { normalizeForQuote } from './judge.js';
import { guidanceFileOf, parseGuidance } from './records.js';
import { updateReflectionState } from './state.js';

/** Lines remembered per node. */
export const USER_REMOVED_MAX = 500;

/** The node whose team guidance file `filePath` is, or null. */
export function guidanceNodeOf(filePath: string): string | null {
  if (path.basename(filePath) !== 'guidance.md') return null;
  const id = path.basename(path.dirname(filePath));
  try {
    return path.resolve(guidanceFileOf(id)) === path.resolve(filePath) ? id : null;
  } catch {
    // Not a task id: no node's file.
    return null;
  }
}

/** The guidance lines of `before` that `after` has no more, normalized. Pure. */
export function guidanceLinesRemoved(before: string | null, after: string): string[] {
  if (!before) return [];
  const kept = new Set(parseGuidance(after).map((l) => normalizeForQuote(l.text)));
  return [...new Set(parseGuidance(before).map((l) => normalizeForQuote(l.text)).filter((k) => k && !kept.has(k)))];
}

/** After the person saved `filePath`: the guidance lines the save deleted are his, kept out. Answers how many. */
export async function notePersonGuidanceEdit(filePath: string, before: string | null, after: string, nowMs = Date.now()): Promise<number> {
  const nodeId = guidanceNodeOf(filePath);
  if (!nodeId) return 0;
  const removed = guidanceLinesRemoved(before, after);
  if (!removed.length) return 0;
  await updateReflectionState(nodeId, (s) => {
    s.userRemoved = [...new Set([...(s.userRemoved ?? []), ...removed])].slice(-USER_REMOVED_MAX);
  }, nowMs);
  log.task.info('reflection: the user deleted guidance lines himself', { nodeId, lines: removed.length });
  return removed.length;
}
