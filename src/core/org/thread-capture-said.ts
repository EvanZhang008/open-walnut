/**
 * The number his message takes, for the note on it (in force with the reply as the card, with
 * numbered requests on: thread-requests-write.ts): the `threads` hint says " as #58"
 * (thread-capture.ts threadHintText), so the reply that answers an earlier request than his newest
 * can name it (continues="#57", replaces="#57"; thread-rules.ts SAID_RULE), and a reply never needs
 * to guess one. Found as the store will give it: the same pure step every write runs
 * (withRequests), on the copy read now and the filing planned from it, the way the note already
 * names the thread id the filing will take. Only a send racing another write of the node may be
 * numbered otherwise; the server checks every number a line names (thread-requests-said.ts).
 *
 * On the send path, so the step runs on a slice of the file, never the whole node (review 3d M1:
 * withRequests over an invented node of 400 threads and 4,800 messages took 47 ms a send): the
 * threads that still hold words with no number (his planned message's thread; others only before
 * the node's first write with the switch on), with the marks the whole file leaves. The numbers it
 * gives are the store's: every other thread holds only numbered words, so it starts no request.
 */
import { replyIsCardNow } from './reply-is-card-switch.js';
import { threadsRequestsNow } from './thread-requests-switch.js';
import { isPointerThread, requestNumberOf, validTno } from './thread-requests.js';
import type { NumberMarks } from './thread-requests-write.js';
import type { ThreadsFile } from './threads-model.js';

/** What the note says with the contract in force: the request his message joins or starts (none for a reaction or a choice, which act on one). */
export interface SaidNote { req?: number }

/**
 * The part of a planned write the numbering step needs (see the header): `cur` and `planned` cut
 * to the threads with words still to number (and the one holding `messageId`), and the node's marks
 * after every number the planned file holds, as withRequests would read them. One pass over the
 * file, no copy of a thread. Pure.
 */
export function numberingSlice(cur: ThreadsFile, planned: ThreadsFile, node: string, held: NumberMarks, messageId: string): { cur: ThreadsFile; planned: ThreadsFile; marks: NumberMarks } {
  const marks = { ...held };
  const ids = new Set<string>();
  for (const t of planned.threads) {
    if (isPointerThread(t)) continue;
    if (validTno(t.tno)) marks.thread = Math.max(marks.thread, t.tno + 1);
    if (t.opener) {
      const o = requestNumberOf(t.opener);
      if (o.req === undefined) ids.add(t.id);
      else if (!o.reqNode || o.reqNode === node) marks.req = Math.max(marks.req, o.req + 1);
    }
    for (const m of t.messages) {
      if (m.id === messageId) ids.add(t.id);
      const n = requestNumberOf(m);
      if (n.req === undefined) { if (!n.reacts) ids.add(t.id); }
      else if (!n.reqNode || n.reqNode === node) marks.req = Math.max(marks.req, n.req + 1);
    }
  }
  return {
    cur: { ...cur, threads: cur.threads.filter((t) => ids.has(t.id)) },
    planned: { ...planned, threads: planned.threads.filter((t) => ids.has(t.id)) },
    marks,
  };
}

/**
 * The note's part for message `messageId` of `planned` (the file `cur` with his message filed), or
 * undefined while the contract is not in force. Never throws: a step that fails names no number.
 */
export async function saidNoteOf(node: string, cur: ThreadsFile, planned: ThreadsFile, messageId: string, at: string): Promise<SaidNote | undefined> {
  if (!replyIsCardNow() || !threadsRequestsNow()) return undefined;
  try {
    const [{ withRequests }, { loadNumberMarks, numberMarksNow }] = await Promise.all([import('./thread-requests-write.js'), import('./thread-numbers.js')]);
    await loadNumberMarks(node);
    const slice = numberingSlice(cur, planned, node, numberMarksNow(node), messageId);
    const { file } = withRequests(slice.cur, slice.planned, { node, marks: slice.marks, at });
    for (const t of file.threads) {
      const m = t.messages.find((x) => x.id === messageId);
      // A number another node gave (a message moved in) is not one his reply here can name.
      if (m) return m.req !== undefined && !m.reqNode ? { req: m.req } : {};
    }
  } catch { /* named nothing */ }
  return {};
}
