/**
 * The number his message takes, for the note on it (experiment threads_reply_said, in force, with
 * numbered requests on: thread-requests-write.ts): the `threads` hint says " as #58"
 * (thread-capture.ts threadHintText), so the reply that answers an earlier request than his newest
 * can name it (continues="#57", replaces="#57"; thread-rules.ts SAID_RULE), and a reply never needs
 * to guess one. Found as the store will give it: the same pure step every write runs
 * (withRequests), on the copy read now and the filing planned from it, the way the note already
 * names the thread id the filing will take. Only a send racing another write of the node may be
 * numbered otherwise; the server checks every number a line names (thread-requests-said.ts).
 */
import { replySaidNow } from './reply-said-switch.js';
import { threadsRequestsNow } from './thread-requests-switch.js';
import type { ThreadsFile } from './threads-model.js';

/** What the note says with the contract in force: the request his message joins or starts (none for a reaction or a choice, which act on one). */
export interface SaidNote { req?: number }

/**
 * The note's part for message `messageId` of `planned` (the file `cur` with his message filed), or
 * undefined while the contract is not in force. Never throws: a step that fails names no number.
 */
export async function saidNoteOf(node: string, cur: ThreadsFile, planned: ThreadsFile, messageId: string, at: string): Promise<SaidNote | undefined> {
  if (!replySaidNow() || !threadsRequestsNow()) return undefined;
  try {
    const [{ withRequests }, { loadNumberMarks, numberMarksNow }] = await Promise.all([import('./thread-requests-write.js'), import('./thread-numbers.js')]);
    await loadNumberMarks(node);
    const { file } = withRequests(cur, planned, { node, marks: numberMarksNow(node), at });
    for (const t of file.threads) {
      const m = t.messages.find((x) => x.id === messageId);
      // A number another node gave (a message moved in) is not one his reply here can name.
      if (m) return m.req !== undefined && !m.reqNode ? { req: m.req } : {};
    }
  } catch { /* named nothing */ }
  return {};
}
