/**
 * The guidance lines the user himself deleted, in Walnut's own editors (the notes editor, the Files panel) as the
 * person in his own window: his decision, so the node is told never to write them again (nightly.ts). A node or an
 * agent writing the file never comes through here: only a write the route reads as the person's (person-caller.ts).
 */
import path from 'node:path';
import { log } from '../../../logging/index.js';
import { guidanceFileOf, linesGone, parseGuidance } from './guidance-file.js';
import { updateReflectionState, type ReflectionState } from './state.js';

/** As the older release keyed a line it must not put back (its normalizeForQuote). */
export const olderKey = (s: string): string => s.normalize('NFKC').replace(/[\u2018\u2019\u201c\u201d"'`*_]/g, '').replace(/\s+/g, ' ').trim().toLowerCase();

/** How many lines only an older release remembered the first note names, the newest. */
const OLDER_TOLD_MAX = 20;
/** The lines he deleted; before this release's first note, the ones an older release kept (as its keys: lower case). */
export const hisDeletedOf = (s: ReflectionState): NonNullable<ReflectionState['hisDeleted']> =>
  s.hisDeleted ?? (s.userRemoved ?? []).slice(-OLDER_TOLD_MAX).map((text) => ({ at: '', text }));

/** A line in the guidance now is no line he wants out: he put it back, or it was undone. */
export function forgetPutBack(s: ReflectionState, lines: readonly string[]): void {
  const now = new Set(lines.map(olderKey));
  s.hisDeleted = hisDeletedOf(s).filter((x) => !now.has(olderKey(x.text)));
  if (s.userRemoved) s.userRemoved = s.userRemoved.filter((k) => !now.has(k));
}

/** The editor saves while he types: a line he added this short a time ago and changed again was never a rule. */
const TYPING_MS = 3600_000;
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

/** After the person saved `filePath`: the guidance lines the save deleted are his. Answers how many. */
export async function notePersonGuidanceEdit(filePath: string, before: string | null, after: string, nowMs = Date.now()): Promise<number> {
  const nodeId = guidanceNodeOf(filePath);
  if (!nodeId || !before) return 0;
  const texts = (t: string) => parseGuidance(t).map((l) => l.text);
  const [was, now] = [texts(before), texts(after)];
  const added = linesGone(now, was);
  const removed = linesGone(was, now);
  if (!removed.length && !added.length) return 0;
  const at = new Date(nowMs).toISOString();
  let gone: string[] = [];
  await updateReflectionState(nodeId, (s) => {
    const typed = (s.hisAdded ?? []).filter((x) => nowMs - Date.parse(x.at) < TYPING_MS);
    gone = linesGone(removed, typed.map((x) => x.text));
    s.hisAdded = [...typed, ...added.map((text) => ({ at, text }))].slice(-USER_REMOVED_MAX);
    s.hisDeleted = [...hisDeletedOf(s), ...gone.map((text) => ({ at, text }))].slice(-USER_REMOVED_MAX);
    s.userRemoved = [...new Set([...(s.userRemoved ?? []), ...gone.map(olderKey)])].slice(-USER_REMOVED_MAX);
    forgetPutBack(s, now);
  });
  if (!gone.length) return 0;
  log.task.info('reflection: the user deleted guidance lines himself', { nodeId, lines: gone.length });
  return gone.length;
}
