/**
 * The splits of a message his chat joined to a thread (ThreadMessage.joined 'recent'): the run one
 * split takes (splitRun), that run out into a thread of its own (splitOutRun), and a node's split of
 * a message already out (splitWhereItIs). Once the home of the quick model's check of each message
 * joined by timing alone (2026-11-24), which went with the join itself: only the agent files his chat
 * messages (thread-agent-files.ts), so no message joins a thread for its timing; a message an older
 * release joined keeps its mark, and the node's own line or split still takes it out. Pure.
 */
import { mergeThreads, splitMessageInto, splitThreadMessage, ThreadError, type OrgThread, type ThreadsFile, type ThreadWriter } from './threads-model.js';
import { leftUnsaidRefusal } from './thread-merge-left.js';
import type { LetterLang } from '../human-inbox/walnut-letters/languages.js';

/**
 * The messages one split takes out of `t`: the asked one and the joined ones right after it, up to
 * `upTo` (the newest the asker saw: one he wrote after it stays, and is asked about next). Empty when
 * the asked message is gone from it or no longer marked (a split or merge moved it). Pure.
 */
export function splitRun(t: Pick<OrgThread, 'messages'>, messageId: string, upTo?: string): string[] {
  const i = t.messages.findIndex((m) => m.id === messageId);
  if (i <= 0 || t.messages[i].joined !== 'recent') return [];
  // No fence the asker saw (or it moved away): the asked message alone.
  const fence = upTo === undefined ? i : t.messages.findIndex((m) => m.id === upTo);
  const run = [messageId];
  for (let k = i + 1; k <= fence && t.messages[k].joined === 'recent'; k++) run.push(t.messages[k].id);
  return run;
}

/**
 * `run` (splitRun) out of thread `threadId` into one new thread, untitled: the first message loses its
 * join mark (its question is answered), the rest keep theirs, so each is asked in its new thread. The
 * one split of a join, for the check at filing and the node's turn-end split line alike. Pure; throws
 * the threads' ThreadError when they refuse.
 */
export function splitOutRun(file: ThreadsFile, threadId: string, run: readonly string[], by: ThreadWriter, at: string, lang?: LetterLang): { file: ThreadsFile; id: string } {
  let next = splitThreadMessage(file, threadId, run[0], by, at, undefined, lang, { keepOpen: true });
  const id = next.thread.id;
  for (const m of run.slice(1)) next = { ...splitMessageInto(next.file, threadId, m, id, by, at, lang, { keepOpen: true }), thread: next.thread };
  const tail = new Set(run.slice(1));
  return { id, file: { ...next.file, threads: next.file.threads.map((t) => (t.id !== id ? t : {
    ...t, messages: t.messages.map((m) => (tail.has(m.id) ? { ...m, joined: 'recent' as const } : m)),
  })) } };
}

/**
 * A node's split of a message the check already took out (2026-11-24, real use: thread_split refused
 * no_message 4 s after the check moved his message, as the node acted on the filing hint "thread_split
 * it out"): the split it asked for is done. Null when the message is still in `threadId` (or nowhere:
 * the usual refusal). Already alone at the head of an open thread of its own, `threadId` itself with nothing else on it
 * included: that thread, unchanged.
 * With `intoId`: it goes there from where it is now (its thread merged in when it holds it alone, by the merge's own
 * rule of what it leaves open: thread-merge-left.ts).
 * Anywhere else (a merge put it inside another thread): refused, naming where it is. Pure.
 */
export function splitWhereItIs(file: ThreadsFile, threadId: string, messageId: string, intoId: string | undefined, by: ThreadWriter, at: string, lang?: LetterLang):
  { file: ThreadsFile; thread: OrgThread; from: OrgThread; closedFrom: boolean; already: true } | null {
  const source = file.threads.find((t) => t.id === threadId);
  const here = source?.messages.some((m) => m.id === messageId);
  const alone = here && source!.messages.length === 1 && !source!.opener && !source!.closed && intoId !== threadId;
  if (!source || (here && !alone)) return null;
  const holder = alone ? source : file.threads.find((t) => t.id !== threadId && !t.closed && !t.movedTo && t.messages.some((m) => m.id === messageId));
  if (!holder) return null;
  const head = holder.messages[0].id === messageId;
  if (!intoId) {
    if (head) return { file, thread: holder, from: source, closedFrom: false, already: true };
  } else if (holder.id === intoId) {
    return { file, thread: holder, from: source, closedFrom: false, already: true };
  } else if (head && holder.messages.length === 1) {
    const unsaid = alone && by !== 'human' ? leftUnsaidRefusal(file, threadId, intoId, by, {}) : null;
    if (unsaid) throw unsaid;
    const r = mergeThreads(file, holder.id, intoId, by, at);
    return { file: r.file, thread: r.thread, from: r.file.threads.find((t) => t.id === threadId) ?? source, closedFrom: false, already: true };
  } else if (head) {
    const r = splitMessageInto(file, holder.id, messageId, intoId, by, at, lang, { keepOpen: true });
    return { file: r.file, thread: r.thread, from: source, closedFrom: false, already: true };
  }
  throw new ThreadError('no_message', 404, `No message ${messageId} in thread ${threadId}: it is in thread ${holder.id} now. Split it from there.`);
}
