/**
 * Which thread a chat message belongs to, as the chat shows it under the message (experiment
 * `reply_thread_line`). Without it a reply does not show which message it answered, and the node knows
 * a thread the chat does not show. Pure, shared by the server's read step
 * (reply-thread-index.ts) and the web chat.
 *
 * The thread of his message is the one Walnut filed it under: the `threads` hint it carried to the
 * node names it (thread-capture.ts threadHintText), so the line says exactly what the node was
 * told, never a second guess. The node's answer belongs to the thread of the message it answers.
 *
 * Only a message he sent ON a thread carries the line: a card's box, its choice, a Follow up, a
 * reply on a task's card (the send named the thread, thread-capture.ts followUp). A message he only
 * typed in the chat is filed too, for the node, but it answered nothing, so it shows as a plain
 * message (until 2026-11-20 plain chat messages were also shown as replies to a thread).
 * One rule, here, for every client: the server serves `thread` only
 * then, so the web, the phone and the quick bar read it the same way, old rows included.
 */

import { isEngineRow } from '../sessions/engine-error-row.js';

/** The thread a chat row carries (additive `thread` on history and transcript rows). */
export interface ReplyThread {
  id: string;
  /** Its title now (read when the row was served); the title it had when filed if it is gone. */
  title?: string;
  /** The task that holds it now, when that is not the chat's own (it moved, or it is a task's below). */
  node?: string;
  /** Closed (acknowledged, dropped or moved on): it still opens. */
  closed?: true;
  /** Not in the threads of the task it was filed on (swept a week after it closed, or moved on longer ago than its record is kept): a click asks every task (web useOpenReplyThread). */
  gone?: true;
  /** The page's own, never served: not in this chat's list, so where it lives is still to be asked (web thread-elsewhere.ts). It opens as any thread does. */
  away?: true;
  /**
   * An answer row's entry (`thread` or one of `wrote`) only, and only when it differs from the row's
   * own time: when its turn's write on this thread was filed (the turn mark placed on this row,
   * turn-wrote.ts; a reply's part is filed as the answer at that time, reply-part-answers.ts). The
   * chat's card finds the reply of a row from before `replies` by it. An older client ignores it.
   * Compared with the answer's `at`, never ThreadAnswer.filedAt (the leader's write stamp, another time).
   */
  turnAt?: string;
  /** An answer row's entry: the ids of the replies the turn's words were filed as there (TurnWrite.replies), so the chat's card finds its own. */
  replies?: string[];
  /** And of the turn's other answers there, each under another Request (TurnWrite.beside). */
  beside?: string[];
}

/** A hint as a row carries it (hints/hint-format.ts CarriedHint). */
interface HintLike { kind: string; text: string }

const ID = '(th-[A-Za-z0-9]+)';
const TITLE = '"((?:[^"\\\\]|\\\\.)*)"';
/** Every way threadHintText begins: the thread id, then its title when the text names it. */
const HEAD_RE = new RegExp(`^(?:his reply in thread|a follow-up in thread|already filed under thread|filed under thread|filed as new thread) ${ID}(?: ${TITLE})?`);
const TASK = '([A-Za-z0-9][A-Za-z0-9_.:-]*)';
const BELOW_RE = new RegExp(` \\(${TASK}\\), a task below you:`);
const MOVED_RE = new RegExp(` \\(${TASK}\\) with its work:`);

/** The heads of a hint for a message sent on a thread (followUp), not one Walnut filed by itself. */
const SENT_ON_RE = /^(?:his reply in thread|a follow-up in thread) /;

/** Did the send itself name the thread (his answer on it), not Walnut's filing of plain chat? */
export function sentOnThread(text: string): boolean {
  return SENT_ON_RE.test(text.trim());
}

/** The thread a `threads` hint's text names (the reverse of thread-capture.ts threadHintText). */
export function threadOfHintText(text: string): ReplyThread | null {
  const m = HEAD_RE.exec(text.trim());
  if (!m) return null;
  let title: string | undefined;
  if (m[2] !== undefined) {
    try { title = JSON.parse(`"${m[2]}"`) as string; } catch { title = m[2]; }
  }
  const node = BELOW_RE.exec(text)?.[1] ?? MOVED_RE.exec(text)?.[1];
  return { id: m[1]!, ...(title ? { title } : {}), ...(node ? { node } : {}) };
}

/**
 * The thread a user row answered: its `threads` hint's, when he sent it on that thread. Null when it
 * carried none, or when Walnut only filed a message he typed in the chat (see the header).
 */
export function threadOfHints(hints: readonly HintLike[] | undefined): ReplyThread | null {
  const hint = hints?.find((h) => h.kind === 'threads');
  return hint && sentOnThread(hint.text) ? threadOfHintText(hint.text) : null;
}

/** The key of his queued messages no thread took yet (his message is chat until a thread takes it: thread-capture.ts threadHintText). */
export const HELD_CHAT = '';

/** The thread a queue row's `threads` hint names, HELD_CHAT when it names none; undefined for a row with no such hint (not his). */
export function queueKeyOf(hints: readonly HintLike[]): string | undefined {
  const hint = hints.find((h) => h.kind === 'threads');
  return hint && (threadOfHintText(hint.text)?.id ?? HELD_CHAT);
}

/** The shape the carry reads (a history row). */
export interface CarryRow {
  role: 'user' | 'assistant' | 'system' | string;
  text?: string;
  injected?: boolean;
  cliError?: boolean | true;
}

/**
 * The node's answer to each of his filed messages: the last row with words of the stretch that
 * follows a message he sent, until the next message sent in (his or anyone's). Two messages before
 * one answer: the answer goes with the later one. Returns row index → that message's thread.
 */
export function answerThreads<R extends CarryRow, T>(rows: readonly R[], threadOf: (row: R) => T | null | undefined): Map<number, T> {
  const out = new Map<number, T>();
  let carry: T | null = null;
  let last = -1;
  const settle = () => { if (carry && last >= 0) out.set(last, carry); last = -1; };
  rows.forEach((row, i) => {
    if (row.role === 'user' && !row.injected) {
      settle();
      carry = threadOf(row) ?? null;
      return;
    }
    if (row.role === 'assistant' && !isEngineRow(row) && (row.text ?? '').trim()) last = i;
  });
  settle();
  return out;
}

/** The task part of an answer's line: the tasks it is about, the chat's own left out. */
export function answerTasks(about: readonly string[] | undefined, own: string | undefined): string[] {
  return (about ?? []).filter((id) => id !== own);
}

/**
 * The card a reply line names through the record its thread keeps of a tangent that left it
 * (experiment threads_apart_own_card, OrgThread.apartOut, reply-card-apart.ts): a line with a reason
 * to keep it apart and that title, newest first; a line with no title, the record of a line with no
 * title and that reason (`why`, QA r27: the session wrote apart= alone), only where `ownTurn` says
 * the record is this line's own (the same session and turn on the server, the reply row's own card in
 * the chat; review r27 M3: stock reasons repeat, so a later tangent with the same words is never sent
 * to an old card); with no `ownTurn` an untitled record names nothing. Null for none. The one rule
 * for the turn's end, the Stop check and the chat card (web hidden-card-lines-model.ts threadNow). Pure.
 */
export type ApartOutEntry = { to: string; title: string; why?: unknown; sid?: string; msg?: string };
export function apartOutTo(t: { apartOut?: ReadonlyArray<ApartOutEntry> } | undefined, line: { title?: string | undefined; apart?: string | undefined; merge?: string | undefined }, ownTurn?: (e: ApartOutEntry) => boolean): string | null {
  const norm = (s: string | undefined): string => (s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
  if (!t?.apartOut?.length || line.merge || !line.apart?.trim()) return null;
  const named = norm(line.title);
  for (let i = t.apartOut.length - 1; i >= 0; i--) {
    const e = t.apartOut[i]!;
    // A `why` that is no string (a file another writer left) names nothing (review r27 m5).
    if (named ? norm(e.title) === named : !norm(e.title) && typeof e.why === 'string' && norm(e.why) === norm(line.apart) && !!ownTurn?.(e)) return e.to;
  }
  return null;
}
