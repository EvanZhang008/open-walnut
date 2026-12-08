/**
 * A turn end the leader hears late, twice, or behind a newer one (docs/reference/threads.md, "Every
 * turn end is filed once"). Its reply is filed on its threads exactly once, through the one entry
 * (reply-card.ts turnEndedWith), whenever and however the leader learns of it: a host's fact read
 * back minutes later (BusEvent.late), several ends after a reconnect or a restart, an end no result
 * announced (sessions/turn-end-announcers.ts), the same end heard twice.
 *
 *   once    each end is known by its identity: the words it is read with, the chat messages it
 *           streamed (replyIds) and the runner's turn it names (turnGen). The same identity heard
 *           again is read as words already heard (no line, no part), never by time alone. In
 *           memory: the channel applies a host's fact once by its sequence (channel.ts), and a
 *           restart's own settle carries no words, so a restart repeats no end with words.
 *   order   an end older than one already heard (`outrun`: a newer end of the session is known,
 *           sessions/turn-ends.ts) never writes over what was written on a thread after it ended:
 *           its state line, latest line, title and decision line there are refused (`newer`), while
 *           its part is still filed under his message it answers, and its merge, under and close
 *           lines still run where the threads are open (writtenSince below).
 */
import { wordsKey } from '../session-hooks/derive/session.js';
import { log } from '../../logging/index.js';
import { NO_LINE_REPLY } from './thread-known.js';
import type { OrgThread, ThreadsFile } from './threads-model.js';

/** What tells one turn end from another. */
export interface TurnEndIdentity {
  /** The words the end is read with (turnEndWords: the result's text, else its last message). */
  words: string;
  /** The turn's own chat messages (derive/session.ts replyIds). */
  ids?: readonly string[];
  /** The runner's turn (ClaudeCodeSession turnGen), when the end names it. */
  gen?: number;
  /** When it ended (ms). */
  endedMs: number;
}

interface Heard { key: string; ids: readonly string[]; gen?: number; endedMs: number }

/**
 * Two hearings of one end are at most this far apart in their end times: a result and a settle of
 * one turn, a fact said again. Only with the same words and no message or turn that tells them apart.
 */
export const SAME_END_WINDOW_MS = 15 * 60_000;
/** Ends kept per session, and sessions kept. */
const KEPT = 8;
const SESSIONS_MAX = 500;
const heard = new Map<string, Heard[]>();

/** The same end: the same words, and the same turn or a message in common (neither known: close in time). Pure. */
export function sameEnd(a: Heard, b: Heard): boolean {
  if (a.key !== b.key || Math.abs(a.endedMs - b.endedMs) > SAME_END_WINDOW_MS) return false;
  if (a.gen !== undefined && b.gen !== undefined) return a.gen === b.gen;
  if (a.ids.length && b.ids.length) return a.ids.some((id) => b.ids.includes(id));
  return true;
}

/**
 * Was this end of `sessionId` heard already? Answers true for a second hearing (one row, `taskId` on
 * it); a first one is kept. An end with no words is never kept (it reads no line).
 */
export function heardAgain(sessionId: string, id: TurnEndIdentity, taskId?: string): boolean {
  if (!id.words.trim()) return false;
  const me: Heard = { key: wordsKey(id.words), ids: [...(id.ids ?? [])], ...(id.gen !== undefined ? { gen: id.gen } : {}), endedMs: id.endedMs };
  const was = heard.get(sessionId) ?? [];
  if (was.some((h) => sameEnd(h, me))) {
    log.task.info('reply card lines: a turn end heard again, read once', { taskId, sessionId, chars: id.words.length });
    return true;
  }
  heard.delete(sessionId);
  heard.set(sessionId, [...was, me].slice(-KEPT));
  if (heard.size > SESSIONS_MAX) heard.delete(heard.keys().next().value!);
  return false;
}

/** When a thread was last written by anyone but his messages: a summary, a latest line, a line's state or words, a decision, a done. */
function writeStamps(t: OrgThread): string[] {
  return [t.replyAt, t.latest_at, t.lineState, t.needsAt, t.doneAt, t.lineReplyAt === NO_LINE_REPLY ? undefined : t.lineReplyAt].filter((v): v is string => !!v);
}

/**
 * The threads of `file` written after `endedAt` (ISO): what a newer turn, an op or anyone else wrote
 * there since the end that is read now. Read before that end's own writes. Pure.
 */
export function writtenSince(file: ThreadsFile, endedAt: string): Set<string> {
  return new Set(file.threads.filter((t) => writeStamps(t).some((at) => at > endedAt)).map((t) => t.id));
}

/** Tests only: forget every end heard, as a restart does. */
export function resetTurnEndsHeard(): void {
  heard.clear();
}
