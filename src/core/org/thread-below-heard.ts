/**
 * His new words a write filed on a node's threads (experiment threads_below): what the nearest leader
 * above that node is told, batched (thread-below-notice.ts tellBelow). Read at the one threads write
 * (threads-store.ts mutateThreads), so every way he writes on a thread counts the moment it is filed:
 * his chat filed under it, a post on the node's own Threads, a reply from a card above, a follow-up,
 * a letter answer (review of stage 1b, finding 2). Not his: a reply an agent wrote on a card
 * (`delivery.by`), a write the door names as an agent's, and what a move, split or import only
 * carries. Pure.
 */
import type { ThreadsFile } from './threads-model.js';
import { isPointerThread, type RequestFields } from './thread-requests.js';

export interface HeardWords {
  messageId: string; at: string; threadId: string; threadTitle: string; words: string;
  /** The request the words joined (threads_requests), for its readable version (thread-readable-write.ts). */
  req?: number; reqNode?: string;
}

/** The vias of his own new words (a split or an import only carries words he wrote before). */
const NEW_WORDS = new Set(['chat', 'follow-up', 'letter']);

/** `posted`: the door knows he wrote it now (his post on a node's own Threads, filed as `import`). */
export function hisNewWords(cur: ThreadsFile, next: ThreadsFile, posted = false): HeardWords[] {
  const had = new Set<string>();
  for (const t of cur.threads) for (const m of t.messages) had.add(m.id);
  const out: HeardWords[] = [];
  for (const t of next.threads) {
    if (isPointerThread(t)) continue;
    for (const m of t.messages) {
      if (had.has(m.id) || !(NEW_WORDS.has(m.via) || (posted && m.via === 'import')) || (m.delivery?.by && m.delivery.by !== 'human') || m.mergedFrom || !m.text?.trim()) continue;
      const f = m as RequestFields;
      out.push({ messageId: m.id, at: m.at, threadId: t.id, threadTitle: t.title, words: m.text, ...(f.req !== undefined ? { req: f.req, ...(f.reqNode ? { reqNode: f.reqNode } : {}) } : {}) });
    }
  }
  return out;
}
